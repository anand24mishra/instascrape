// Turns Instamart responses into the service's product schema:
//   { platform, productId, name, brand, quantity, price, mrp, inStock, imageUrl, fetchedAt }
//
// Two raw shapes are accepted:
//   - flat products:  { products: [{ id, name, brand, quantity, price, mrp, inStock, imageUrl }] }
//   - widget feeds:   { cards: [...] } whose grid items have displayName + variations[]

const IMAGE_BASE_URL = "https://instamart-media-assets.swiggy.com/swiggy/image/upload/";

const money = (amount) => {
  if (amount == null) return null;
  if (typeof amount === "number") return amount;
  const units = Number(amount.units ?? 0);
  const nanos = Number(amount.nanos ?? 0);
  if (!Number.isFinite(units)) return null;
  return units + nanos / 1e9;
};

export function normalizeProduct(raw, fetchedAt = new Date().toISOString()) {
  if (Array.isArray(raw?.variations)) {
    const v = raw.variations[0] ?? {};
    const imageId = v.imageIds?.[0];
    return {
      platform: "instamart",
      productId: raw.productId ?? v.spinId ?? v.skuId ?? null,
      name: raw.displayName ?? v.displayName ?? null,
      brand: raw.brand ?? v.brandName ?? null,
      quantity: v.quantityDescription ?? null,
      price: money(v.price?.offerPrice),
      mrp: money(v.price?.mrp),
      inStock: raw.inStock ?? v.inventory?.inStock ?? null,
      imageUrl: imageId ? `${IMAGE_BASE_URL}${imageId}` : null,
      fetchedAt,
    };
  }

  return {
    platform: "instamart",
    productId: raw.id,
    name: raw.name,
    brand: raw.brand ?? null,
    quantity: raw.quantity ?? null,
    price: raw.price ?? null,
    mrp: raw.mrp ?? null,
    inStock: raw.inStock ?? null,
    imageUrl: raw.imageUrl ?? null,
    fetchedAt,
  };
}

export function normalizeProducts(data) {
  const fetchedAt = new Date().toISOString();
  const raw = Array.isArray(data?.products) ? data.products : extractProductItems(data?.data ?? data);
  return raw.map((product) => normalizeProduct(product, fetchedAt));
}

/** Widgets live at cards[].card.card or cards[].cardList.cards[].card. */
export function widgetsOf(data) {
  const widgets = [];
  for (const c of data?.cards ?? []) {
    if (c?.card?.card) widgets.push(c.card.card);
    for (const inner of c?.cardList?.cards ?? []) {
      if (inner?.card) widgets.push(inner.card);
    }
  }
  return widgets;
}

export function extractProductItems(data) {
  return widgetsOf(data)
    .flatMap((w) => w.gridElements?.infoWithStyle?.items ?? [])
    .filter((item) => item?.displayName && Array.isArray(item.variations));
}

const deeplinkParams = (link) => Object.fromEntries(new URLSearchParams(link.split("?")[1] ?? ""));

/**
 * Category tiles from the home feed. Two kinds:
 *   - "category":   links to category-listing (no product endpoint wired yet)
 *   - "collection": links to campaign-collection/mxn, fetchable by layoutId
 */
export function extractCategories(data) {
  const out = [];
  for (const widget of widgetsOf(data)) {
    const section = widget.header?.title?.trim() || null;
    for (const info of widget.gridElements?.infoWithStyle?.info ?? []) {
      const link = info?.action?.link ?? "";
      const isCategory = link.includes("category-listing");
      const isCollection = link.includes("campaign-collection/mxn");
      if (!isCategory && !isCollection) continue;
      // Tiles behind the app's age-consent screen (e.g. Paan Corner) are left out.
      if (link.includes("ageConsent")) continue;

      const p = deeplinkParams(link);
      if (isCollection && !p.layoutId) continue;
      if (isCategory && !p.categoryName) continue;
      out.push({
        id: isCollection ? `collection:${p.layoutId}` : `category:${p.categoryName}`,
        type: isCollection ? "collection" : "category",
        section,
        name: info.description || p.categoryName || p.customerPage || null,
        categoryName: p.categoryName ?? null,
        taxonomyType: p.taxonomyType ?? null,
        layoutId: p.layoutId ?? null,
        customerPage: p.customerPage ?? null,
      });
    }
  }
  return out;
}

/**
 * category-listing/v2 response: a NavigationCard whose navigationTabs are the
 * sub-categories. Only the requested tab carries products (tab.cards[]).
 */
export function extractCategoryListing(data) {
  const tabs = [];
  for (const card of data?.cards ?? []) {
    for (const tab of card?.card?.card?.navigationTabs ?? []) {
      // filterName can contain a raw "&" ("Pooja & Festive"), so take the name
      // from tab.name and only the id from the deeplink.
      const filterId = /[?&]filterId=([^&]+)/.exec(tab.deepLink ?? "")?.[1] ?? null;
      const items = (tab.cards ?? [])
        .flatMap((w) => w?.gridElements?.infoWithStyle?.items ?? [])
        .filter((item) => item?.displayName && Array.isArray(item.variations));
      tabs.push({ name: tab.name ?? null, filterId, items });
    }
  }
  return tabs;
}
