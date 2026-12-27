export const TARGETS = { withinMs: 3_000, withinShare: 0.9, successShare: 0.95, productCount: 100, productShare: 0.8, minSearches: 100 };

const percentile = (sorted, p) => (sorted.length ? sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)] : null);

/** Summary of finished searches. A search succeeds only when it returned products. */
export function report(results, targets = TARGETS) {
  const n = results.length;
  const share = (test) => (n ? results.filter(test).length / n : 0);
  const times = results.map((r) => r.ms).sort((a, b) => a - b);
  const failures = {};
  for (const r of results) if (r.status !== "ok") failures[r.failure ?? r.status] = (failures[r.failure ?? r.status] ?? 0) + 1;

  const summary = {
    searches: n,
    success: share((r) => r.status === "ok"),
    // Failures count as slow: a quick refusal is not a fast search.
    successWithinLimit: share((r) => r.status === "ok" && r.ms <= targets.withinMs),
    reachedProductCount: share((r) => r.products.length >= targets.productCount),
    partial: share((r) => r.status === "ok" && !r.complete),
    p50Ms: percentile(times, 50),
    p90Ms: percentile(times, 90),
    maxMs: times.at(-1) ?? null,
    failures,
  };
  const checks = {
    enoughSearches: n >= targets.minSearches,
    success: summary.success >= targets.successShare,
    speed: summary.successWithinLimit >= targets.withinShare,
    products: summary.reachedProductCount >= targets.productShare,
  };
  return { ...summary, checks, pass: Object.values(checks).every(Boolean) };
}
