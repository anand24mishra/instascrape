import { selectors } from "./site.js";

/** Read the product cards as a person would see them: name, pack size, price, MRP and the add button. */
export async function readScreen(page) {
  await page.locator(selectors.productCard).first().waitFor();
  return page.evaluate((selectors) => {
    const isNumber = (text) => /^₹?[\d,]+(\.\d+)?$/.test(text);
    const toNumber = (text) => Number(text.replace(/[₹,]/g, ""));

    return [...document.querySelectorAll(selectors.productCard)].map((link) => {
      const name = link.querySelector("img[alt]")?.alt ?? null;
      // Pack size and prices sit beside the link, one per line. A single price means there is no discount.
      const lines = [...link.parentElement.children]
        .filter((element) => element !== link)
        .flatMap((element) => element.innerText.split("\n"))
        .map((line) => line.trim())
        .filter(Boolean);
      const prices = lines.filter(isNumber).map(toNumber);
      return {
        linkId: link.getAttribute("href").split("?")[0].split("-").at(-1),
        name,
        packSize: lines.find((line) => !isNumber(line) && !/% OFF|₹/i.test(line)) ?? null,
        price: prices[0] ?? null,
        mrp: prices[1] ?? prices[0] ?? null,
        availability: link.querySelector(selectors.addButton) ? "In stock" : "Out of stock",
      };
    });
  }, selectors);
}
