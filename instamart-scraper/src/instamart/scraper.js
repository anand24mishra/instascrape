import { loginRequired, ScraperError } from "../errors.js";
import { nextPage, parseProducts } from "./parser.js";
import { assertAllowed, readReply } from "./reply.js";
import { readScreen } from "./screen.js";
import { loginPrompt, paths, selectors } from "./site.js";

const isNear = (a, b) => typeof a === "number" && Math.abs(a - b) <= 0.00005; // about 5 m
const pathOf = (response) => new URL(response.url()).pathname;
const readResponse = async (response) => ({ status: response.status(), text: await response.text() });

/** Uses the Instamart website in an open browser: set the location once, then search many times. */
export class InstamartScraper {
  #searchRequest = null; // the site's own search request, reused to read further pages
  #pageStatus = null;

  constructor(context, config) {
    this.config = config;
    this.page = context.pages()[0];
    this.store = null;
    this.page.on("response", (r) => {
      if (r.request().isNavigationRequest() && r.frame() === this.page.mainFrame()) this.#pageStatus = r.status();
    });
  }

  /** Open Instamart and choose the browser's location. Returns { storeId, address }. */
  async open() {
    return this.#explainFailures(async () => {
      await this.page.goto(this.config.siteUrl, { waitUntil: "domcontentloaded" });
      this.store = await this.#setLocation();
      return this.store;
    });
  }

  /** Search and return { query, pages, stoppedBy, elapsedMs, distinctProducts, products }. */
  async search(query, { pages = 1 } = {}) {
    const startedAt = Date.now();
    let data = readReply(await this.#typeSearch(query));
    const products = new Map(parseProducts(data).map((p) => [p.id, p]));
    if (!products.size) throw new ScraperError("NO_PRODUCTS", `Instamart returned no products for "${query}"`);

    let pagesRead = 1;
    let stoppedBy = null;
    let next = nextPage(data, 0);
    while (next && pagesRead < pages) {
      try {
        data = readReply(await this.#fetchPage(query, next));
      } catch (error) {
        stoppedBy = error; // keep the pages we have, and report that they are not all
        break;
      }
      for (const p of parseProducts(data)) products.set(p.id, p);
      pagesRead += 1;
      next = nextPage(data, next.offset);
    }
    const rows = [...products.values()];
    return {
      query,
      pages: pagesRead,
      stoppedBy,
      elapsedMs: Date.now() - startedAt,
      distinctProducts: new Set(rows.map((p) => p.productId)).size,
      products: rows,
    };
  }

  /** The product cards now on the screen, used to check the extracted data. */
  readScreen() {
    return this.#explainFailures(() => readScreen(this.page));
  }

  async #setLocation() {
    const { page } = this;
    const { settleMs, location } = this.config;
    const gpsButton = page.locator(selectors.useCurrentLocation).first();
    const savedAddress = page.locator(selectors.currentAddress).first();

    // New visitors see the location picker. A signed-in profile shows its last address instead.
    await gpsButton.or(savedAddress).first().waitFor({ timeout: Math.min(15_000, this.config.stepTimeoutMs) }).catch(() => {});
    await this.#assertNoLoginPrompt();
    await page.waitForTimeout(settleMs); // visible is not yet clickable: the page is still starting
    if (!(await gpsButton.isVisible())) {
      const opener = (await savedAddress.isVisible()) ? savedAddress : page.locator(selectors.openLocationPicker).first();
      await opener.click({ timeout: 5_000 }).catch(() => {});
      await gpsButton.waitFor();
      await page.waitForTimeout(settleMs / 3);
    }

    const [response] = await Promise.all([
      page.waitForResponse((r) => pathOf(r) === paths.selectLocation),
      gpsButton.click(),
    ]);

    // Check that the site really used our coordinates: otherwise it shows some default store.
    const sent = response.request().postDataJSON()?.data;
    if (!isNear(sent?.lat, location.lat) || !isNear(sent?.lng, location.lng)) {
      throw new ScraperError("LOCATION_NOT_APPLIED", "Instamart did not use the requested location");
    }
    const details = readReply(await readResponse(response)).configs?.IM_PAGE_CONFIGS?.configInfo?.[0]?.card;
    if (details?.serviceabilityStatus && details.serviceabilityStatus !== "SERVICEABLE") {
      throw new ScraperError("NOT_SERVED", "Instamart does not deliver to this location");
    }
    const storeId = details?.podDetails?.podId ?? details?.podDetailsList?.[0]?.podId;
    if (!storeId) throw new ScraperError("LOCATION_NOT_APPLIED", "Instamart did not assign a store to this location");
    await savedAddress.waitFor();
    await page.waitForTimeout(settleMs);
    return { storeId: String(storeId), address: sent.address ?? null };
  }

  /** Use the search box like a visitor, and read the reply the page receives. */
  async #typeSearch(query) {
    return this.#explainFailures(async () => {
      const input = this.page.locator(selectors.searchInput).first();
      if (!(await input.isVisible())) await this.page.locator(selectors.openSearch).first().click();
      await input.fill("");
      await input.pressSequentially(query, { delay: 50 });
      const [response] = await Promise.all([
        this.page.waitForResponse((r) => pathOf(r) === paths.search && r.request().postDataJSON()?.query === query),
        input.press("Enter"),
      ]);
      if (new URL(response.url()).searchParams.get("storeId") !== this.store.storeId) {
        throw new ScraperError("WRONG_STORE", "The search used a different store than the one for this location");
      }
      const reply = await readResponse(response);
      try {
        readReply(reply);
      } catch (error) {
        // A login prompt often appears together with a refused search.
        await this.page.getByText(loginPrompt).first().waitFor({ timeout: 3_000 }).catch(() => {});
        throw error;
      }
      this.#searchRequest = { url: response.url(), body: response.request().postDataJSON() };
      return reply;
    });
  }

  /** Further result pages: repeat the site's own request from inside the page. */
  async #fetchPage(query, { offset, resultsOffset }) {
    const url = new URL(this.#searchRequest.url);
    url.searchParams.set("offset", String(offset));
    const body = { ...this.#searchRequest.body, query, search_results_offset: resultsOffset };
    try {
      return await this.page.evaluate(
        async ({ url, body, timeout }) => {
          const response = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeout),
          });
          return { status: response.status, text: await response.text() };
        },
        { url: url.href, body, timeout: this.config.stepTimeoutMs }
      );
    } catch (cause) {
      throw new ScraperError("REQUEST_FAILED", "The search request failed", { cause });
    }
  }

  async #assertNoLoginPrompt() {
    const text = await this.page.evaluate(() => document.body?.innerText ?? "").catch(() => "");
    if (loginPrompt.test(text)) throw loginRequired();
  }

  /** A refused page never shows what we wait for, so replace vague timeouts with the real reason. */
  async #explainFailures(action) {
    try {
      return await action();
    } catch (error) {
      await this.#assertNoLoginPrompt();
      if (error instanceof ScraperError) throw error;
      assertAllowed(this.#pageStatus);
      throw new ScraperError("PAGE_ERROR", `The page did not behave as expected: ${error.message.split("\n")[0]}`, { cause: error });
    }
  }
}
