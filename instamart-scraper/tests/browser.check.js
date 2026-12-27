// The whole flow in real Chrome, against the local sample site.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { launchBrowser } from "../src/browser.js";
import { loadConfig } from "../src/config.js";
import { InstamartScraper } from "../src/instamart/scraper.js";
import { checkAccuracy } from "../src/report.js";
import { startSampleSite } from "./fake-site.js";

let site, profileDir, config, context;

beforeAll(async () => (site = await startSampleSite()));
afterAll(() => site.close());
beforeEach(async () => {
  site.mode = "normal";
  profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "instamart-test-"));
  config = { ...loadConfig({}), siteUrl: site.url, profileDir, headless: true, settleMs: 100, stepTimeoutMs: 8_000 };
  context = await launchBrowser(config);
});
afterEach(async () => {
  await context.close();
  fs.rmSync(profileDir, { recursive: true, force: true });
});

it("sets the location, searches, and reads several pages", async () => {
  const scraper = new InstamartScraper(context, config);
  expect(await scraper.open()).toEqual({ storeId: "sample-store", address: "Sample address" });

  const milk = await scraper.search("milk", { pages: 5 });
  expect(milk).toMatchObject({ pages: 3, stoppedBy: null });
  expect(milk.products).toHaveLength(180);
  expect(milk.products[0]).toMatchObject({ name: "Sample milk 1", packSize: "500 g", price: 38.7, mrp: 43, availability: "In stock" });

  const bread = await scraper.search("bread");
  expect(bread.products[0].name).toBe("Sample bread 1");
  // Every card on the screen, out-of-stock ones included, matches the extracted data.
  expect(checkAccuracy(await scraper.readScreen(), bread.products)).toMatchObject({ checked: 30, allCorrect: 30, differences: [] });
});

it("can set the location again in a profile that remembers one", async () => {
  await new InstamartScraper(context, config).open();
  await context.close();
  context = await launchBrowser(config);
  expect((await new InstamartScraper(context, config).open()).storeId).toBe("sample-store");
});

it("reports a login prompt", async () => {
  site.mode = "login";
  const scraper = new InstamartScraper(context, config);
  await scraper.open();
  await expect(scraper.search("milk")).rejects.toMatchObject({ code: "LOGIN_REQUIRED", blocked: true });
});

it("keeps the first page when a later one is refused", async () => {
  site.mode = "limited-later";
  const scraper = new InstamartScraper(context, config);
  await scraper.open();
  const result = await scraper.search("milk", { pages: 3 });
  expect(result.products).toHaveLength(60);
  expect(result.stoppedBy).toMatchObject({ code: "RATE_LIMITED" });
});
