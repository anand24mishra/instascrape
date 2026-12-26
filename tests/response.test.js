import { describe, expect, it } from "vitest";
import { interpretResponse } from "../src/clients/request-manager.js";
import {
  AccessDeniedError,
  InvalidResponseError,
  RateLimitedError,
  UpstreamError,
} from "../src/lib/errors.js";
import { parseRetryAfter } from "../src/lib/retry-after.js";

const NOW = Date.parse("2026-12-21T00:00:00Z");
const call = (status, text, headers = {}) =>
  interpretResponse({ url: "https://x.test/a", status, text, headers: new Headers(headers), now: NOW });

describe("parseRetryAfter", () => {
  it("parses delta-seconds", () => expect(parseRetryAfter("12", NOW)).toBe(12_000));
  it("parses an HTTP date", () => expect(parseRetryAfter(new Date(NOW + 5000).toUTCString(), NOW)).toBe(5000));
  it("clamps past dates to 0", () => expect(parseRetryAfter(new Date(NOW - 5000).toUTCString(), NOW)).toBe(0));
  it("returns null for missing or junk values", () => {
    expect(parseRetryAfter(null, NOW)).toBeNull();
    expect(parseRetryAfter("", NOW)).toBeNull();
    expect(parseRetryAfter("soon", NOW)).toBeNull();
  });
});

describe("interpretResponse", () => {
  it("returns parsed JSON for a normal response", () => {
    expect(call(200, '{"data":{"a":1}}')).toEqual({ data: { a: 1 } });
    expect(call(200, '{"statusCode":0,"data":{"a":1}}')).toEqual({ statusCode: 0, data: { a: 1 } });
  });

  it("reports a non-zero statusCode without data as a rejected request, not throttling", () => {
    const body = '{"stack":null,"statusCode":1,"statusMessage":"categoryName: Cold Drinks and Juices is not present in taxonomy"}';
    const err = (() => { try { call(200, body); } catch (e) { return e; } })();
    expect(err).toBeInstanceOf(UpstreamError);
    expect(err).not.toBeInstanceOf(RateLimitedError);
    expect(err.code).toBe("REQUEST_REJECTED");
    expect(err.retryable).toBe(false);
    expect(err.message).toContain("is not present in taxonomy");
  });

  it("detects HTTP 429 and reads Retry-After", () => {
    const err = (() => { try { call(429, "", { "retry-after": "7" }); } catch (e) { return e; } })();
    expect(err).toBeInstanceOf(RateLimitedError);
    expect(err.signal).toBe("http_429");
    expect(err.retryAfterMs).toBe(7000);
  });

  it('detects application-level {"statusCode":429} inside HTTP 200', () => {
    const err = (() => { try { call(200, '{"stack":null,"statusCode":429}'); } catch (e) { return e; } })();
    expect(err).toBeInstanceOf(RateLimitedError);
    expect(err.signal).toBe("body_429");
    expect(err.retryAfterMs).toBeNull();
  });

  it("treats an empty or whitespace 200 body as throttling", () => {
    for (const text of ["", "   \n"]) {
      const err = (() => { try { call(200, text); } catch (e) { return e; } })();
      expect(err).toBeInstanceOf(RateLimitedError);
      expect(err.signal).toBe("empty_body");
    }
  });

  it("rejects invalid JSON as a retryable InvalidResponseError", () => {
    const err = (() => { try { call(200, "<html>oops</html>"); } catch (e) { return e; } })();
    expect(err).toBeInstanceOf(InvalidResponseError);
    expect(err.retryable).toBe(true);
  });

  it("maps 401/403 (HTTP or body) to AccessDeniedError, never retryable", () => {
    expect(() => call(403, "")).toThrow(AccessDeniedError);
    expect(() => call(200, '{"statusCode":401}')).toThrow(AccessDeniedError);
    try { call(403, ""); } catch (e) { expect(e.retryable).toBe(false); }
  });

  it("marks 5xx retryable and other 4xx not", () => {
    try { call(503, ""); } catch (e) { expect(e).toBeInstanceOf(UpstreamError); expect(e.retryable).toBe(true); }
    try { call(404, ""); } catch (e) { expect(e).toBeInstanceOf(UpstreamError); expect(e.retryable).toBe(false); }
  });
});
