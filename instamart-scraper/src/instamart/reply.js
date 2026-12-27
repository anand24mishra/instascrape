import { ScraperError } from "../errors.js";

const refusals = {
  202: ["BROWSER_CHECK", "Instamart's browser check was not passed"],
  401: ["REFUSED", "Instamart refused the request (401)"],
  403: ["REFUSED", "Instamart refused the request (403)"],
  405: ["BROWSER_CHECK", "Instamart asked for a CAPTCHA"],
  429: ["RATE_LIMITED", "Instamart's rate limit was reached (429)"],
};

export function assertAllowed(status) {
  if (refusals[status]) throw new ScraperError(...refusals[status], { blocked: true });
}

/** The `data` part of an Instamart API reply. A 200 is not proof of success: refusals can hide inside it. */
export function readReply({ status, text }) {
  assertAllowed(status);
  if (status >= 400) throw new ScraperError("HTTP_ERROR", `Instamart answered with HTTP ${status}`);
  if (!text.trim()) throw new ScraperError("EMPTY_REPLY", "Instamart sent an empty reply", { blocked: true });

  let body;
  try {
    body = JSON.parse(text);
  } catch (cause) {
    throw new ScraperError("BAD_REPLY", "Instamart's reply was not JSON", { cause });
  }
  assertAllowed(Number(body?.statusCode ?? 0));
  if (!body?.data) throw new ScraperError("EMPTY_REPLY", "Instamart sent a reply without data", { blocked: true });
  return body.data;
}
