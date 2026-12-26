import { BaseAdapter } from "./base.adapter.js";
import { RequestManager } from "../clients/request-manager.js";
import { loadInstamartConfig } from "../config/instamart.config.js";
import { CircuitBreaker } from "../lib/circuit-breaker.js";
import { FileCheckpointStore, MemoryCheckpointStore } from "../lib/checkpoint-store.js";
import { InstamartError, InvalidResponseError, isStopError, reasonFor } from "../lib/errors.js";
import { createLogger } from "../lib/logger.js";
import { Metrics } from "../lib/metrics.js";
import { TtlCache } from "../lib/ttl-cache.js";
import {
  extractCategories,
  extractCategoryListing,
  extractProductItems,
  normalizeProduct,
  normalizeProducts,
  widgetsOf,
} from "../normalizers/instamart.normalizer.js";

const CHECKPOINT_VERSION = 1;

// One breaker for the whole process: if any caller gets throttled, every
// adapter instance backs off together.
let sharedBreaker = null;
export function getSharedInstamartBreaker(options) {
  sharedBreaker ??= new CircuitBreaker(options);
  return sharedBreaker;
}

export class InstamartAdapter extends BaseAdapter {
  constructor(options = {}) {
    super();
    this.config = { ...loadInstamartConfig(options.env ?? process.env), ...options.config };
    this.now = options.now ?? Date.now;
    this.metrics = options.metrics ?? new Metrics();
    this.logger = options.logger ?? createLogger().child({ component: "instamart" });

    this.breaker =
      options.breaker ?? getSharedInstamartBreaker({ now: this.now, logger: this.logger, metrics: this.metrics });

    this.http =
      options.http ??
      new RequestManager({
        fetchImpl: options.fetchImpl,
        breaker: this.breaker,
        cache: new TtlCache({ ttlMs: this.config.cacheTtlMs, now: this.now }),
        logger: this.logger,
        metrics: this.metrics,
        minIntervalMs: this.config.minIntervalMs,
        maxRetries: this.config.maxRetries,
        maxRetryAfterWaitMs: this.config.maxRetryAfterWaitMs,
        timeoutMs: this.config.timeoutMs,
        sleep: options.sleep,
        now: this.now,
        random: options.random,
      });

    this.checkpoints =
      options.checkpointStore ??
      (this.config.checkpointPath === "off"
        ? new MemoryCheckpointStore()
        : new FileCheckpointStore(this.config.checkpointPath, { logger: this.logger }));
  }

  // ---------- Public interface (unchanged) ----------

  async search(query, context = {}) {
    if (!this.config.searchPath) {
      throw new Error("INSTAMART_SEARCH_PATH is not configured");
    }
    const { storeId } = context;
    const url = this.#url(this.config.searchPath, { query, storeId, offset: 0 });
    const body = await this.http.getJson(url, { headers: this.#headers() });
    return normalizeProducts(body);
  }

  // ---------- Categories ----------

  /**
   * Walk the home feed and collect category / collection tiles.
   * Never throws for provider failures: returns what it has plus the error.
   */
  async fetchCategories(context = {}) {
    const store = this.#store(context);
    const categories = [];
    const seen = new Set();
    let offset = "0";

    try {
      for (let page = 0; page < this.config.maxPages; page++) {
        const url = this.#url("/home/v2", {
          offset,
          layoutId: this.config.homeLayoutId,
          ...store,
          clientId: this.config.clientId,
        });
        const data = await this.#getData(url, this.config.homeMatcher);
        this.metrics.increment("pages_fetched_total");

        for (const category of extractCategories(data)) {
          if (seen.has(category.id)) continue;
          seen.add(category.id);
          categories.push(category);
        }

        const next = String(data.pageOffset?.nextOffset ?? "");
        if (next === "" || next === offset || widgetsOf(data).length === 0) {
          return { status: "complete", categories, error: null };
        }
        offset = next;
      }
      this.logger.warn("home feed page limit reached", { maxPages: this.config.maxPages });
      return { status: "complete", categories, error: null };
    } catch (error) {
      if (!(error instanceof InstamartError)) throw error;
      this.logger.warn("category fetch stopped early", { reason: reasonFor(error), collected: categories.length });
      return { status: "incomplete", categories, error };
    }
  }

  // ---------- Products ----------

  /**
   * Page through one campaign collection starting at `startOffset`.
   * `onPage` runs after every successful page so callers can checkpoint.
   * Never throws for provider failures: returns partial products plus the error.
   */
  async fetchCollectionProducts(collection, context = {}, { startOffset = 0, knownProductIds = new Set(), onPage } = {}) {
    const store = this.#store(context);
    const products = [];
    let offset = startOffset;
    let pagesFetched = 0;

    const maxOffset = this.config.maxCollectionOffset;
    if (offset > maxOffset) {
      return { status: "complete", products, nextOffset: null, pagesFetched, error: null };
    }

    try {
      while (pagesFetched < this.config.maxPages) {
        const url = this.#url("/campaign/mxn/v2", {
          layoutId: collection.layoutId,
          offset,
          customerPage: collection.customerPage,
          metaInfo: "",
          ...store,
        });
        const data = await this.#getData(url, this.config.collectionMatcher);
        pagesFetched += 1;
        this.metrics.increment("pages_fetched_total");

        const fetchedAt = new Date(this.now()).toISOString();
        const pageProducts = [];
        for (const item of extractProductItems(data)) {
          const product = normalizeProduct(item, fetchedAt);
          const key = product.productId ?? product.name;
          if (!key || knownProductIds.has(key)) continue;
          knownProductIds.add(key);
          pageProducts.push(product);
        }
        products.push(...pageProducts);
        this.metrics.increment("products_collected_total", pageProducts.length);

        const next = String(data.pageOffset?.nextOffset ?? "");
        // Follow the server's nextOffset; stop when it is empty, repeats, the page
        // added nothing new, or it would go past the last offset (7).
        const following = Number.isFinite(Number(next)) && next !== "" ? Number(next) : offset + 1;
        const done =
          pageProducts.length === 0 || next === "" || next === String(offset) || following > maxOffset;
        const nextOffset = done ? null : following;

        this.logger.info("collection page fetched", {
          layoutId: collection.layoutId,
          offset,
          products: pageProducts.length,
          nextOffset,
        });
        if (onPage) await onPage({ offset, products: pageProducts, nextOffset });

        if (done) return { status: "complete", products, nextOffset: null, pagesFetched, error: null };
        offset = nextOffset;
      }
      this.logger.warn("collection page limit reached", { layoutId: collection.layoutId, maxPages: this.config.maxPages });
      return { status: "complete", products, nextOffset: null, pagesFetched, error: null };
    } catch (error) {
      if (!(error instanceof InstamartError)) throw error;
      this.logger.warn("collection fetch stopped early", {
        layoutId: collection.layoutId,
        reason: reasonFor(error),
        offset,
        collected: products.length,
      });
      return { status: "incomplete", products, nextOffset: offset, pagesFetched, error };
    }
  }

  /**
   * Fetch every sub-category (tab) of one category. The first request returns
   * the tab list plus the first tab's products; each remaining tab needs one
   * request with its filterId. `doneFilterIds` lets a resumed run skip tabs
   * already fetched; `onTab` runs after each request so callers can checkpoint.
   * Never throws for provider failures: returns partial products plus the error.
   */
  async fetchCategoryProducts(
    category,
    context = {},
    { knownProductIds = new Set(), doneFilterIds = new Set(), knownTabs = null, onTab, discoverOnly = false } = {}
  ) {
    const store = this.#store(context);
    const base = {
      categoryName: category.categoryName ?? category.name,
      taxonomyType: category.taxonomyType ?? this.config.defaultTaxonomyType,
    };
    const products = [];
    let tabs = knownTabs;

    const absorb = (data, requestedFilterId) => {
      const fetchedAt = new Date(this.now()).toISOString();
      const listing = extractCategoryListing(data);
      tabs ??= listing.map(({ name, filterId }) => ({ name, filterId }));
      const pageProducts = [];
      for (const tab of listing) {
        if (!tab.items.length) continue;
        if (tab.filterId) doneFilterIds.add(tab.filterId);
        for (const item of tab.items) {
          const product = normalizeProduct(item, fetchedAt);
          const key = product.productId ?? product.name;
          if (!key || knownProductIds.has(key)) continue;
          knownProductIds.add(key);
          pageProducts.push(product);
        }
      }
      // A tab that came back empty is still done; asking again won't help.
      if (requestedFilterId) doneFilterIds.add(requestedFilterId);
      products.push(...pageProducts);
      this.metrics.increment("products_collected_total", pageProducts.length);
      return pageProducts;
    };

    try {
      if (!tabs) {
        const url = this.#url("/category-listing/v2", { ...base, offset: 0, ...store });
        const data = await this.#getData(url, this.config.categoryMatcher);
        this.metrics.increment("pages_fetched_total");
        const added = absorb(data, null);
        this.logger.info("category page fetched", { category: base.categoryName, tabs: tabs.length, products: added.length });
        if (onTab) await onTab({ tabs, filterId: null, products: added });
      }
      if (discoverOnly) {
        const allDone = tabs.every((t) => !t.filterId || doneFilterIds.has(t.filterId));
        return { status: allDone ? "complete" : "incomplete", products, tabs, error: null };
      }

      for (const tab of tabs) {
        if (!tab.filterId || doneFilterIds.has(tab.filterId)) continue;
        const url = this.#url("/category-listing/v2", {
          ...base,
          filterName: tab.name,
          filterId: tab.filterId,
          offset: 0,
          ...store,
        });
        const data = await this.#getData(url, this.config.categoryMatcher);
        this.metrics.increment("pages_fetched_total");
        const added = absorb(data, tab.filterId);
        this.logger.info("sub-category fetched", { category: base.categoryName, tab: tab.name, products: added.length });
        if (onTab) await onTab({ tabs, filterId: tab.filterId, products: added });
      }
      return { status: "complete", products, tabs, error: null };
    } catch (error) {
      if (!(error instanceof InstamartError)) throw error;
      this.logger.warn("category fetch stopped early", {
        category: base.categoryName,
        reason: reasonFor(error),
        collected: products.length,
      });
      return { status: "incomplete", products, tabs, error };
    }
  }

  // ---------- Full sync with checkpoints ----------

  /**
   * Fetch categories, then every collection's products, checkpointing after
   * each page. Stops at the first sign of throttling and returns everything
   * collected so far with status "incomplete". Run it again later (resume is
   * the default) to continue from the checkpoint.
   */
  async syncCollections(context = {}, { resume = true } = {}) {
    return this.#runSync(context, { resume, includeCategories: false });
  }

  /**
   * Same as syncCollections, then also every regular category and all of its
   * sub-categories. Shares the checkpoint, so it resumes where it stopped.
   */
  async syncCatalog(context = {}, { resume = true } = {}) {
    return this.#runSync(context, { resume, includeCategories: true });
  }

  async #runSync(context, { resume, includeCategories }) {
    const store = this.#store(context);
    const storeKey = [store.storeId, store.primaryStoreId, store.secondaryStoreId ?? ""].join(":");
    const startedAt = new Date(this.now()).toISOString();

    const previous = resume ? await this.checkpoints.load() : null;
    const resumed = this.#isUsableCheckpoint(previous, storeKey);
    const state = resumed ? previous : this.#newState(storeKey);
    state.categoryListings ??= {};
    if (resumed) {
      this.metrics.increment("checkpoint_resumed_total");
      this.logger.info("resuming from checkpoint", { startedAt: state.startedAt });
    }

    let stop = null;
    let firstError = null;
    const noteError = (error) => {
      const info = { reason: reasonFor(error), message: error.message, retryAfterMs: error.retryAfterMs ?? null };
      firstError ??= info;
      if (isStopError(error)) stop = info;
      return info;
    };

    // 1. Categories. Also refetched when saved by an older version that did not
    //    record each category's taxonomyType. Saved products are keyed by
    //    category/collection id and are kept either way.
    const staleCategories = (state.categories?.items ?? []).some((c) => c.type === "category" && !("taxonomyType" in c));
    if (state.categories?.status !== "complete" || staleCategories) {
      if (staleCategories) this.logger.info("refreshing saved category list (missing taxonomyType)");
      const result = await this.fetchCategories(context);
      // A complete fetch replaces the list (drops tiles no longer offered);
      // a partial one is merged into what was saved.
      const merged = new Map(result.status === "complete" ? [] : (state.categories?.items ?? []).map((c) => [c.id, c]));
      for (const c of result.categories) merged.set(c.id, c);
      state.categories = {
        status: result.status,
        fetchedAt: new Date(this.now()).toISOString(),
        items: [...merged.values()],
        lastError: result.error ? noteError(result.error) : null,
      };
      await this.#save(state);
    }

    const collections = state.categories.items.filter((c) => c.type === "collection");
    for (const c of collections) {
      state.collections[c.layoutId] ??= {
        layoutId: c.layoutId,
        status: "pending",
        nextOffset: 0,
        products: [],
        lastError: null,
        updatedAt: null,
      };
    }

    // 2. Products, one collection at a time
    for (const collection of collections) {
      if (stop) break;
      const entry = state.collections[collection.layoutId];
      if (entry.status === "complete") continue;

      const known = new Set(entry.products.map((p) => p.productId ?? p.name));
      const result = await this.fetchCollectionProducts(collection, context, {
        startOffset: entry.nextOffset ?? 0,
        knownProductIds: known,
        onPage: async ({ products, nextOffset }) => {
          entry.products.push(...products);
          entry.nextOffset = nextOffset;
          entry.status = "incomplete";
          entry.updatedAt = new Date(this.now()).toISOString();
          await this.#save(state);
        },
      });

      entry.status = result.status;
      entry.nextOffset = result.status === "complete" ? null : result.nextOffset;
      entry.lastError = result.error ? noteError(result.error) : null;
      entry.updatedAt = new Date(this.now()).toISOString();
      await this.#save(state);
    }

    // 3. Regular categories, one sub-category (tab) at a time
    const listings = includeCategories ? state.categories.items.filter((c) => c.type === "category") : [];
    for (const c of listings) {
      state.categoryListings[c.id] ??= {
        id: c.id,
        status: "pending",
        tabs: null,
        doneFilterIds: [],
        products: [],
        lastError: null,
        updatedAt: null,
      };
    }

    // 3a. Discover every category's sub-category list first (one request each),
    //     so the full list is known early. 3b. Then fetch the remaining tabs.
    for (const discoverOnly of [true, false]) {
      for (const category of listings) {
        if (stop) break;
        const entry = state.categoryListings[category.id];
        if (entry.status === "complete") continue;
        if (discoverOnly && entry.tabs) continue;

        const done = new Set(entry.doneFilterIds);
        const result = await this.fetchCategoryProducts(category, context, {
          knownProductIds: new Set(entry.products.map((p) => p.productId ?? p.name)),
          doneFilterIds: done,
          knownTabs: entry.tabs,
          discoverOnly,
          onTab: async ({ tabs, products }) => {
            entry.tabs = tabs;
            entry.doneFilterIds = [...done];
            entry.products.push(...products);
            entry.status = "incomplete";
            entry.updatedAt = new Date(this.now()).toISOString();
            await this.#save(state);
          },
        });

        entry.status = result.status;
        entry.tabs = result.tabs ?? entry.tabs;
        entry.doneFilterIds = [...done];
        entry.lastError = result.error ? noteError(result.error) : null;
        entry.updatedAt = new Date(this.now()).toISOString();
        await this.#save(state);
      }
    }

    return this.#buildResult(state, { collections, listings, startedAt, resumed, stop, firstError });
  }

  /** Sub-categories discovered so far, read from the checkpoint (no network). */
  async listKnownSubCategories() {
    const state = await this.checkpoints.load();
    const listings = state?.categoryListings ?? {};
    return (state?.categories?.items ?? [])
      .filter((c) => c.type === "category")
      .map((c) => {
        const entry = listings[c.id];
        return {
          section: c.section,
          category: c.name.trim(),
          discovered: Boolean(entry?.tabs),
          subCategories: (entry?.tabs ?? []).map((t) => ({
            name: t.name,
            filterId: t.filterId,
            fetched: entry.doneFilterIds.includes(t.filterId),
          })),
        };
      });
  }

  // ---------- Internals ----------

  #buildResult(state, { collections, listings, startedAt, resumed, stop, firstError }) {
    const summaries = collections.map((c) => {
      const entry = state.collections[c.layoutId];
      return {
        layoutId: c.layoutId,
        name: c.name,
        customerPage: c.customerPage,
        status: entry.status,
        productCount: entry.products.length,
        nextOffset: entry.nextOffset,
        lastError: entry.lastError,
      };
    });

    const listingSummaries = listings.map((c) => {
      const entry = state.categoryListings[c.id];
      return {
        id: c.id,
        name: c.name,
        section: c.section,
        status: entry.status,
        tabsDone: entry.doneFilterIds.length,
        subCategories: (entry.tabs ?? []).map((t) => ({
          name: t.name,
          filterId: t.filterId,
          fetched: entry.doneFilterIds.includes(t.filterId),
        })),
        tabsTotal: entry.tabs?.length ?? null,
        productCount: entry.products.length,
        lastError: entry.lastError,
      };
    });

    const products = [];
    const seen = new Set();
    const sources = [
      ...collections.map((c) => state.collections[c.layoutId].products),
      ...listings.map((c) => state.categoryListings[c.id].products),
    ];
    for (const list of sources) {
      for (const p of list) {
        const key = p.productId ?? p.name;
        if (seen.has(key)) continue;
        seen.add(key);
        products.push(p);
      }
    }

    const complete =
      state.categories.status === "complete" &&
      summaries.every((s) => s.status === "complete") &&
      listingSummaries.every((s) => s.status === "complete");
    const retryAfterMs = stop ? stop.retryAfterMs ?? (this.breaker.remainingMs() || null) : null;

    const result = {
      status: complete ? "complete" : "incomplete",
      reason: complete ? null : (stop ?? firstError)?.reason ?? "unknown",
      retryAfterMs,
      resumedFromCheckpoint: resumed,
      startedAt,
      finishedAt: new Date(this.now()).toISOString(),
      categoriesStatus: state.categories.status,
      categories: state.categories.items,
      collections: summaries,
      categoryListings: listingSummaries,
      products,
      metrics: this.metrics.snapshot(),
    };

    this.logger[complete ? "info" : "warn"]("sync finished", {
      status: result.status,
      reason: result.reason,
      retryAfterMs,
      categories: result.categories.length,
      collectionsComplete: summaries.filter((s) => s.status === "complete").length,
      collectionsTotal: summaries.length,
      categoryListingsComplete: listingSummaries.filter((s) => s.status === "complete").length,
      categoryListingsTotal: listingSummaries.length,
      products: products.length,
      metrics: result.metrics.counters,
    });
    return result;
  }

  #newState(storeKey) {
    return {
      version: CHECKPOINT_VERSION,
      storeKey,
      startedAt: new Date(this.now()).toISOString(),
      updatedAt: null,
      categories: null,
      collections: {},
    };
  }

  #isUsableCheckpoint(state, storeKey) {
    if (!state || state.version !== CHECKPOINT_VERSION || state.storeKey !== storeKey) return false;
    const age = this.now() - Date.parse(state.startedAt);
    return Number.isFinite(age) && age <= this.config.checkpointMaxAgeMs;
  }

  async #save(state) {
    state.updatedAt = new Date(this.now()).toISOString();
    await this.checkpoints.save(state);
    this.metrics.increment("checkpoint_saves_total");
  }

  async #getData(url, matcher) {
    const body = await this.http.getJson(url, { headers: this.#headers(matcher) });
    if (body?.data == null || typeof body.data !== "object") {
      throw new InvalidResponseError('Response JSON has no "data" object', { url });
    }
    return body.data;
  }

  #store(context) {
    const storeId = context.storeId ?? this.config.storeId;
    if (!storeId) {
      throw new Error("storeId is required: pass context.storeId or set INSTAMART_STORE_ID");
    }
    const store = {
      storeId,
      primaryStoreId: context.primaryStoreId ?? this.config.primaryStoreId ?? storeId,
    };
    const secondary = context.secondaryStoreId ?? this.config.secondaryStoreId;
    if (secondary) store.secondaryStoreId = secondary;
    return store;
  }

  #url(path, params) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) query.set(key, String(value));
    }
    const base = this.config.baseUrl.replace(/\/+$/, "");
    const suffix = path.startsWith("/") ? path : `/${path}`;
    return `${base}${suffix}?${query}`;
  }

  #headers(matcher) {
    const headers = {
      ...(this.config.requestSource ? { "x-request-source": this.config.requestSource } : {}),
      accept: "application/json",
      "accept-language": "en-US,en;q=0.9",
      "user-agent": this.config.userAgent,
    };
    if (this.config.deviceId) headers["x-device-id"] = this.config.deviceId;
    if (this.config.buildVersion) headers["x-build-version"] = this.config.buildVersion;
    if (matcher) headers.matcher = matcher;
    return headers;
  }
}
