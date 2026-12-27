import "dotenv/config";
import { InstamartAdapter } from "./adapters/instamart.adapter.js";
import { createApp } from "./app.js";
import { createLogger } from "./lib/logger.js";
import { createLiveSearch } from "./search/create-live-search.js";

const logger = createLogger();
const app = createApp({
  live: createLiveSearch({ logger: logger.child({ component: "live-search" }) }),
  instamart: new InstamartAdapter({ logger: logger.child({ component: "instamart" }) }),
  logger,
});

const PORT = process.env.PORT ?? 3000;

app.listen(PORT, () => {
  console.log(`Scraper API running on port ${PORT}`);
});
