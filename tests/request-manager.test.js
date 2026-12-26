import { describe, expect, it } from "vitest";
import { RequestManager } from "../src/clients/request-manager.js";
import { CircuitBreaker } from "../src/lib/circuit-breaker.js";
import { CircuitOpenError, InvalidResponseError, RateLimitedError } from "../src/lib/errors.js";
import { Metrics } from "../src/lib/metrics.js";
import { TtlCache } from "../src/lib/ttl-cache.js";
import { empty, fakeClock, json, raw, routedFetch, sequenceFetch } from "./helpers.js";

function setup(fetchImpl, opts = {}) {
  const clock = fakeClock();
  const metrics = new Metrics();
  const breaker = new CircuitBreaker({ now: clock.now, baseCooldownMs: 60_000, metrics });
  const sleeps = [];
  const rm = new RequestManager({
    fetchImpl,
    breaker,
    metrics,
    cache: new TtlCache({ ttlMs: 10_000, now: clock.now }),
    minIntervalMs: 2500,
    retryBaseDelayMs: 100,
    random: () => 0,
    now: clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
      await clock.sleep(ms);
    },
    ...opts,
  });
  return { rm, clock, metrics, breaker, sleeps };
}

const OK = { data: { ok: true } };

describe("RequestManager", () => {
  it("deduplicates identical concurrent requests into one fetch", async () => {
    const fetch = routedFetch(() => json(OK));
    const { rm, metrics } = setup(fetch);
    const results = await Promise.all([rm.getJson("https://x.test/a"), rm.getJson("https://x.test/a")]);
    expect(results).toEqual([OK, OK]);
    expect(fetch.calls).toHaveLength(1);
    expect(metrics.get("dedup_hits_total")).toBe(1);
  });

  it("serves repeat requests from cache until the TTL expires", async () => {
    const fetch = routedFetch(() => json(OK));
    const { rm, clock, metrics } = setup(fetch);
    await rm.getJson("https://x.test/a");
    await rm.getJson("https://x.test/a");
    expect(fetch.calls).toHaveLength(1);
    expect(metrics.get("cache_hits_total")).toBe(1);
    clock.advance(10_000);
    await rm.getJson("https://x.test/a");
    expect(fetch.calls).toHaveLength(2);
  });

  it("never runs requests concurrently and spaces them by minIntervalMs", async () => {
    const fetch = routedFetch(() => json(OK));
    const { rm, sleeps } = setup(fetch);
    await Promise.all(["a", "b", "c"].map((p) => rm.getJson(`https://x.test/${p}`)));
    expect(fetch.calls).toHaveLength(3);
    expect(fetch.maxConcurrent).toBe(1);
    expect(sleeps).toEqual([2500, 2500]);
  });

  it("does not retry throttling without Retry-After; opens the circuit and fails fast after", async () => {
    const fetch = sequenceFetch(() => json({ statusCode: 429 }));
    const { rm, breaker, metrics } = setup(fetch);

    await expect(rm.getJson("https://x.test/a")).rejects.toBeInstanceOf(RateLimitedError);
    expect(fetch.calls).toHaveLength(1);
    expect(breaker.state).toBe("open");
    expect(metrics.get("http_throttled_body_429_total")).toBe(1);

    const err = await rm.getJson("https://x.test/b").catch((e) => e);
    expect(err).toBeInstanceOf(CircuitOpenError);
    expect(err.retryAfterMs).toBe(60_000);
    expect(fetch.calls).toHaveLength(1); // no network call made
  });

  it("treats empty bodies as throttling too", async () => {
    const { rm, metrics } = setup(sequenceFetch(() => empty()));
    await expect(rm.getJson("https://x.test/a")).rejects.toMatchObject({ signal: "empty_body" });
    expect(metrics.get("http_throttled_empty_body_total")).toBe(1);
  });

  it("waits a short Retry-After, then retries and succeeds", async () => {
    const fetch = sequenceFetch(() => empty(429, { "retry-after": "5" }), () => json(OK));
    const { rm, sleeps, breaker } = setup(fetch);
    await expect(rm.getJson("https://x.test/a")).resolves.toEqual(OK);
    expect(fetch.calls).toHaveLength(2);
    expect(sleeps).toContain(5000);
    expect(breaker.state).toBe("closed");
  });

  it("does not wait for a Retry-After longer than maxRetryAfterWaitMs", async () => {
    const fetch = sequenceFetch(() => empty(429, { "retry-after": "600" }), () => json(OK));
    const { rm, breaker } = setup(fetch);
    const err = await rm.getJson("https://x.test/a").catch((e) => e);
    expect(err).toBeInstanceOf(RateLimitedError);
    expect(err.retryAfterMs).toBe(600_000);
    expect(fetch.calls).toHaveLength(1);
    expect(breaker.remainingMs()).toBe(600_000);
  });

  it("retries invalid JSON with backoff, then gives up", async () => {
    const fetch = sequenceFetch(() => raw("<html>"));
    const { rm, sleeps } = setup(fetch, { minIntervalMs: 0 });
    await expect(rm.getJson("https://x.test/a")).rejects.toBeInstanceOf(InvalidResponseError);
    expect(fetch.calls).toHaveLength(3); // 1 + maxRetries(2)
    expect(sleeps).toEqual([100, 200]);
  });

  it("recovers from a transient 5xx", async () => {
    const fetch = sequenceFetch(() => empty(502), () => json(OK));
    const { rm } = setup(fetch, { minIntervalMs: 0 });
    await expect(rm.getJson("https://x.test/a")).resolves.toEqual(OK);
  });

  it("never caches failures", async () => {
    const fetch = sequenceFetch(() => empty(429, { "retry-after": "0" }), () => json(OK));
    const { rm } = setup(fetch, { maxRetries: 0 });
    await expect(rm.getJson("https://x.test/a")).rejects.toBeInstanceOf(RateLimitedError);
    await expect(rm.getJson("https://x.test/a")).resolves.toEqual(OK);
  });
});
