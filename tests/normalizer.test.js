import { describe, expect, it } from "vitest";
import {
  extractCategories,
  normalizeProduct,
  normalizeProducts,
  normalizeSearch,
  packCount,
} from "../src/normalizers/instamart.normalizer.js";
import { collectionPage, homePage, productItem } from "./fixtures.js";

const SCHEMA = ["platform", "productId", "name", "brand", "quantity", "price", "mrp", "inStock", "imageUrl", "spinId", "skuId", "fetchedAt"];

describe("normalizer", () => {
  it("keeps the existing product schema for widget items", () => {
    const p = normalizeProduct(productItem(1), "2026-12-21T00:00:00.000Z");
    expect(Object.keys(p)).toEqual(SCHEMA);
    expect(p).toMatchObject({
      platform: "instamart",
      productId: "P1",
      name: "Product 1",
      brand: "NOICE",
      quantity: "200 g",
      price: 109.5,
      mrp: 130,
      inStock: true,
      fetchedAt: "2026-12-21T00:00:00.000Z",
    });
    expect(p.imageUrl).toMatch(/NI_CATALOG\/IMAGES\/1\.png$/);
  });

  it("still accepts the flat { products: [...] } shape", () => {
    const [p] = normalizeProducts({ products: [{ id: "x", name: "Milk", price: 30 }] });
    expect(Object.keys(p)).toEqual(SCHEMA);
    expect(p).toMatchObject({ productId: "x", name: "Milk", price: 30, mrp: null, brand: null });
  });

  it("extracts products from a full widget response", () => {
    expect(normalizeProducts(collectionPage({ ids: [1, 2] })).map((p) => p.productId)).toEqual(["P1", "P2"]);
  });

  it("extracts categories and collections, including cardList nesting", () => {
    const cats = extractCategories(homePage({ categories: ["Fresh Fruits"], collections: [["13558", "STORES_MxN_3"]] }).data);
    expect(cats).toEqual([
      expect.objectContaining({ id: "category:Fresh Fruits", type: "category", name: "Fresh Fruits", section: "GROCERY & KITCHEN" }),
      expect.objectContaining({ id: "collection:13558", type: "collection", layoutId: "13558", customerPage: "STORES_MxN_3", name: "STORES_MxN_3" }),
    ]);
  });

  it("reads taxonomyType from the deeplink and skips age-consent tiles", () => {
    const page = homePage({ categories: ["Chocolates", "Paan Corner"] });
    const [chocolates, paan] = page.data.cards[0].card.card.gridElements.infoWithStyle.info;
    chocolates.action.link += "&taxonomyType=Speciality+taxonomy+3";
    paan.action.link = `swiggy://ageConsent?url=${encodeURIComponent(paan.action.link)}`;
    expect(extractCategories(page.data)).toEqual([
      expect.objectContaining({ id: "category:Chocolates", taxonomyType: "Speciality taxonomy 3" }),
    ]);
  });

  it("never turns a missing price into 0", () => {
    const item = productItem(1);
    item.variations[0].price = { mrp: { units: "", nanos: 0 }, offerPrice: {} };
    expect(normalizeProduct(item)).toMatchObject({ price: null, mrp: null });
    expect(normalizeProducts({ products: [{ id: "x", name: "Milk", price: 0 }] })[0].price).toBeNull();
    expect(normalizeSearch(collectionPage({ ids: [1] })).products[0].price).toBe(109.5);
  });

  it("uses the MRP when there is no offer price", () => {
    const item = productItem(1);
    delete item.variations[0].price.offerPrice;
    expect(normalizeProduct(item).price).toBe(130);
  });

  it("shows the single pack with its own price, stock and cart ids", () => {
    const item = productItem(1);
    const single = item.variations[0];
    const twin = { ...single, skuId: "TWIN", spinId: "TWIN", quantityDescription: "200 g x 2", listingVariant: true, price: { offerPrice: { units: "210" } } };
    single.inventory = { inStock: false };
    item.variations = [twin, single];
    expect(normalizeProduct(item)).toMatchObject({ quantity: "200 g", price: 109.5, skuId: "SKU1", spinId: "SPIN1", inStock: false });
    item.variations = [twin];
    expect(normalizeProduct(item)).toMatchObject({ quantity: "200 g x 2", price: 210, skuId: "TWIN" });
  });

  it.each([
    ["5 kg", 1], ["2 x 5 kg", 2], ["5 kg x 2", 2], ["47 g x 3", 3], ["200 g (2 x 100 g)", 2],
    ["Pack of 4 (100 g each)", 4], ["100 g x 2 units", 2], ["1 pack (6 pieces)", 1], [null, 1],
  ])("reads the pack count of %s", (text, count) => expect(packCount(text)).toBe(count));

  it("drops rows without a price and counts them", () => {
    const page = collectionPage({ ids: [1, 2] });
    page.data.cards[1].card.card.gridElements.infoWithStyle.items[1].variations[0].price = null;
    const r = normalizeSearch(page);
    expect(r.products.map((p) => p.productId)).toEqual(["P1"]);
    expect(r.dropped).toBe(1);
  });
});
