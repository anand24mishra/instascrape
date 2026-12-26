// Fetch Instamart products: every campaign collection, then every category and
// all of its sub-categories. Use --collections-only to skip the categories.
//
// Usage:
//   npm run scrape            # resumes from the last checkpoint if there is one
//   npm run scrape -- --fresh # ignore the checkpoint and start over
//
// Tables go to stdout; structured JSON logs go to stderr (LOG_LEVEL=debug for more).
// Exit code: 0 = complete, 2 = incomplete (partial data returned), 1 = error.

import "dotenv/config";
import { InstamartAdapter } from "./adapters/instamart.adapter.js";

const fresh = process.argv.includes("--fresh");
const collectionsOnly = process.argv.includes("--collections-only");

async function main() {
  const adapter = new InstamartAdapter();
  const sync = collectionsOnly ? adapter.syncCollections : adapter.syncCatalog;
  const result = await sync.call(adapter, {}, { resume: !fresh });

  console.log("\nCategories");
  console.table(result.categories.map(({ type, section, name, layoutId }) => ({ type, section, name, layoutId })));

  console.log("\nCollections");
  console.table(
    result.collections.map(({ layoutId, name, status, productCount, nextOffset, lastError }) => ({
      layoutId,
      name,
      status,
      products: productCount,
      nextOffset,
      error: lastError?.reason ?? "",
    }))
  );

  if (result.categoryListings.length) {
    console.log("\nCategories (products)");
    console.table(
      result.categoryListings.map(({ section, name, status, tabsDone, tabsTotal, productCount, lastError }) => ({
        section,
        name,
        status,
        subCategories: tabsTotal == null ? "" : `${tabsDone}/${tabsTotal}`,
        products: productCount,
        error: lastError?.reason ?? "",
      }))
    );
  }

  console.log(`\nProducts (${result.products.length})`);
  console.table(
    result.products.map(({ name, brand, quantity, price, mrp, inStock }) => ({
      name,
      brand,
      quantity,
      price,
      mrp,
      inStock,
    }))
  );

  if (result.status === "complete") {
    console.log("\nSync status: COMPLETE");
  } else {
    const wait = result.retryAfterMs ? ` Try again in ~${Math.ceil(result.retryAfterMs / 1000)}s.` : "";
    console.log(`\nSync status: INCOMPLETE (${result.reason}). Partial data shown; progress is checkpointed.${wait}`);
    process.exitCode = 2;
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
