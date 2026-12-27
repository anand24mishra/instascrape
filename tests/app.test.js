import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";

let server;
afterEach(() => server?.close());

async function get(query, { result, instamart } = {}) {
  const seen = [];
  const live = { search: async (q) => (seen.push(q), result) };
  server = createApp({ live, instamart }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/instamart/search?${query}`);
  return { status: res.status, headers: res.headers, body: await res.json(), seen };
}

describe("GET /api/v1/instamart/search", () => {
  it("searches by coordinates", async () => {
    const result = { status: "ok", products: [{ productId: "P1" }], complete: true, cached: false, ms: 5 };
    const r = await get("query=milk&lat=12.97&lng=77.61", { result });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ count: 1, complete: true });
    expect(r.seen).toEqual([{ query: "milk", lat: 12.97, lng: 77.61 }]);
  });

  for (const q of ["query=milk", "query=milk&lat=&lng=77", "query=milk&lat=95&lng=77", "lat=12&lng=77", "query=milk&lat=12&lng=77&lng=78"]) {
    it(`answers 400 for ${q}`, async () => expect((await get(q)).status).toBe(400));
  }

  for (const [failure, status] of [["rate_limited", 503], ["paused", 503], ["timeout", 504], ["rejected", 502]]) {
    it(`answers ${status} for ${failure}`, async () => {
      const r = await get("query=milk&lat=12&lng=77", { result: { status: "error", failure, retryAfterMs: 1_500, products: [], ms: 9 } });
      expect(r.status).toBe(status);
      expect(r.body.failure).toBe(failure);
      expect(r.headers.get("retry-after")).toBe("2");
    });
  }

  it("still accepts a store id", async () => {
    const r = await get("query=milk&storeId=1", { instamart: { search: async (q, c) => [{ q, ...c }] } });
    expect(r.body.products).toEqual([{ q: "milk", storeId: "1" }]);
  });
});
