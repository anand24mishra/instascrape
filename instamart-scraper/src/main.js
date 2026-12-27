// Searches Instamart in a real browser, extracts the products, and measures accuracy and speed.
//
//   npm run demo
//   npm run demo -- --query "milk,bread,eggs" --pages 2
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { launchBrowser, lookUpExitIp } from "./browser.js";
import { loadConfig, PROJECT_ROOT } from "./config.js";
import { ScraperError } from "./errors.js";
import { InstamartScraper } from "./instamart/scraper.js";
import { printProducts, printReport, saveRun } from "./output.js";
import { checkAccuracy, summarise } from "./report.js";

const MAX_PAGES = 5;

function readOptions() {
  const { values } = parseArgs({
    options: { query: { type: "string", default: "milk,bread,eggs" }, pages: { type: "string", default: "2" } },
  });
  const queries = values.query.split(",").map((q) => q.trim()).filter(Boolean);
  const pages = Number(values.pages);
  if (!queries.length) throw new Error("--query needs at least one search word");
  if (!Number.isInteger(pages) || pages < 1 || pages > MAX_PAGES) throw new Error(`--pages must be 1 to ${MAX_PAGES}`);
  return { queries, pages };
}

const step = (number, text) => console.log(`\n[${number}/4] ${text}`);

/** Search for every word, checking each result against the screen. Stops as soon as Instamart refuses. */
async function searchAll(scraper, { queries, pages }, gapMs) {
  const searches = [];
  let attempted = 0;
  let failed = false;
  for (const query of queries) {
    if (attempted > 0) await sleep(gapMs);
    attempted += 1;
    let refusal = null;
    try {
      const { stoppedBy, ...result } = await scraper.search(query, { pages });
      const accuracy = checkAccuracy(await scraper.readScreen(), result.products);
      searches.push({ ...result, complete: !stoppedBy, accuracy });
      console.log(
        `\n  "${query}": ${result.distinctProducts} products (${result.products.length} pack sizes), ` +
          `${result.pages} page(s), ${(result.elapsedMs / 1000).toFixed(1)}s`
      );
      printProducts(result.products);
      refusal = stoppedBy;
      if (stoppedBy) console.log(`  Later pages are missing: ${stoppedBy.message}`);
    } catch (error) {
      if (!(error instanceof ScraperError)) throw error;
      console.log(`\n  "${query}" failed: ${error.message}`);
      refusal = error;
    }
    failed ||= refusal !== null;
    if (refusal?.blocked) {
      console.log("  Stopping: Instamart is refusing requests. Wait before trying again.");
      break;
    }
  }
  return { searches, attempted, failed };
}

let context;
try {
  const options = readOptions();
  const config = loadConfig();

  step(1, "Launching the browser");
  context = await launchBrowser(config);
  console.log(`  Chrome is ready${config.headless ? " (no window)" : ""}`);

  step(2, "Connecting");
  if (config.proxy) {
    const exit = await lookUpExitIp(context);
    console.log(exit ? `  Proxy is on: ${exit.city}, ${exit.country}, ${exit.org}` : "  Proxy is on; its location could not be looked up");
  } else {
    console.log("  Proxy is off (set PROXY_ENABLED=true to use it)");
  }

  step(3, "Opening Instamart and setting the location");
  const scraper = new InstamartScraper(context, config);
  const store = await scraper.open();
  console.log(`  Store ${store.storeId}: ${store.address}`);

  step(4, "Searching and extracting products");
  const { searches, attempted, failed } = await searchAll(scraper, options, config.searchGapMs);
  const report = summarise(searches, attempted);
  printReport(report);

  const run = { finishedAt: new Date().toISOString(), location: config.location, store, proxy: Boolean(config.proxy), report, searches };
  const files = saveRun(run, path.join(PROJECT_ROOT, "output"));
  console.log(`\nSaved:\n${files.map((f) => `  ${path.relative(process.cwd(), f)}`).join("\n")}`);
  if (failed) process.exitCode = 1;
} catch (error) {
  console.error(`\n${error instanceof ScraperError ? `[${error.code}] ` : ""}${error.message}`);
  process.exitCode = 1;
} finally {
  await context?.close();
}
