// Print every category and its sub-categories discovered so far.
// Reads the saved checkpoint only: sends no requests to Instamart.
//
// Usage: npm run subcategories            (add -- --json for JSON output)

import "dotenv/config";
import { InstamartAdapter } from "./adapters/instamart.adapter.js";
import { silentLogger } from "./lib/logger.js";

const asJson = process.argv.includes("--json");
const adapter = new InstamartAdapter({ logger: silentLogger });
const categories = await adapter.listKnownSubCategories();

if (asJson) {
  console.log(JSON.stringify(categories, null, 2));
} else if (categories.length === 0) {
  console.log("Nothing saved yet. Run `npm run scrape` first.");
} else {
  let section = null;
  for (const c of categories) {
    if (c.section !== section) {
      section = c.section;
      console.log(`\n${section}`);
    }
    if (!c.discovered) {
      console.log(`  ${c.category}: (not discovered yet)`);
      continue;
    }
    const fetched = c.subCategories.filter((s) => s.fetched).length;
    console.log(`  ${c.category} (${fetched}/${c.subCategories.length} fetched)`);
    for (const s of c.subCategories) console.log(`    ${s.fetched ? "✓" : "·"} ${s.name}`);
  }
  const discovered = categories.filter((c) => c.discovered).length;
  const total = categories.reduce((n, c) => n + c.subCategories.length, 0);
  console.log(`\n${discovered}/${categories.length} categories discovered, ${total} sub-categories known.`);
}
