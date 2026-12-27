import express from "express";
import { CircuitOpenError, InstamartError, RateLimitedError } from "./lib/errors.js";
import { silentLogger } from "./lib/logger.js";

const PAUSED = new Set(["rate_limited", "paused"]);

export function createApp({ live, instamart, logger = silentLogger }) {
  const app = express();

  app.get("/api/v1/instamart/search", async (req, res) => {
    const { query, lat, lng, storeId } = req.query;
    try {
      if (lat === undefined && lng === undefined && storeId) return await searchByStore(req, res);

      const place = { lat: coordinate(lat, 90), lng: coordinate(lng, 180) };
      if (typeof query !== "string" || !query.trim() || place.lat === null || place.lng === null) {
        return res.status(400).json({ error: "query, lat and lng are required" });
      }
      const result = await live.search({ query, ...place });
      if (result.status === "error") {
        if (result.retryAfterMs) res.set("Retry-After", String(Math.ceil(result.retryAfterMs / 1000)));
        const status = PAUSED.has(result.failure) ? 503 : result.failure === "timeout" ? 504 : 502;
        return res.status(status).json({ error: "Search failed", failure: result.failure, ms: result.ms });
      }
      res.json({
        platform: "instamart",
        count: result.products.length,
        complete: result.complete,
        cached: result.cached,
        ms: result.ms,
        products: result.products,
      });
    } catch (error) {
      logger.error("search handler failed", { message: error.message });
      res.status(500).json({ error: "Internal error" });
    }
  });

  // The older search by store id, through the crawler's paced client.
  async function searchByStore(req, res) {
    const { query, storeId } = req.query;
    if (!query) return res.status(400).json({ error: "query is required" });
    try {
      const products = await instamart.search(query, { storeId });
      return res.json({ platform: "instamart", count: products.length, products });
    } catch (error) {
      if (error instanceof RateLimitedError || error instanceof CircuitOpenError) {
        const retryAfterSeconds = error.retryAfterMs != null ? Math.ceil(error.retryAfterMs / 1000) : null;
        if (retryAfterSeconds) res.set("Retry-After", String(retryAfterSeconds));
        return res.status(503).json({
          error: "Provider is rate limiting requests, try again later",
          code: error.code,
          retryAfterSeconds,
        });
      }
      if (error instanceof InstamartError) {
        return res.status(502).json({ error: "Provider request failed", upstreamStatus: error.status ?? null });
      }
      throw error;
    }
  }

  return app;
}

function coordinate(value, max) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= max ? n : null;
}
