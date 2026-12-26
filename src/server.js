import "dotenv/config";
import express from "express";
import { InstamartAdapter } from "./adapters/instamart.adapter.js";
import { CircuitOpenError, InstamartError, RateLimitedError } from "./lib/errors.js";

const app = express();
const instamart = new InstamartAdapter();

app.get("/api/v1/instamart/search", async (req, res) => {
  try {
    const { query, storeId } = req.query;

    if (!query || !storeId) {
      return res.status(400).json({
        error: "query and storeId are required",
      });
    }

    const products = await instamart.search(query, {
      storeId,
    });

    res.json({
      platform: "instamart",
      count: products.length,
      products,
    });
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
      return res.status(502).json({
        error: "Provider request failed",
        upstreamStatus: error.status ?? null,
      });
    }
    instamart.logger.error("search handler failed", { message: error.message });
    res.status(500).json({ error: "Internal error" });
  }
});

const PORT = process.env.PORT ?? 3000;

app.listen(PORT, () => {
  console.log(`Scraper API running on port ${PORT}`);
});
