// Measure live search against the targets: 90% within 3 s, 95% success, 100 products.
//
//   npm run bench                              # 120 searches, 3 at a time
//   npm run bench -- --searches 120 --at-once 5
//
// This sends real requests to Instamart (up to 4 for each search). The cache is
// off, so every search is a real one. It stops early when the first 10 searches
// all fail, because more requests would teach nothing.
// Exit code: 0 = every target met, 2 = a target missed, 1 = error.

import "dotenv/config";
import { parseArgs } from "node:util";
import { report } from "./bench-report.js";
import { createLiveSearch } from "./search/create-live-search.js";

// Public areas, not anyone's address.
const PLACES = [
  { name: "Gurugram", lat: 28.4642, lng: 77.0823 },
  { name: "Bengaluru", lat: 12.9731, lng: 77.617 },
  { name: "Mumbai", lat: 19.1176, lng: 72.906 },
];
const QUERIES = [
  "milk", "bread", "eggs", "atta", "paneer", "chips", "butter", "onion", "noodles", "toothpaste",
  "rice", "sugar", "tea", "coffee", "biscuits", "curd", "tomato", "potato", "banana", "cooking oil",
  "salt", "dal", "ghee", "shampoo", "soap", "detergent", "chocolate", "juice", "cheese", "honey",
  "oats", "poha", "ketchup", "pickle", "peanut butter", "popcorn", "almonds", "ice cream", "diapers", "handwash",
];

const { values } = parseArgs({
  options: { searches: { type: "string", default: "120" }, "at-once": { type: "string", default: "3" } },
});
const total = Number(values.searches);
const atOnce = Number(values["at-once"]);
if (!Number.isInteger(total) || total < 1 || !Number.isInteger(atOnce) || atOnce < 1) {
  console.error("--searches and --at-once must be whole numbers above 0");
  process.exit(1);
}

const live = createLiveSearch({ cacheTtlMs: 0, emptyTtlMs: 0 });
const jobs = Array.from({ length: total }, (_, i) => ({
  place: PLACES[i % PLACES.length],
  query: QUERIES[Math.floor(i / PLACES.length) % QUERIES.length],
}));
const results = [];
let stopped = false;

async function worker() {
  while (jobs.length && !stopped) {
    const { place, query } = jobs.shift();
    const r = await live.search({ query, lat: place.lat, lng: place.lng });
    results.push(r);
    console.log(`${place.name.padEnd(10)} ${query.padEnd(14)} ${(r.failure ?? r.status).padEnd(16)} ${String(r.products.length).padStart(4)} products ${r.ms} ms`);
    if (results.length >= 10 && results.every((x) => x.status === "error")) stopped = true;
  }
}
await Promise.all(Array.from({ length: atOnce }, worker));

const summary = report(results);
console.log(JSON.stringify(summary, null, 2));
if (stopped) console.log("Stopped early: every search failed.");
process.exitCode = summary.pass ? 0 : 2;
