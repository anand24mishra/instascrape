/** Instamart sends money as { units: "49", nanos: 500000000 }, which means 49.50 rupees. */
function toRupees(money) {
  if (money == null) return null;
  const value = Number(money.units ?? 0) + Number(money.nanos ?? 0) / 1e9;
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

const availability = (inStock) => (inStock === true ? "In stock" : inStock === false ? "Out of stock" : "Unknown");

/** One row per pack size, in the order Instamart shows them. */
export function parseProducts(data) {
  const products = new Map();
  for (const card of data?.cards ?? []) {
    for (const item of card?.card?.card?.gridElements?.infoWithStyle?.items ?? []) {
      for (const pack of item?.variations ?? []) {
        const name = pack.displayName ?? item.displayName;
        const id = pack.skuId ?? pack.spinId ?? `${item.productId}|${name}|${pack.quantityDescription}`;
        if (!name || products.has(id)) continue;
        products.set(id, {
          id,
          linkId: pack.spinId ?? null, // the ID in the product's web address
          productId: item.productId ?? null,
          name,
          brand: pack.brandName ?? item.brand ?? null,
          packSize: pack.quantityDescription ?? null,
          price: toRupees(pack.price?.offerPrice),
          mrp: toRupees(pack.price?.mrp),
          // The pack's own flag. The product-level flag is true if any pack size is in stock.
          availability: availability(pack.inventory?.inStock),
        });
      }
    }
  }
  return [...products.values()];
}

/** Where the next page of results starts, or null on the last page. */
export function nextPage(data, currentOffset) {
  const offset = Number(data?.pageOffset?.nextOffset || NaN);
  return offset > currentOffset ? { offset, resultsOffset: String(data.searchResultsOffset ?? "") } : null;
}
