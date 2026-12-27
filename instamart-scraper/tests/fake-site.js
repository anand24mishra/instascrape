// A small local stand-in for Instamart, so the tests never contact the real site.
// All products and prices are made up.
import http from "node:http";

const PAGE = `<!doctype html><meta charset="utf-8"><title>Sample store</title>
<style>body{font:18px system-ui;margin:40px;max-width:700px}button,input{font:inherit;padding:10px 16px;margin:8px 0}b{color:#b00}</style>
<h1>Sample store</h1><p><b>Test site. Not the real Instamart.</b></p>
<button data-testid="set-gps-button">Use current location</button>
<div data-testid="address-line" hidden></div>
<button data-testid="search-container">Search</button><form hidden><input data-testid="search-page-header-search-bar-input"></form>
<div id="results"></div>
<script>
const $ = (id) => document.querySelector("[data-testid=" + id + "]");
const post = (url, body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
let store = "";
const showAddress = (text) => { $("address-line").textContent = localStorage.address = text; $("address-line").hidden = false; $("set-gps-button").hidden = true; };
if (localStorage.address) showAddress(localStorage.address);
$("address-line").onclick = () => ($("set-gps-button").hidden = false);
$("set-gps-button").onclick = () => navigator.geolocation.getCurrentPosition(async ({ coords }) => {
  const data = { lat: coords.latitude, lng: coords.longitude, address: "Sample address" };
  const reply = await post("/api/instamart/home/select-location/v2", { data });
  store = reply.data.configs.IM_PAGE_CONFIGS.configInfo[0].card.podDetails.podId;
  showAddress(data.address);
});
$("search-container").onclick = () => { document.querySelector("form").hidden = false; };
document.querySelector("form").onsubmit = async (e) => {
  e.preventDefault();
  const reply = await post("/api/instamart/search/v2?offset=0&storeId=" + store, { query: document.querySelector("input").value, search_results_offset: "0" });
  const results = document.querySelector("#results");
  if (!reply.data) return (results.textContent = "Log in with phone number");
  const rupees = (m) => m.units * 1 + m.nanos / 1e9;
  results.innerHTML = reply.data.cards[0].card.card.gridElements.infoWithStyle.items.map(({ variations: [p] }) =>
    \`<div><a href="/p/x-\${p.spinId}" data-testid="item-collection-card-full"><img alt="\${p.displayName}">\${p.inventory.inStock ? '<i data-testid="buttonpair-add">+</i>' : ""}</a>
     <div><div>\${p.quantityDescription}</div><div>10% OFF</div><div>\${rupees(p.price.offerPrice)}</div><div>\${rupees(p.price.mrp)}</div></div></div>\`).join("");
};
</script>`;

const PAGE_SIZE = 30;
const PAGES = 3;

const money = (amount) => ({ units: String(Math.floor(amount)), nanos: Math.round((amount % 1) * 1e9) });

function sampleItem(query, number) {
  const mrp = 40 + number * 3;
  const pack = (skuId, quantityDescription, factor, inStock) => ({
    skuId, spinId: skuId.toUpperCase(), quantityDescription, displayName: `Sample ${query} ${number}`, brandName: "Sample Brand",
    price: { mrp: money(mrp * factor), offerPrice: money(mrp * factor * 0.9) }, inventory: { inStock },
  });
  return {
    productId: `sample-${number}`, displayName: `Sample ${query} ${number}`, inStock: true,
    variations: [pack(`s${number}a`, "500 g", 1, number % 7 !== 0), pack(`s${number}b`, "1 kg", 2, true)],
  };
}

/** Set `site.mode` to "login" or "limited-later" to imitate the ways Instamart refuses. */
export async function startSampleSite() {
  const site = { mode: "normal" };
  const server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const url = new URL(req.url, "http://localhost");
    const json = (body) => res.setHeader("content-type", "application/json").end(JSON.stringify(body));

    if (url.pathname === "/") return res.setHeader("content-type", "text/html").end(PAGE);
    if (url.pathname.endsWith("/select-location/v2")) {
      const card = { serviceabilityStatus: "SERVICEABLE", podDetails: { podId: "sample-store" } };
      return json({ statusCode: 0, data: { configs: { IM_PAGE_CONFIGS: { configInfo: [{ card }] } } } });
    }
    if (url.pathname.endsWith("/search/v2")) {
      const offset = Number(url.searchParams.get("offset"));
      if (site.mode === "login" || (site.mode === "limited-later" && offset > 0)) return json({ stack: null, statusCode: 429 });
      const items = Array.from({ length: PAGE_SIZE }, (_, i) => sampleItem(JSON.parse(text).query, offset * PAGE_SIZE + i + 1));
      const last = offset + 1 >= PAGES;
      return json({
        statusCode: 0,
        data: {
          cards: [{ card: { card: { gridElements: { infoWithStyle: { items } } } } }],
          pageOffset: { nextOffset: last ? "" : String(offset + 1) },
          searchResultsOffset: String((offset + 1) * PAGE_SIZE),
        },
      });
    }
    res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  site.url = `http://127.0.0.1:${server.address().port}`;
  site.close = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  return site;
}
