import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { proxyOptions } from "../src/browser.js";
import { loadConfig } from "../src/config.js";
import { nextPage, parseProducts } from "../src/instamart/parser.js";
import { readReply } from "../src/instamart/reply.js";
import { saveRun } from "../src/output.js";
import { checkAccuracy, summarise } from "../src/report.js";

const pack = (skuId, inventory) => ({
  skuId, quantityDescription: "500 ml", inventory,
  price: { offerPrice: { units: "49", nanos: 500_000_000 }, mrp: { units: "60" } },
});
const dataWith = (...variations) => ({
  cards: [{ card: { card: { gridElements: { infoWithStyle: { items: [{ productId: "p", displayName: "Milk", inStock: true, variations }] } } } } }],
});

describe("product extraction", () => {
  it("reads name, price, MRP and availability for each pack size", () => {
    const rows = parseProducts(dataWith(pack("a", { inStock: true }), pack("b", { inStock: false }), pack("c"), pack("a")));
    expect(rows.map((r) => [r.name, r.price, r.mrp, r.availability])).toEqual([
      ["Milk", 49.5, 60, "In stock"],
      ["Milk", 49.5, 60, "Out of stock"],
      ["Milk", 49.5, 60, "Unknown"],
    ]);
  });

  it("follows pages only forwards", () => {
    const data = { pageOffset: { nextOffset: "1" }, searchResultsOffset: 32 };
    expect(nextPage(data, 0)).toEqual({ offset: 1, resultsOffset: "32" });
    expect(nextPage(data, 1)).toBeNull();
    expect(nextPage({ pageOffset: { nextOffset: "" } }, 0)).toBeNull();
  });
});

it.each([
  [403, "", "REFUSED", true],
  [202, "", "BROWSER_CHECK", true],
  [200, '{"statusCode":429}', "RATE_LIMITED", true],
  [200, "", "EMPTY_REPLY", true],
  [200, "<html>", "BAD_REPLY", false],
  [500, "", "HTTP_ERROR", false],
])("reply %s %s is %s", (status, text, code, blocked) => {
  expect(() => readReply({ status, text })).toThrow(expect.objectContaining({ code, blocked }));
});

describe("settings", () => {
  const proxy = { PROXY_ENABLED: "true", PROXY_SERVER: "http://host.example:9999", PROXY_USERNAME: "key-session-{session}", PROXY_PASSWORD: "x" };

  it("uses the proxy only when it is enabled, with one session id per browser", () => {
    expect(loadConfig({ ...proxy, PROXY_ENABLED: "false" }).proxy).toBeNull();
    expect(proxyOptions(loadConfig(proxy).proxy, "ab12")).toEqual({ server: "http://host.example:9999", username: "key-session-ab12", password: "x" });
    expect(proxyOptions(null)).toBeUndefined();
  });

  it("names a wrong setting without revealing its value", () => {
    expect(() => loadConfig({ PROXY_ENABLED: "true" })).toThrow(/^Invalid setting: PROXY_SERVER$/);
    expect(() => loadConfig({ ...proxy, PROXY_SERVER: "secret" })).toThrow(/^Invalid setting: PROXY_SERVER$/);
  });
});

describe("accuracy and speed", () => {
  const product = { linkId: "A", name: "Milk", packSize: "1 l", price: 63, mrp: 64, availability: "In stock" };

  it("counts every wrong field, and a missing product as wrong in all", () => {
    const cards = [product, { ...product, price: 60 }, { ...product, linkId: "missing" }];
    const accuracy = checkAccuracy(cards, [product]);
    expect(accuracy).toMatchObject({ checked: 3, allCorrect: 1, correct: { name: 2, price: 1, mrp: 2 } });
    expect(accuracy.differences[0]).toEqual({ product: "Milk", field: "price", onScreen: 60, extracted: 63 });
  });

  it("needs both 50 products and under 3 seconds, and counts failed searches", () => {
    const search = (elapsedMs, distinctProducts) => ({ elapsedMs, distinctProducts, accuracy: checkAccuracy([], []) });
    const { searches, speed } = summarise([search(2000, 60), search(4000, 60), search(1000, 20)], 4);
    expect(searches).toEqual({ attempted: 4, succeeded: 3 });
    expect(speed).toEqual({ medianMs: 2000, slowestMs: 4000, reachedTarget: 1 });
  });
});

it("writes CSV that spreadsheets open safely", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "instamart-csv-"));
  const products = [{ name: '=1+1, "big"', price: 10 }];
  const [, csv] = saveRun({ finishedAt: "2026-01-01T00:00:00.000Z", searches: [{ query: "q", products }] }, dir);
  expect(fs.readFileSync(csv, "utf8").split("\n")[1]).toBe(`q,"'=1+1, ""big""",,,10,,,,,`);
  fs.rmSync(dir, { recursive: true });
});
