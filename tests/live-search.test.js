import { afterEach, describe, expect, it } from "vitest";
import { DirectTransport } from "../src/search/direct-transport.js";
import { createLiveSearch } from "../src/search/create-live-search.js";
import { LiveSearch } from "../src/search/live-search.js";
import { report } from "../src/bench-report.js";
import { collectionPage } from "./fixtures.js";
import { json } from "./helpers.js";
import { startFakeInstamart } from "./support/fake-instamart.js";

const HERE = { query: "milk", lat: 12.97, lng: 77.61 };
const PAGE = (...ids) => json(collectionPage({ ids }));
const wait = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)));
  });

/** handler({ page, call, signal }) => Response; `call` counts the requests for that page. */
function make(handler, options = {}) {
  const calls = [];
  const transport = {
    async fetchPage({ page, signal }) {
      const call = calls.filter((p) => p === page).length;
      calls.push(page);
      const res = await handler({ page, call, signal });
      return { url: "fake", status: res.status, headers: res.headers, text: await res.text() };
    },
  };
  return { live: new LiveSearch({ transport, deadlineMs: 200, secondTryMs: 60, ...options }), calls };
}

const ids = (r) => r.products.map((p) => p.productId);

describe("LiveSearch", () => {
  it("fetches both pages at once and returns each product one time", async () => {
    const { live, calls } = make(async ({ page }) => (await wait(40), page === 0 ? PAGE(1, 2) : PAGE(2, 3)));
    const r = await live.search(HERE);
    expect(r).toMatchObject({ status: "ok", complete: true, cached: false });
    expect(ids(r)).toEqual(["P1", "P2", "P3"]);
    expect(calls).toEqual([0, 1]);
    expect(r.ms).toBeLessThan(80);
  });

  it("returns what has arrived by the deadline, and does not cache it", async () => {
    const { live } = make(async ({ page, signal }) => (page === 0 ? PAGE(1) : (await wait(5_000, signal), PAGE(2))));
    const r = await live.search(HERE);
    expect(r).toMatchObject({ status: "ok", complete: false });
    expect(ids(r)).toEqual(["P1"]);
    expect((await live.search(HERE)).cached).toBe(false);
  });

  it("times out when nothing arrived", async () => {
    const { live } = make(async ({ signal }) => (await wait(5_000, signal), PAGE(1)));
    const r = await live.search(HERE);
    expect(r).toMatchObject({ status: "error", failure: "timeout", products: [] });
    expect(r.ms).toBeLessThan(300);
  });

  it("asks a silent page once more and uses the first answer", async () => {
    const { live, calls } = make(async ({ call, signal }) => (call === 0 && (await wait(5_000, signal)), PAGE(1)), { pages: 1 });
    expect((await live.search(HERE)).status).toBe("ok");
    expect(calls).toHaveLength(2);
  });

  it("tries a server error once more", async () => {
    const { live, calls } = make(({ call }) => (call === 0 ? json({}, { status: 502 }) : PAGE(1)), { pages: 1 });
    expect((await live.search(HERE)).status).toBe("ok");
    expect(calls).toHaveLength(2);
  });

  for (const [name, body, failure] of [
    ["429", { statusCode: 429 }, "rate_limited"],
    ["400", { statusCode: 400 }, "rejected"],
    ["403", { statusCode: 403 }, "access_denied"],
  ]) {
    it(`never asks again after a refusal (${name})`, async () => {
      const { live, calls } = make(() => json(body), { pages: 1 });
      expect(await live.search(HERE)).toMatchObject({ status: "error", failure });
      await wait(80);
      expect(calls).toHaveLength(1);
    });
  }

  it("one refused search does not fail the searches beside it", async () => {
    let n = 0;
    const { live } = make(async () => (await wait(10), n++ === 0 ? json({ statusCode: 429 }) : PAGE(1)), { pages: 1 });
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) => live.search({ ...HERE, query: `q${i}` })));
    expect(all.filter((r) => r.status === "ok")).toHaveLength(9);
  });

  it("stops sending while the provider has asked for a wait", async () => {
    const { live, calls } = make(() => json({ statusCode: 429 }, { headers: { "retry-after": "30" } }), { pages: 1 });
    await live.search(HERE);
    const r = await live.search(HERE);
    expect(r.failure).toBe("paused");
    expect(r.retryAfterMs).toBeGreaterThan(29_000);
    expect(calls).toHaveLength(1);
  });

  it("shares one request between identical searches, then answers from the cache", async () => {
    const { live, calls } = make(async () => (await wait(20), PAGE(1)), { pages: 1 });
    await Promise.all([live.search(HERE), live.search({ ...HERE, query: "  MILK " })]);
    expect((await live.search(HERE)).cached).toBe(true);
    expect(calls).toHaveLength(1);
    await live.search({ ...HERE, lat: 13.5 });
    expect(calls).toHaveLength(2);
  });

  it("tells nothing found from rows it could not read", async () => {
    expect((await make(() => PAGE()).live.search(HERE)).status).toBe("empty");
    const unpriced = collectionPage({ ids: [1] });
    unpriced.data.cards[1].card.card.gridElements.infoWithStyle.items[0].variations[0].price = {};
    expect(await make(() => json(unpriced)).live.search(HERE)).toMatchObject({ status: "error", failure: "unusable_rows" });
  });

  it("never has more than maxConcurrent requests out", async () => {
    let now = 0;
    let peak = 0;
    const { live } = make(async () => {
      peak = Math.max(peak, ++now);
      await wait(10);
      now -= 1;
      return PAGE(1);
    }, { maxConcurrent: 3 });
    const all = await Promise.all(Array.from({ length: 10 }, (_, i) => live.search({ ...HERE, query: `q${i}` })));
    expect(all.every((r) => r.status === "ok")).toBe(true);
    expect(peak).toBe(3);
  });

  it("refuses a missing query or bad coordinates", async () => {
    const { live } = make(() => PAGE(1));
    await expect(live.search({ ...HERE, query: " " })).rejects.toThrow(/query/);
    await expect(live.search({ ...HERE, lat: NaN })).rejects.toThrow(/lat and lng/);
  });
});

describe("DirectTransport", () => {
  it("posts the search with the place in the cookie and sends no matcher", async () => {
    let sent;
    const t = new DirectTransport({ baseUrl: "https://x.test/api/", userAgent: "ua", fetchImpl: async (url, init) => ((sent = { url, init }), PAGE(1)) });
    await t.fetchPage({ ...HERE, page: 1 });
    expect(sent.url).toBe("https://x.test/api/search/v2?offset=1&ageConsent=false");
    expect(sent.init.method).toBe("POST");
    expect(JSON.parse(sent.init.body)).toMatchObject({ query: "milk", search_results_offset: "1" });
    expect(decodeURIComponent(sent.init.headers.cookie)).toContain('"lat":12.97,"lng":77.61');
    expect(sent.init.headers.matcher).toBeUndefined();
  });
});

describe("against a local fake server", () => {
  let server;
  afterEach(() => server?.close());

  it("answers 30 searches at once within 3 s although 5% of replies take 6 s", async () => {
    server = await startFakeInstamart({ slowShare: 0.05 });
    const live = createLiveSearch({ env: { INSTAMART_BASE_URL: server.baseUrl }, maxConcurrent: 60 });
    const all = await Promise.all(Array.from({ length: 30 }, (_, i) => live.search({ ...HERE, query: `q${i}` })));
    const r = report(all);
    expect(r.success).toBeGreaterThanOrEqual(0.95);
    expect(r.maxMs).toBeLessThan(3_000);
  }, 10_000);
});

describe("report", () => {
  it("counts a fast failure as a miss, not as a fast search", () => {
    const ok = { status: "ok", complete: true, ms: 900, products: Array(120) };
    const refused = { status: "error", failure: "rate_limited", ms: 50, products: [] };
    const r = report([...Array(80).fill(ok), ...Array(20).fill(refused)]);
    expect(r).toMatchObject({ success: 0.8, successWithinLimit: 0.8, failures: { rate_limited: 20 }, pass: false });
    expect(report(Array(100).fill(ok)).pass).toBe(true);
    expect(report(Array(20).fill(ok)).checks.enoughSearches).toBe(false);
  });
});
