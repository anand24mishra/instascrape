# instascrape

Reads Instamart product data in two ways:

- **Live search**: one search at a latitude and longitude, answered within a deadline.
- **Catalogue crawl**: every collection and category of one store, slowly, with checkpoints.

## Run

```bash
npm ci
cp .env.example .env
npm test
npm start        # GET /api/v1/instamart/search?query=milk&lat=12.9731&lng=77.6170
npm run scrape   # the catalogue crawl
npm run bench    # live search against the targets below
```

## Live search

| Behaviour | Setting |
|---|---|
| Pages are fetched at the same time | `INSTAMART_LIVE_PAGES` (2) |
| Whatever has arrived by the deadline is returned, with `complete: false` if a page is missing | `INSTAMART_LIVE_DEADLINE_MS` (2800) |
| A silent page, or one that failed in transit, is asked once more | `INSTAMART_LIVE_SECOND_TRY_MS` (1200) |
| Complete answers are cached by search and place, to about 100 m | `INSTAMART_LIVE_CACHE_TTL_MS` (10 min) |

A refusal (429, 400, 401 or 403) is never retried. When most recent requests are
refused, or Instamart names a wait, sending pauses.

A missing price is `null`, never 0, and products without a price are left out of
search results. A product sold in several packs is shown as its single pack, with
that pack's `spinId` and `skuId`.

## Access

Live search sends Instamart's own search request without the `matcher` header that
Instamart's page creates for each request. It does not compute or copy that header,
so **Instamart may refuse these requests**. Another agreed way of reaching Instamart
can be added as a transport: see `src/search/direct-transport.js`.

## Benchmark

`npm run bench` runs 120 uncached searches across three cities. It passes when:

- at least 95% return products
- at least 90% return products within 3 seconds
- at least 80% return 100 or more products

The tests use a made-up server on localhost. They show how this code behaves, not
how Instamart does.
