import { interpretResponse } from "../clients/request-manager.js";
import { AccessDeniedError, RateLimitedError } from "../lib/errors.js";
import { silentLogger } from "../lib/logger.js";
import { Metrics } from "../lib/metrics.js";
import { RefusalGate } from "../lib/refusal-gate.js";
import { TtlCache } from "../lib/ttl-cache.js";
import { normalizeSearch } from "../normalizers/instamart.normalizer.js";

const REFUSALS = new Set(["rate_limited", "access_denied", "rejected"]);

function failureOf(error) {
  if (error instanceof RateLimitedError) return "rate_limited";
  if (error instanceof AccessDeniedError) return "access_denied";
  if (error?.status >= 400 && error.status < 500) return "rejected";
  if (error?.code === "REQUEST_REJECTED") return "rejected";
  if (error?.code === "INVALID_RESPONSE") return "invalid_response";
  return "upstream_error";
}

/**
 * One shopper's search, answered within a deadline.
 *
 *  - pages are fetched at the same time, and whatever has arrived by
 *    `deadlineMs` is returned
 *  - a page that is silent for `secondTryMs`, or fails in transit, is asked
 *    once more. A page the provider refused is never asked again
 *  - identical searches share one request, and good answers are cached
 *  - failures are returned as { status: "error", failure }, never thrown
 */
export class LiveSearch {
  #inFlight = new Map();
  #active = 0;
  #waiting = [];

  constructor({
    transport,
    gate = new RefusalGate(),
    pages = 2,
    deadlineMs = 2_800,
    secondTryMs = 1_200,
    maxConcurrent = 20,
    cacheTtlMs = 10 * 60_000,
    emptyTtlMs = 90_000,
    logger = silentLogger,
    metrics = new Metrics(),
  }) {
    Object.assign(this, { transport, gate, pages, deadlineMs, secondTryMs, maxConcurrent, logger, metrics });
    this.found = new TtlCache({ ttlMs: cacheTtlMs, maxEntries: 5_000 });
    this.empty = new TtlCache({ ttlMs: emptyTtlMs, maxEntries: 5_000 });
  }

  async search({ query, lat, lng }) {
    const startedAt = performance.now();
    const text = String(query ?? "").trim().replace(/\s+/g, " ");
    if (!text) throw new TypeError("query is required");
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      throw new TypeError("lat and lng must be valid coordinates");
    }

    // Three decimals is about 100 m.
    const key = `${text.toLowerCase()}|${lat.toFixed(3)},${lng.toFixed(3)}`;
    const elapsed = () => Math.round(performance.now() - startedAt);
    const cached = this.found.get(key) ?? this.empty.get(key);
    if (cached) return { ...cached, cached: true, ms: elapsed() };

    let running = this.#inFlight.get(key);
    if (!running) {
      running = this.#searchNow({ query: text, lat, lng })
        .then((result) => {
          // Only a whole answer is kept: a partial one would hide products for minutes.
          if (result.status === "ok" && result.complete) this.found.set(key, result);
          if (result.status === "empty") this.empty.set(key, result);
          return result;
        })
        .finally(() => this.#inFlight.delete(key));
      this.#inFlight.set(key, running);
    }
    const result = { ...(await running), cached: false, ms: elapsed() };
    this.metrics.increment(`live_search_${result.status}_total`);
    this.metrics.observe("live_search_ms", result.ms);
    this.logger.info("live search", {
      status: result.status,
      failure: result.failure,
      products: result.products.length,
      complete: result.complete,
      ms: result.ms,
    });
    return result;
  }

  async #searchNow(where) {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), this.deadlineMs);
    try {
      const pages = await Promise.all(
        Array.from({ length: this.pages }, (_, page) => this.#page({ ...where, page }, deadline.signal))
      );
      const products = new Map();
      for (const p of pages) for (const item of p.products ?? []) if (!products.has(item.productId)) products.set(item.productId, item);

      const failed = pages.filter((p) => p.failure);
      const base = { products: [...products.values()], complete: failed.length === 0, failure: null, retryAfterMs: null };
      if (products.size > 0) return { ...base, status: "ok" };
      if (failed.length === 0) {
        // Rows that could not be read are a changed response, not "not sold here".
        if (pages.some((p) => p.dropped > 0)) return { ...base, status: "error", failure: "unusable_rows" };
        return { ...base, status: "empty" };
      }
      return { ...base, status: "error", failure: failed[0].failure, retryAfterMs: failed[0].retryAfterMs ?? null };
    } finally {
      clearTimeout(timer);
      deadline.abort(); // stops the slower copy of a page that was asked twice
    }
  }

  /** One page, asked at most twice. Resolves to { products, dropped } or { failure }; never rejects. */
  #page(request, signal) {
    return new Promise((resolve) => {
      let running = 0;
      let tries = 0;
      let timer = null;
      const finish = (result) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onDeadline);
        resolve(result);
      };
      const onDeadline = () => finish({ failure: "timeout" });
      const start = async () => {
        tries += 1;
        running += 1;
        const result = await this.#ask(request, signal);
        running -= 1;
        if (!result.failure) return finish(result);
        const final = REFUSALS.has(result.failure) || result.failure === "paused";
        if (final) tries = 2;
        if (running > 0) return;
        if (tries < 2 && !signal.aborted) return start();
        finish(result);
      };
      if (signal.aborted) return onDeadline();
      signal.addEventListener("abort", onDeadline, { once: true });
      timer = setTimeout(() => {
        if (tries < 2 && this.#active < this.maxConcurrent) {
          this.metrics.increment("live_second_tries_total");
          start();
        }
      }, this.secondTryMs);
      start();
    });
  }

  async #ask(request, signal) {
    if (!(await this.#slot(signal))) return { failure: "timeout" };
    const ticket = this.gate.acquire();
    if (!ticket) {
      this.#release();
      return { failure: "paused", retryAfterMs: this.gate.remainingMs() };
    }
    this.metrics.increment("live_requests_total");
    try {
      const body = interpretResponse(await this.transport.fetchPage({ ...request, signal }));
      this.gate.answered(ticket);
      return normalizeSearch(body);
    } catch (error) {
      if (signal.aborted) {
        this.gate.released(ticket);
        return { failure: "timeout" };
      }
      const failure = failureOf(error);
      if (REFUSALS.has(failure)) this.gate.refused(ticket, error.retryAfterMs ?? null);
      else this.gate.released(ticket);
      this.metrics.increment(`live_failure_${failure}_total`);
      return { failure, retryAfterMs: error.retryAfterMs ?? null };
    } finally {
      this.#release();
    }
  }

  /** Waits for a free request slot; false when the deadline passes first. */
  #slot(signal) {
    if (signal.aborted) return false;
    if (this.#active < this.maxConcurrent) {
      this.#active += 1;
      return true;
    }
    return new Promise((resolve) => {
      const waiter = () => {
        signal.removeEventListener("abort", giveUp);
        resolve(true);
      };
      const giveUp = () => {
        this.#waiting = this.#waiting.filter((w) => w !== waiter);
        resolve(false);
      };
      signal.addEventListener("abort", giveUp, { once: true });
      this.#waiting.push(waiter);
    });
  }

  #release() {
    const next = this.#waiting.shift();
    if (next) next(); // the slot passes straight to the next request
    else this.#active -= 1;
  }
}
