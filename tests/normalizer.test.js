import { describe, expect, it } from "vitest";
import {
  extractCategories,
  normalizeProduct,
  normalizeProducts,
} from "../src/normalizers/instamart.normalizer.js";
import { collectionPage, homePage, productItem } from "./fixtures.js";

const SCHEMA = ["platform", "productId", "name", "brand", "quantity", "price", "mrp", "inStock", "imageUrl", "fetchedAt"];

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
});
