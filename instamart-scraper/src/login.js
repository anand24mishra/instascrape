// Opens the scraper's own Chrome window so you can sign in once. The profile folder remembers it.
import { launchBrowser } from "./browser.js";
import { loadConfig } from "./config.js";

try {
  const config = loadConfig();
  const context = await launchBrowser({ ...config, headless: false });
  const closed = new Promise((resolve) => context.on("close", resolve));
  await context.pages()[0].goto(config.siteUrl);
  console.log("Sign in to Instamart in the Chrome window, then close the window.");
  await closed;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
