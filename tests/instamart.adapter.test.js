import { describe, expect, it } from "vitest";
import { InstamartAdapter } from "../src/adapters/instamart.adapter.js";
import { BaseAdapter } from "../src/adapters/base.adapter.js";
import { CircuitBreaker } from "../src/lib/circuit-breaker.js";
import { MemoryCheckpointStore } from "../src/lib/checkpoint-store.js";
import { CircuitOpenError, RateLimitedError } from "../src/lib/errors.js";
import { silentLogger } from "../src/lib/logger.js";
import { collectionPage, homePage } from "./fixtures.js";
import { empty, fakeClock, json, routedFetch } from "./helpers.js";

const COLLECTIONS = [
  ["100", "STORES_A"],
  ["200", "STORES_B"],
];

/**
 * A fake Instamart: 2 home pages, collection 100 has 3 pages, collection 200 has 2.
 * `throttle(url)` lets a test make specific requests come back throttled.
 */
function fakeInstamart({ throttle = () => null } = {}) {
  return routedFetch((url) => {
    const t = throttle(url);
    if (t) return t;
    const offset = url.searchParams.get("offset");
    if (url.pathname.endsWith("/home/v2")) {
      return offset === "0"
        ? json(homePage({ nextOffset: "1", categories: ["Fresh Fruits"] }))
        : json(homePage({ nextOffset: "", collections: COLLECTIONS }));
    }
    if (url.pathname.endsWith("/campaign/mxn/v2")) {
      const layout = url.searchParams.get("layoutId");
      const pages = {
        100: [collectionPage({ nextOffset: "1", ids: [1, 2] }), collectionPage({ nextOffset: "2", ids: [3] }), collectionPage({ nextOffset: "", ids: [4] })],
        200: [collectionPage({ nextOffset: "1", ids: [10] }), collectionPage({ nextOffset: "", ids: [11, 1] })],
      };
      return json(pages[layout][Number(offset)]);
    }
    if (url.pathname.endsWith("/search")) {
      return json(collectionPage({ ids: [7] }));
    }
    return empty(404);
  });
}

function makeAdapter(fetchImpl, { checkpointStore = new MemoryCheckpointStore(), clock = fakeClock(), config = {} } = {}) {
  const breaker = new CircuitBreaker({ now: clock.now, baseCooldownMs: 60_000 });
  return new InstamartAdapter({
    env: {},
    config: {
      baseUrl: "https://instamart.test/api",
      searchPath: "/search",
      storeId: "S1",
      secondaryStoreId: "S2",
      deviceId: "device-from-env",
      collectionMatcher: "m-coll",
      minIntervalMs: 0,
      ...config,
    },
    fetchImpl,
    breaker,
    checkpointStore,
    logger: silentLogger,
    now: clock.now,
    sleep: clock.sleep,
    random: () => 0,
  });
}

const ids = (products) => products.map((p) => p.productId);

describe("InstamartAdapter", () => {
  it("keeps the BaseAdapter interface", () => {
    const adapter = makeAdapter(fakeInstamart());
    expect(adapter).toBeInstanceOf(BaseAdapter);
    expect(typeof adapter.search).toBe("function");
    expect(typeof adapter.getProduct).toBe("function");
  });

  it("search(query, { storeId }) returns normalized products", async () => {
    const fetch = fakeInstamart();
    const products = await makeAdapter(fetch).search("paneer", { storeId: "999" });
    expect(ids(products)).toEqual(["P7"]);
    expect(products[0].platform).toBe("instamart");
    const { url, init } = fetch.calls[0];
    expect(url.searchParams.get("query")).toBe("paneer");
    expect(url.searchParams.get("storeId")).toBe("999");
    expect(init.headers["x-device-id"]).toBe("device-from-env");
    expect(init.headers.cookie).toBeUndefined();
  });

  it("search surfaces throttling as a typed error", async () => {
    const fetch = routedFetch(() => json({ statusCode: 429 }));
    await expect(makeAdapter(fetch).search("milk", { storeId: "1" })).rejects.toBeInstanceOf(RateLimitedError);
  });

  it("completes a full sync: categories, then every collection, deduped", async () => {
    const fetch = fakeInstamart();
    const result = await makeAdapter(fetch).syncCollections();

    expect(result.status).toBe("complete");
    expect(result.reason).toBeNull();
    expect(result.categories.map((c) => c.id)).toEqual(["category:Fresh Fruits", "collection:100", "collection:200"]);
    expect(result.collections.map((c) => [c.layoutId, c.status, c.productCount])).toEqual([
      ["100", "complete", 4],
      ["200", "complete", 3],
    ]);
    expect(ids(result.products)).toEqual(["P1", "P2", "P3", "P4", "P10", "P11"]);
    expect(fetch.calls).toHaveLength(2 + 3 + 2);
    expect(fetch.maxConcurrent).toBe(1);
    expect(fetch.calls[2].init.headers.matcher).toBe("m-coll");
    expect(result.metrics.counters.http_requests_total).toBe(7);
  });

  for (const [label, response] of [
    ["application-level 429", () => json({ statusCode: 429 })],
    ["empty body", () => empty()],
    ["HTTP 429", () => empty(429)],
  ]) {
    it(`stops on ${label} mid-collection and returns partial data as incomplete`, async () => {
      const fetch = fakeInstamart({
        throttle: (url) => (url.searchParams.get("layoutId") === "100" && url.searchParams.get("offset") === "2" ? response() : null),
      });
      const store = new MemoryCheckpointStore();
      const result = await makeAdapter(fetch, { checkpointStore: store }).syncCollections();

      expect(result.status).toBe("incomplete");
      expect(result.reason).toBe("rate_limited");
      expect(result.retryAfterMs).toBe(60_000);
      expect(ids(result.products)).toEqual(["P1", "P2", "P3"]);
      expect(result.collections.map((c) => [c.layoutId, c.status, c.nextOffset])).toEqual([
        ["100", "incomplete", 2],
        ["200", "pending", 0],
      ]);
      // Stopped immediately: no request for collection 200 was sent.
      expect(fetch.calls.some((c) => c.url.searchParams.get("layoutId") === "200")).toBe(false);

      const saved = await store.load();
      expect(saved.collections["100"].products).toHaveLength(3);
      expect(saved.collections["100"].nextOffset).toBe(2);
    });
  }

  it("follows nextOffset up to offset 7 and never requests offset 8", async () => {
    // Collection whose nextOffset keeps going: 0 -> 1 -> ... -> 9
    const fetch = routedFetch((url) => {
      if (url.pathname.endsWith("/home/v2")) return json(homePage({ collections: [["300", "STORES_LONG"]] }));
      const offset = Number(url.searchParams.get("offset"));
      return json(collectionPage({ nextOffset: String(offset + 1), ids: [100 + offset] }));
    });
    const result = await makeAdapter(fetch).syncCollections();

    const offsets = fetch.calls.filter((c) => c.url.pathname.endsWith("/mxn/v2")).map((c) => c.url.searchParams.get("offset"));
    expect(offsets).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"]);
    expect(result.status).toBe("complete");
    expect(result.collections[0]).toMatchObject({ status: "complete", productCount: 8, nextOffset: null });
  });

  it("uses the offset the server returns in nextOffset, even when it skips", async () => {
    const fetch = routedFetch((url) => {
      if (url.pathname.endsWith("/home/v2")) return json(homePage({ collections: [["300", "STORES_SKIP"]] }));
      const offset = url.searchParams.get("offset");
      const next = { 0: "3", 3: "6", 6: "" }[offset];
      return json(collectionPage({ nextOffset: next, ids: [Number(offset)] }));
    });
    await makeAdapter(fetch).syncCollections();
    const offsets = fetch.calls.filter((c) => c.url.pathname.endsWith("/mxn/v2")).map((c) => c.url.searchParams.get("offset"));
    expect(offsets).toEqual(["0", "3", "6"]);
  });

  it("honours Retry-After from the server in the result", async () => {
    const fetch = fakeInstamart({ throttle: (url) => (url.pathname.endsWith("/mxn/v2") ? empty(429, { "retry-after": "900" }) : null) });
    const result = await makeAdapter(fetch).syncCollections();
    expect(result.status).toBe("incomplete");
    expect(result.retryAfterMs).toBe(900_000);
  });

  it("resumes from the checkpoint without refetching finished work", async () => {
    const clock = fakeClock();
    const store = new MemoryCheckpointStore();
    let throttled = true;
    const fetch = fakeInstamart({
      throttle: (url) =>
        throttled && url.searchParams.get("layoutId") === "100" && url.searchParams.get("offset") === "2" ? empty() : null,
    });

    const first = await makeAdapter(fetch, { checkpointStore: store, clock }).syncCollections();
    expect(first.status).toBe("incomplete");

    throttled = false;
    clock.advance(5 * 60_000);
    fetch.calls.length = 0;
    const second = await makeAdapter(fetch, { checkpointStore: store, clock }).syncCollections();

    expect(second.status).toBe("complete");
    expect(second.resumedFromCheckpoint).toBe(true);
    expect(ids(second.products)).toEqual(["P1", "P2", "P3", "P4", "P10", "P11"]);
    // No home pages, no already-fetched collection pages.
    expect(fetch.calls.map((c) => `${c.url.searchParams.get("layoutId")}@${c.url.searchParams.get("offset")}`)).toEqual([
      "100@2",
      "200@0",
      "200@1",
    ]);
  });

  it("ignores a checkpoint that is too old or for another store", async () => {
    const clock = fakeClock();
    const store = new MemoryCheckpointStore();
    await makeAdapter(fakeInstamart(), { checkpointStore: store, clock }).syncCollections();

    const fetch = fakeInstamart();
    const otherStore = await makeAdapter(fetch, { checkpointStore: store, clock, config: { storeId: "OTHER" } }).syncCollections();
    expect(otherStore.resumedFromCheckpoint).toBe(false);
    expect(fetch.calls).toHaveLength(7);

    clock.advance(49 * 60 * 60_000);
    const stale = await makeAdapter(fakeInstamart(), { checkpointStore: store, clock, config: { storeId: "OTHER" } }).syncCollections();
    expect(stale.resumedFromCheckpoint).toBe(false);
  });

  it("returns partial categories when throttled on the home feed", async () => {
    const fetch = fakeInstamart({ throttle: (url) => (url.pathname.endsWith("/home/v2") && url.searchParams.get("offset") === "1" ? empty() : null) });
    const result = await makeAdapter(fetch).syncCollections();
    expect(result.status).toBe("incomplete");
    expect(result.categoriesStatus).toBe("incomplete");
    expect(result.categories.map((c) => c.id)).toEqual(["category:Fresh Fruits"]);
    expect(result.products).toEqual([]);
  });

  it("stops on access denied without retrying", async () => {
    const fetch = fakeInstamart({ throttle: (url) => (url.pathname.endsWith("/mxn/v2") ? empty(403) : null) });
    const result = await makeAdapter(fetch).syncCollections();
    expect(result.reason).toBe("access_denied");
    expect(fetch.calls.filter((c) => c.url.pathname.endsWith("/mxn/v2"))).toHaveLength(1);
  });

  it("shares one circuit breaker across adapter instances", async () => {
    const clock = fakeClock();
    const breaker = new CircuitBreaker({ now: clock.now });
    const opts = { env: {}, config: { searchPath: "/s", minIntervalMs: 0 }, breaker, logger: silentLogger, now: clock.now, sleep: clock.sleep, checkpointStore: new MemoryCheckpointStore() };
    const throttledFetch = routedFetch(() => empty());
    const healthyFetch = routedFetch(() => json({ products: [] }));
    const a = new InstamartAdapter({ ...opts, fetchImpl: throttledFetch });
    const b = new InstamartAdapter({ ...opts, fetchImpl: healthyFetch });

    await expect(a.search("x", { storeId: "1" })).rejects.toBeInstanceOf(RateLimitedError);
    await expect(b.search("y", { storeId: "1" })).rejects.toBeInstanceOf(CircuitOpenError);
    expect(healthyFetch.calls).toHaveLength(0);
  });

  it("requires a storeId for sync", async () => {
    const adapter = makeAdapter(fakeInstamart(), { config: { storeId: null } });
    await expect(adapter.syncCollections()).rejects.toThrow(/storeId is required/);
  });
});
