// All provider-specific values come from the environment. Nothing that
// identifies a device or session is hardcoded in the source.

const num = (value, fallback) => {
  const n = Number(value);
  return value != null && value !== "" && Number.isFinite(n) ? n : fallback;
};

export function loadInstamartConfig(env = process.env) {
  return {
    baseUrl: env.INSTAMART_BASE_URL || "https://instamart.in/api/instamart",
    searchPath: env.INSTAMART_SEARCH_PATH || null,

    storeId: env.INSTAMART_STORE_ID || null,
    primaryStoreId: env.INSTAMART_PRIMARY_STORE_ID || null,
    secondaryStoreId: env.INSTAMART_SECONDARY_STORE_ID || null,
    homeLayoutId: env.INSTAMART_HOME_LAYOUT_ID || "4990",
    clientId: env.INSTAMART_CLIENT_ID || "INSTAMART-APP",

    // Optional client headers copied from your own browser session.
    deviceId: env.INSTAMART_DEVICE_ID || null,
    buildVersion: env.INSTAMART_BUILD_VERSION || null,
    homeMatcher: env.INSTAMART_HOME_MATCHER || null,
    collectionMatcher: env.INSTAMART_COLLECTION_MATCHER || null,
    categoryMatcher: env.INSTAMART_CATEGORY_MATCHER || null,
    requestSource: env.INSTAMART_REQUEST_SOURCE || null,
    defaultTaxonomyType: env.INSTAMART_TAXONOMY_TYPE || "Speciality taxonomy 1",
    userAgent: env.INSTAMART_USER_AGENT || "scraper-service/1.0",

    minIntervalMs: num(env.INSTAMART_MIN_INTERVAL_MS, 2500),
    maxRetries: num(env.INSTAMART_MAX_RETRIES, 2),
    maxRetryAfterWaitMs: num(env.INSTAMART_MAX_RETRY_AFTER_WAIT_MS, 30_000),
    timeoutMs: num(env.INSTAMART_TIMEOUT_MS, 15_000),
    cacheTtlMs: num(env.INSTAMART_CACHE_TTL_MS, 5 * 60_000),
    maxPages: num(env.INSTAMART_MAX_PAGES, 20),
    // Collections paginate via nextOffset; the provider never goes past this offset.
    maxCollectionOffset: num(env.INSTAMART_MAX_COLLECTION_OFFSET, 7),

    // Live search (one shopper waiting), separate from the crawler's slow pacing.
    live: {
      pages: num(env.INSTAMART_LIVE_PAGES, 2),
      deadlineMs: num(env.INSTAMART_LIVE_DEADLINE_MS, 2_800),
      secondTryMs: num(env.INSTAMART_LIVE_SECOND_TRY_MS, 1_200),
      maxConcurrent: num(env.INSTAMART_LIVE_MAX_CONCURRENT, 20),
      cacheTtlMs: num(env.INSTAMART_LIVE_CACHE_TTL_MS, 10 * 60_000),
    },

    // "off" keeps checkpoints in memory only.
    checkpointPath: env.INSTAMART_CHECKPOINT_PATH || ".cache/instamart-checkpoint.json",
    checkpointMaxAgeMs: num(env.INSTAMART_CHECKPOINT_MAX_AGE_MS, 48 * 60 * 60_000),
  };
}
