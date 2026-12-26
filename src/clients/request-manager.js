import {
  AccessDeniedError,
  CircuitOpenError,
  InvalidResponseError,
  RateLimitedError,
  UpstreamError,
} from "../lib/errors.js";
import { parseRetryAfter } from "../lib/retry-after.js";
import { silentLogger } from "../lib/logger.js";
import { Metrics } from "../lib/metrics.js";
import { TtlCache } from "../lib/ttl-cache.js";
import { CircuitBreaker } from "../lib/circuit-breaker.js";

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Turn a raw HTTP response into parsed JSON or a typed error.
 * Pure function: no I/O, easy to unit test.
 */
export function interpretResponse({ url, status, headers, text, now = Date.now() }) {
  const retryAfterMs = parseRetryAfter(headers?.get?.("retry-after"), now);

  if (status === 429) {
    throw new RateLimitedError("HTTP 429 Too Many Requests", { url, retryAfterMs, signal: "http_429" });
  }
  if (status === 401 || status === 403) {
    throw new AccessDeniedError(`HTTP ${status}`, { url, status });
  }
  if (status >= 500) {
    throw new UpstreamError(`HTTP ${status}`, { url, status, retryable: true });
  }
  if (status >= 400) {
    throw new UpstreamError(`HTTP ${status}`, { url, status });
  }

  // Observed behaviour: while throttled, the provider answers 200 with no body.
  if (!text || text.trim() === "") {
    throw new RateLimitedError("Empty response body (treated as throttling)", {
      url,
      status,
      retryAfterMs,
      signal: "empty_body",
    });
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch (cause) {
    throw new InvalidResponseError("Response body is not valid JSON", { url, status, retryable: true, cause });
  }

  // Application-level status codes carried inside an HTTP 200.
  const appStatus = typeof body?.statusCode === "number" ? body.statusCode : null;
  if (appStatus === 429) {
    throw new RateLimitedError('Application-level 429 ({"statusCode":429})', {
      url,
      retryAfterMs,
      signal: "body_429",
    });
  }
  if (appStatus === 401 || appStatus === 403) {
    throw new AccessDeniedError(`Application-level ${appStatus}`, { url, status: appStatus });
  }
  if (appStatus != null && appStatus >= 400) {
    throw new UpstreamError(`Application-level ${appStatus}`, { url, status: appStatus, retryable: appStatus >= 500 });
  }
  // Success is statusCode 0. Any other code without a data object is the
  // provider rejecting the request (e.g. statusCode 1, "categoryName: X is not
  // present in taxonomy"). Not throttling, and repeating it won't help.
  if (appStatus != null && appStatus !== 0 && body?.data == null) {
    const detail = typeof body.statusMessage === "string" ? `: ${body.statusMessage}` : "";
    throw new UpstreamError(`Provider rejected request (statusCode ${appStatus})${detail}`, {
      url,
      status: appStatus,
      code: "REQUEST_REJECTED",
    });
  }

  return body;
}

/**
 * Every outbound request to the provider goes through here. It provides:
 *  - a shared circuit breaker (fail fast while throttled)
 *  - strictly serial requests with a minimum gap between them
 *  - deduplication of identical in-flight requests
 *  - a TTL cache of successful responses
 *  - limited retries: transient errors with backoff; throttling only when the
 *    server sends a short Retry-After, and never sooner than it asks
 */
export class RequestManager {
  #inFlight = new Map();
  #queue = Promise.resolve();
  #lastStartedAt = -Infinity;

  constructor({
    fetchImpl = globalThis.fetch,
    breaker,
    cache,
    logger = silentLogger,
    metrics = new Metrics(),
    minIntervalMs = 2500,
    maxRetries = 2,
    retryBaseDelayMs = 1000,
    maxRetryAfterWaitMs = 30_000,
    timeoutMs = 15_000,
    sleep = defaultSleep,
    now = Date.now,
    random = Math.random,
  } = {}) {
    this.fetchImpl = fetchImpl;
    this.logger = logger;
    this.metrics = metrics;
    this.breaker = breaker ?? new CircuitBreaker({ now, logger, metrics });
    this.cache = cache ?? new TtlCache({ now });
    this.minIntervalMs = minIntervalMs;
    this.maxRetries = maxRetries;
    this.retryBaseDelayMs = retryBaseDelayMs;
    this.maxRetryAfterWaitMs = maxRetryAfterWaitMs;
    this.timeoutMs = timeoutMs;
    this.sleep = sleep;
    this.now = now;
    this.random = random;
  }

  /** GET a URL and return its parsed JSON body. */
  async getJson(url, { headers = {}, useCache = true } = {}) {
    if (useCache) {
      const cached = this.cache.get(url);
      if (cached !== undefined) {
        this.metrics.increment("cache_hits_total");
        this.logger.debug("cache hit", { url });
        return cached;
      }
    }

    const pending = this.#inFlight.get(url);
    if (pending) {
      this.metrics.increment("dedup_hits_total");
      this.logger.debug("joined in-flight request", { url });
      return pending;
    }

    const promise = this.#enqueue(() => this.#fetchWithPolicy(url, headers))
      .then((body) => {
        if (useCache) this.cache.set(url, body);
        return body;
      })
      .finally(() => this.#inFlight.delete(url));

    this.#inFlight.set(url, promise);
    return promise;
  }

  // One request at a time, in call order.
  #enqueue(task) {
    const run = this.#queue.then(task);
    this.#queue = run.then(
      () => {},
      () => {}
    );
    return run;
  }

  async #fetchWithPolicy(url, headers) {
    for (let attempt = 0; ; attempt++) {
      if (!this.breaker.tryAcquire()) {
        const retryAfterMs = this.breaker.remainingMs();
        this.metrics.increment("circuit_rejections_total");
        this.logger.warn("circuit open, request not sent", { url, retryAfterMs });
        throw new CircuitOpenError("Circuit open: provider is throttling, request not sent", { url, retryAfterMs });
      }

      await this.#respectMinInterval();

      try {
        const body = await this.#attempt(url, headers);
        this.breaker.recordSuccess();
        this.metrics.increment("http_success_total");
        return body;
      } catch (error) {
        if (error instanceof RateLimitedError) {
          const cooldownMs = this.breaker.recordThrottle(error.retryAfterMs);
          this.metrics.increment("http_throttled_total");
          this.metrics.increment(`http_throttled_${error.signal}_total`);
          this.logger.warn("provider throttled request", {
            url,
            signal: error.signal,
            retryAfterMs: error.retryAfterMs,
            cooldownMs,
          });

          // Only retry when the server said exactly how long to wait, and
          // that wait is short. Otherwise stop and let the caller checkpoint.
          const canWait =
            error.retryAfterMs != null && error.retryAfterMs <= this.maxRetryAfterWaitMs && attempt < this.maxRetries;
          if (canWait) {
            this.metrics.increment("http_retries_total");
            this.logger.info("waiting for Retry-After before retrying", { url, waitMs: cooldownMs });
            await this.sleep(cooldownMs);
            continue;
          }
          throw error;
        }

        this.breaker.recordFailure();

        if (error.retryable && attempt < this.maxRetries) {
          const delayMs = Math.round(this.retryBaseDelayMs * 2 ** attempt * (1 + this.random()));
          this.metrics.increment("http_retries_total");
          this.logger.warn("transient failure, retrying", { url, code: error.code, status: error.status, delayMs });
          await this.sleep(delayMs);
          continue;
        }

        this.metrics.increment("http_failed_total");
        this.logger.error("request failed", { url, code: error.code, status: error.status, message: error.message });
        throw error;
      }
    }
  }

  async #respectMinInterval() {
    const waitMs = this.#lastStartedAt + this.minIntervalMs - this.now();
    if (waitMs > 0) await this.sleep(waitMs);
    this.#lastStartedAt = this.now();
  }

  async #attempt(url, headers) {
    const startedAt = this.now();
    this.metrics.increment("http_requests_total");
    this.logger.debug("request", { url });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let status, responseHeaders, text;
    try {
      const res = await this.fetchImpl(url, { method: "GET", headers, signal: controller.signal });
      status = res.status;
      responseHeaders = res.headers;
      text = await res.text();
    } catch (cause) {
      const timedOut = cause?.name === "AbortError";
      throw new UpstreamError(timedOut ? `Timed out after ${this.timeoutMs}ms` : `Network error: ${cause.message}`, {
        url,
        retryable: true,
        cause,
      });
    } finally {
      clearTimeout(timer);
      this.metrics.observe("http_latency_ms", this.now() - startedAt);
    }

    return interpretResponse({ url, status, headers: responseHeaders, text, now: this.now() });
  }
}
