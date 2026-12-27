import fs from "node:fs";
import path from "node:path";

const rupees = (value) => (value == null ? "-" : `₹${value}`);
const shorten = (text, length) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

export function printProducts(products, limit = 15) {
  console.table(
    products.slice(0, limit).map((p) => ({
      Name: shorten(p.name, 50),
      Pack: p.packSize ?? "-",
      Price: rupees(p.price),
      MRP: rupees(p.mrp),
      Availability: p.availability,
    }))
  );
  if (products.length > limit) console.log(`  … and ${products.length - limit} more in the saved files`);
}

const seconds = (ms) => (ms == null ? "-" : `${(ms / 1000).toFixed(1)}s`);
const share = (part, whole) => (whole ? `${part} of ${whole} (${((100 * part) / whole).toFixed(1)}%)` : "nothing to check");

export function printReport({ searches, speed, accuracy }) {
  const { checked, correct } = accuracy;
  console.log("\n================ RESULTS ================");
  console.log(`Searches that worked:      ${share(searches.succeeded, searches.attempted)}`);
  console.log("\nSPEED (from typing the search to having all products)");
  console.log(`  Median / slowest:        ${seconds(speed.medianMs)} / ${seconds(speed.slowestMs)}`);
  console.log(`  50+ products under 3s:   ${share(speed.reachedTarget, searches.attempted)}`);
  console.log("\nACCURACY (extracted data compared with the product cards on the screen)");
  console.log(`  Name:                    ${share(correct.name, checked)}`);
  console.log(`  Pack size:               ${share(correct.packSize, checked)}`);
  console.log(`  Price:                   ${share(correct.price, checked)}`);
  console.log(`  MRP:                     ${share(correct.mrp, checked)}`);
  console.log(`  Availability:            ${share(correct.availability, checked)}`);
  console.log(`  All five correct:        ${share(accuracy.allCorrect, checked)}`);
  if (accuracy.differences.length) {
    console.log("\nDifferences:");
    console.table(accuracy.differences.slice(0, 10));
  }
}

const COLUMNS = ["query", "name", "brand", "packSize", "price", "mrp", "availability", "linkId", "productId", "id"];

function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@]/.test(text)) text = `'${text}`; // stop spreadsheets from running it as a formula
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Save the run as JSON and CSV. Returns both file paths. */
export function saveRun(run, directory) {
  fs.mkdirSync(directory, { recursive: true });
  const base = path.join(directory, `instamart-${run.finishedAt.replace(/[:.]/g, "-")}`);
  const rows = run.searches.flatMap((s) => s.products.map((p) => ({ query: s.query, ...p })));
  fs.writeFileSync(`${base}.json`, JSON.stringify(run, null, 2));
  fs.writeFileSync(`${base}.csv`, [COLUMNS, ...rows.map((r) => COLUMNS.map((c) => r[c]))].map((r) => r.map(csvCell).join(",")).join("\n"));
  return [`${base}.json`, `${base}.csv`];
}
