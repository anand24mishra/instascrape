const FIELDS = ["name", "packSize", "price", "mrp", "availability"];

const same = (a, b) => (typeof a === "string" && typeof b === "string" ? a.trim() === b.trim() : a === b);

/**
 * Compare every product card on the screen with the extracted product of the same ID.
 * A card without an extracted product counts as wrong in every field.
 */
export function checkAccuracy(cards, products) {
  const byLink = new Map(products.map((p) => [p.linkId, p]));
  const correct = Object.fromEntries(FIELDS.map((f) => [f, 0]));
  const differences = [];
  let allCorrect = 0;
  for (const card of cards) {
    const product = byLink.get(card.linkId);
    const wrong = FIELDS.filter((f) => !product || !same(card[f], product[f]));
    for (const f of FIELDS) if (!wrong.includes(f)) correct[f] += 1;
    if (!wrong.length) allCorrect += 1;
    for (const f of wrong) differences.push({ product: card.name, field: f, onScreen: card[f], extracted: product?.[f] ?? null });
  }
  return { checked: cards.length, allCorrect, correct, differences };
}

/** Combine the checks and timings of all searches. */
export function summarise(searches, attempted) {
  const times = searches.map((s) => s.elapsedMs).sort((a, b) => a - b);
  const sum = (pick) => searches.reduce((total, s) => total + pick(s), 0);
  return {
    searches: { attempted, succeeded: searches.length },
    speed: {
      medianMs: times.length ? times[Math.ceil(times.length / 2) - 1] : null,
      slowestMs: times.at(-1) ?? null,
      reachedTarget: searches.filter((s) => s.elapsedMs < 3000 && s.distinctProducts >= 50).length,
    },
    accuracy: {
      checked: sum((s) => s.accuracy.checked),
      allCorrect: sum((s) => s.accuracy.allCorrect),
      correct: Object.fromEntries(FIELDS.map((f) => [f, sum((s) => s.accuracy.correct[f])])),
      differences: searches.flatMap((s) => s.accuracy.differences),
    },
  };
}
