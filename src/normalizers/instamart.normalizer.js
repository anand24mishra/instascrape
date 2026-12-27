// Turns Instamart responses into the service's product schema:
//   { platform, productId, name, brand, quantity, price, mrp, inStock, imageUrl, spinId, skuId, fetchedAt }
// price and mrp are null when missing, never 0. spinId and skuId identify the
// chosen pack in Instamart's cart.
//
// Two raw shapes are accepted:
//   - flat products:  { products: [{ id, name, brand, quantity, price, mrp, inStock, imageUrl }] }
//   - widget feeds:   { cards: [...] } whose grid items have displayName + variations[]

const IMAGE_BASE_URL = "https://instamart-media-assets.swiggy.com/swiggy/image/upload/";

/** Rupees from a number, numeric text or { units, nanos }. Missing, zero or unreadable is null. */
const money = (amount) => {
  if (amount == null || amount === "") return null;
  let value;
  if (typeof amount === "object") {
    if (amount.units == null || amount.units === "") return null;
    value = Number(amount.units) + Number(amount.nanos ?? 0) / 1e9;
  } else {
    value = Number(amount);
  }
  return Number.isFinite(value) && value > 0 ? value : null;
};

/** How many packs a size or name states: "2 x 5 kg", "5 kg x 2" and "Pack of 2" are 2, "5 kg" is 1. */
export function packCount(...texts) {
  for (const text of texts) {
    const t = String(text ?? "");
    const m =
      /\bpack\s+of\s+(\d{1,2})\b/i.exec(t) ??
      /(?:^|[\s(])(\d{1,2})\s*[x×]\s*\d/i.exec(t) ??
      /[x×]\s*(\d{1,2})(?:\s*(?:units?|packs?|pcs?|pieces?))?\s*\)?\s*$/i.exec(t);
    if (m) return Math.max(1, Number(m[1]));
  }
  return 1;
}

/** The pack to show: the fewest packs, then the one Instamart lists, then the first. */
function choosePack(raw) {
  let best = null;
  for (const v of raw.variations) {
    if (!v || typeof v !== "object") continue;
    const packs = packCount(v.quantityDescription, v.displayName ?? raw.displayName);
    const listed = v.listingVariant === true;
    if (!best || packs < best.packs || (packs === best.packs && listed && !best.listed)) best = { v, packs, listed };
  }
  return best?.v ?? {};
}

export function normalizeProduct(raw, fetchedAt = new Date().toISOString()) {
  if (Array.isArray(raw?.variations)) {
    const v = choosePack(raw);
    const imageId = v.imageIds?.[0];
    const mrp = money(v.price?.mrp);
    return {
      platform: "instamart",
      productId: raw.productId ?? v.spinId ?? v.skuId ?? null,
      name: v.displayName ?? raw.displayName ?? null,
      brand: raw.brand ?? v.brandName ?? null,
      quantity: v.quantityDescription ?? null,
      price: money(v.price?.offerPrice) ?? mrp,
      mrp,
      inStock: v.inventory?.inStock ?? raw.inStock ?? null,
      imageUrl: imageId ? `${IMAGE_BASE_URL}${imageId}` : null,
      spinId: v.spinId ?? null,
      skuId: v.skuId ?? null,
      fetchedAt,
    };
  }

  return {
    platform: "instamart",
    productId: raw.id,
    name: raw.name,
    brand: raw.brand ?? null,
    quantity: raw.quantity ?? null,
    price: money(raw.price),
    mrp: money(raw.mrp),
    inStock: raw.inStock ?? null,
    imageUrl: raw.imageUrl ?? null,
    spinId: raw.spinId ?? null,
    skuId: raw.skuId ?? null,
    fetchedAt,
  };
}

/**
 * A search page's products, wherever the layout puts them. Rows without an id,
 * name or price cannot be shown or compared: they are dropped and counted.
 */
export function normalizeSearch(body, fetchedAt = new Date().toISOString()) {
  const products = [];
  let dropped = 0;
  const walk = (node, depth) => {
    if (node == null || typeof node !== "object" || depth > 40) return;
    if (!Array.isArray(node) && node.productId != null && Array.isArray(node.variations)) {
      const product = normalizeProduct(node, fetchedAt);
      if (product.name && product.price != null) products.push(product);
      else dropped += 1;
      return;
    }
    for (const child of Object.values(node)) walk(child, depth + 1);
  };
  walk(body?.data, 0);
  return { products, dropped };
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
