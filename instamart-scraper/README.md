# Instamart scraper

Searches Instamart in a real Chrome browser and extracts each product's name, pack size, price, MRP and
availability. Every run also measures its own speed and accuracy.

## Measured results

Live run on 27 December 2026, signed in, no proxy, central Bengaluru, 2 result pages per search:

| Search | Products | Pack sizes | Time |
| --- | --- | --- | --- |
| milk | 86 | 197 | 2.2s |
| bread | 85 | 112 | 2.3s |
| eggs | 87 | 138 | 2.0s |

- **Speed:** all 3 searches returned more than 50 products in under 3 seconds. Opening the browser and
  setting the location takes longer, but happens only once per run.
- **Accuracy:** all 96 product cards on the screen matched the extracted name, pack size, price, MRP and
  availability.

This is a small sample. It shows that the scraper reads Instamart correctly, not how often searches
succeed over days of use.

## Setup

Needs Node.js 22.12 or newer and Google Chrome.

    npm install
    cp .env.example .env    # then fill in your own values
    npm run login           # sign in once in the window that opens, then close it

## Run

    npm run start
    npm run start -- --query "atta,rice" --pages 2

The script launches Chrome, connects (through the proxy if enabled), sets the location, searches, prints the
products, and reports speed and accuracy. Results are saved in `output/` as JSON and CSV.

## Settings

All settings and secrets come from environment variables or `.env`, which Git ignores.

| Setting | Meaning |
| --- | --- |
| `PROFILE_DIR` | Chrome profile that keeps you signed in. Treat this folder like a password |
| `LATITUDE`, `LONGITUDE` | Where to search. Prices and stock depend on the local store |
| `PROXY_ENABLED` | `true` to use the proxy |
| `PROXY_SERVER`, `PROXY_USERNAME`, `PROXY_PASSWORD` | Proxy address and login. `{session}` in the username keeps one IP address per browser |

## How accuracy is checked

After each search, the script reads the product cards visible on the page, finds the extracted product with
the same ID, and compares all five fields. This proves the data matches what Instamart shows a shopper.
It covers the first result page, where Instamart shows one pack size per product.

## Limits

- **Login:** Instamart asked for a login whenever we searched as a guest.
- **Rate limit:** Instamart refuses searches when there are too many. In testing, one account was refused
  after 18 result pages in about 12 minutes. The script waits 10 seconds between searches and stops at the
  first refusal.
- **Proxy:** connecting through a proxy works, but it did not raise the limit in our tests.
- **Permission:** check Swiggy's terms before regular or commercial use. Swiggy also has an official API.

## Code

    src/main.js                 the main script
    src/login.js                sign in once
    src/browser.js              launches Chrome, with or without the proxy
    src/config.js               reads and checks the settings
    src/instamart/scraper.js    sets the location, searches, reads further pages
    src/instamart/parser.js     turns Instamart's reply into products
    src/instamart/reply.js      recognises refusals, even those that look like success
    src/instamart/screen.js     reads the product cards on the screen
    src/instamart/site.js       selectors and addresses; check here first if the site changes
    src/report.js               measures accuracy and speed
    src/output.js               prints the tables, saves JSON and CSV
    tests/                      run with `npm test`; they use a local test site, not Instamart
