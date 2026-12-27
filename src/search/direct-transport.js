import { randomUUID } from "node:crypto";

/**
 * Sends Instamart's own search request (POST /search/v2) as is.
 *
 * It never computes or copies the `matcher` header that Instamart's page
 * creates for each request. Instamart may refuse the request without it; the
 * refusal is then the result.
 *
 * A transport is any object with
 *   fetchPage({ query, lat, lng, page, signal }) => Promise<{ url, status, headers, text }>
 * so another agreed way of reaching Instamart can replace this one without
 * touching the search logic.
 */
export class DirectTransport {
  constructor({ baseUrl, userAgent, buildVersion = null, deviceId = null, fetchImpl = globalThis.fetch }) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.userAgent = userAgent;
    this.buildVersion = buildVersion;
    this.deviceId = deviceId ?? randomUUID();
    this.fetchImpl = fetchImpl;
  }

  async fetchPage({ query, lat, lng, page, signal }) {
    const url = `${this.baseUrl}/search/v2?offset=${page}&ageConsent=false`;
    const location = JSON.stringify({ lat, lng, address: "", id: "", annotation: "" });
    const headers = {
      accept: "application/json",
      "accept-language": "en-IN,en;q=0.9",
      "content-type": "application/json",
      "user-agent": this.userAgent,
      "x-device-id": this.deviceId,
      cookie: `userLocation=${encodeURIComponent(location)}`,
    };
    if (this.buildVersion) headers["x-build-version"] = this.buildVersion;
    const res = await this.fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        facets: [],
        sortAttribute: "",
        query,
        search_results_offset: String(page),
        page_type: "INSTAMART_SEARCH_PAGE",
        is_pre_search_tag: false,
      }),
      signal,
    });
    return { url, status: res.status, headers: res.headers, text: await res.text() };
  }
}
