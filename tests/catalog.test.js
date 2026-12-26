import { describe, expect, it } from "vitest";
import { InstamartAdapter } from "../src/adapters/instamart.adapter.js";
import { CircuitBreaker } from "../src/lib/circuit-breaker.js";
import { MemoryCheckpointStore } from "../src/lib/checkpoint-store.js";
import { silentLogger } from "../src/lib/logger.js";
import { extractCategoryListing } from "../src/normalizers/instamart.normalizer.js";
import { categoryListingPage, collectionPage, homePage } from "./fixtures.js";
import { empty, fakeClock, json, routedFetch } from "./helpers.js";

const FRUIT_TABS = [
  ["Fresh Fruits", "F0"],
  ["Seasonal Fruits", "F1"],
  ["Pooja & Festive", "F2"],
];
const DAIRY_TABS = [
  ["Milk", "D0"],
  ["Cheese", "D1"],
];
const PRODUCTS = { F0: [1, 2], F1: [2, 3], F2: [4], D0: [10], D1: [11] };

function fakeInstamart({ throttle = () => null } = {}) {
  return routedFetch((url) => {
    const t = throttle(url);
    if (t) return t;
    const q = url.searchParams;
    if (url.pathname.endsWith("/home/v2")) {
      return json(homePage({ categories: ["Fresh Fruits", "Dairy"], collections: [["100", "STORES_A"]] }));
    }
    if (url.pathname.endsWith("/campaign/mxn/v2")) {
      return json(collectionPage({ nextOffset: "", ids: [50] }));
    }
    if (url.pathname.endsWith("/category-listing/v2")) {
      const tabs = q.get("categoryName") === "Fresh Fruits" ? FRUIT_TABS : DAIRY_TABS;
      const filterId = q.get("filterId") ?? tabs[0][1];
      const selected = tabs.find(([, id]) => id === filterId)[0];
      return json(categoryListingPage({ tabs, selected, ids: PRODUCTS[filterId] }));
    }
    return empty(404);
  });
}

function makeAdapter(fetchImpl, { checkpointStore = new MemoryCheckpointStore(), clock = fakeClock() } = {}) {
  return new InstamartAdapter({
    env: {},
    config: { baseUrl: "https://instamart.test/api", storeId: "S1", categoryMatcher: "m-cat", minIntervalMs: 0 },
    fetchImpl,
    breaker: new CircuitBreaker({ now: clock.now, baseCooldownMs: 60_000 }),
    checkpointStore,
    logger: silentLogger,
    now: clock.now,
    sleep: clock.sleep,
  });
}

const categoryCalls = (fetch) =>
  fetch.calls
    .filter((c) => c.url.pathname.endsWith("/category-listing/v2"))
    .map((c) => `${c.url.searchParams.get("categoryName")}:${c.url.searchParams.get("filterId") ?? "-"}`);

describe("category listings", () => {
  it("extracts tabs, keeping names with '&' intact", () => {
    const tabs = extractCategoryListing(categoryListingPage({ tabs: FRUIT_TABS, selected: "Fresh Fruits", ids: [1] }).data);
    expect(tabs.map((t) => [t.name, t.filterId, t.items.length])).toEqual([
      ["Fresh Fruits", "F0", 1],
      ["Seasonal Fruits", "F1", 0],
      ["Pooja & Festive", "F2", 0],
    ]);
  });

  it("syncCatalog fetches collections, then each category and every remaining sub-category once", async () => {
    const fetch = fakeInstamart();
    const result = await makeAdapter(fetch).syncCatalog();

    expect(result.status).toBe("complete");
    // Discovery pass first (one request per category), then the remaining tabs.
    expect(categoryCalls(fetch)).toEqual(["Fresh Fruits:-", "Dairy:-", "Fresh Fruits:F1", "Fresh Fruits:F2", "Dairy:D1"]);
    const seasonal = fetch.calls.find((c) => c.url.searchParams.get("filterId") === "F1");
    expect(seasonal.url.searchParams.get("filterName")).toBe("Seasonal Fruits");
    expect(seasonal.url.searchParams.get("taxonomyType")).toBe("Speciality taxonomy 1");
    expect(seasonal.init.headers.matcher).toBe("m-cat");

    expect(result.categoryListings.map((c) => [c.name, c.status, `${c.tabsDone}/${c.tabsTotal}`, c.productCount])).toEqual([
      ["Fresh Fruits", "complete", "3/3", 4],
      ["Dairy", "complete", "2/2", 2],
    ]);
    // Product 2 appears in two sub-categories but is returned once.
    expect(result.products.map((p) => p.productId)).toEqual(["P50", "P1", "P2", "P3", "P4", "P10", "P11"]);
  });

  it("lists discovered sub-categories from the checkpoint without network", async () => {
    const store = new MemoryCheckpointStore();
    await makeAdapter(fakeInstamart(), { checkpointStore: store }).syncCatalog();
    const offline = routedFetch(() => {
      throw new Error("no network expected");
    });
    const list = await makeAdapter(offline, { checkpointStore: store }).listKnownSubCategories();
    expect(list.map((c) => [c.category, c.subCategories.map((s) => s.name)])).toEqual([
      ["Fresh Fruits", ["Fresh Fruits", "Seasonal Fruits", "Pooja & Festive"]],
      ["Dairy", ["Milk", "Cheese"]],
    ]);
    expect(offline.calls).toHaveLength(0);
  });

  it("syncCollections still skips categories", async () => {
    const fetch = fakeInstamart();
    const result = await makeAdapter(fetch).syncCollections();
    expect(categoryCalls(fetch)).toEqual([]);
    expect(result.categoryListings).toEqual([]);
    expect(result.status).toBe("complete");
  });

  it("stops on throttling mid-category and resumes at the missing sub-category only", async () => {
    const clock = fakeClock();
    const store = new MemoryCheckpointStore();
    let throttled = true;
    const fetch = fakeInstamart({
      throttle: (url) => (throttled && url.searchParams.get("filterId") === "F2" ? json({ statusCode: 429 }) : null),
    });

    const first = await makeAdapter(fetch, { checkpointStore: store, clock }).syncCatalog();
    expect(first.status).toBe("incomplete");
    expect(first.reason).toBe("rate_limited");
    expect(first.categoryListings.map((c) => [c.name, c.status, c.tabsDone])).toEqual([
      ["Fresh Fruits", "incomplete", 2],
      ["Dairy", "incomplete", 1],
    ]);
    expect(first.products.map((p) => p.productId)).toEqual(["P50", "P1", "P2", "P3", "P10"]);
    // Both categories' sub-category lists are known even though the run stopped.
    expect(first.categoryListings.map((c) => c.subCategories.length)).toEqual([3, 2]);

    throttled = false;
    clock.advance(5 * 60_000);
    fetch.calls.length = 0;
    const second = await makeAdapter(fetch, { checkpointStore: store, clock }).syncCatalog();

    expect(second.status).toBe("complete");
    expect(categoryCalls(fetch)).toEqual(["Fresh Fruits:F2", "Dairy:D1"]);
    expect(second.products).toHaveLength(7);
  });

  it("refreshes a category list saved without taxonomyType, keeping saved products", async () => {
    const store = new MemoryCheckpointStore();
    let homeHasTaxonomy = false;
    const both = fakeInstamart({
      throttle: (url) => {
        const q = url.searchParams;
        if (url.pathname.endsWith("/home/v2") && homeHasTaxonomy) {
          const page = homePage({ categories: ["Fresh Fruits", "Dairy"], collections: [["100", "STORES_A"]] });
          page.data.cards[0].card.card.gridElements.infoWithStyle.info[1].action.link += "&taxonomyType=Supermarket";
          return json(page);
        }
        if (url.pathname.endsWith("/category-listing/v2") && q.get("categoryName") === "Dairy" && q.get("taxonomyType") !== "Supermarket") {
          return json({ stack: null, statusCode: 1, statusMessage: "categoryName: Dairy is not present in taxonomy" });
        }
        return null;
      },
    });

    const first = await makeAdapter(both, { checkpointStore: store }).syncCatalog();
    expect(first.status).toBe("incomplete");
    expect(first.categoryListings.find((c) => c.name === "Dairy").lastError.reason).toBe("request_rejected");
    const kept = first.products.map((p) => p.productId);

    // Simulate a checkpoint written by the older version (no taxonomyType key).
    const saved = await store.load();
    for (const c of saved.categories.items) delete c.taxonomyType;
    await store.save(saved);

    homeHasTaxonomy = true;
    both.calls.length = 0;
    const second = await makeAdapter(both, { checkpointStore: store }).syncCatalog();

    expect(second.status).toBe("complete");
    expect(both.calls.filter((c) => c.url.pathname.endsWith("/home/v2"))).toHaveLength(1);
    // Fresh Fruits is not fetched again; only Dairy, now with its own taxonomy.
    expect(categoryCalls(both)).toEqual(["Dairy:-", "Dairy:D1"]);
    expect(both.calls.find((c) => c.url.searchParams.get("categoryName") === "Dairy").url.searchParams.get("taxonomyType")).toBe("Supermarket");
    expect(second.products.map((p) => p.productId)).toEqual([...kept, "P10", "P11"]);
  });
});
