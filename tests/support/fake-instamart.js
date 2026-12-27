import { createServer } from "node:http";
import { collectionPage, productItem } from "../fixtures.js";

/** Repeatable pseudo-random numbers, so a run can be repeated exactly. */
export function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/**
 * A made-up Instamart on localhost. Its timings and refusal rates are
 * settings, not measurements: it tests our code, not the real service.
 */
export async function startFakeInstamart({
  minMs = 300,
  maxMs = 900,
  slowShare = 0,
  slowMs = 6_000,
  refuseShare = 0,
  perPage = 60,
  random = seeded(),
} = {}) {
  const stats = { requests: 0, refused: 0 };
  const server = createServer((req, res) => {
    stats.requests += 1;
    const page = Number(new URL(req.url, "http://x").searchParams.get("offset"));
    const refused = random() < refuseShare;
    const delay = random() < slowShare ? slowMs : minMs + random() * (maxMs - minMs);
    req.resume();
    const timer = setTimeout(() => {
      res.setHeader("content-type", "application/json");
      if (refused) {
        stats.refused += 1;
        return res.end(JSON.stringify({ statusCode: 429 }));
      }
      const body = collectionPage({ ids: [] });
      const ids = Array.from({ length: perPage }, (_, i) => page * perPage + i);
      body.data.cards[1].card.card.gridElements.infoWithStyle.items = ids.map((id) => productItem(id));
      res.end(JSON.stringify(body));
    }, delay);
    res.on("close", () => clearTimeout(timer));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/api/instamart`,
    stats,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
