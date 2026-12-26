// Error taxonomy for upstream (Instamart) failures. Every error raised for an
// upstream problem extends InstamartError, so callers can tell "the provider
// failed" apart from bugs in our own code.

export class InstamartError extends Error {
  constructor(message, { code = "UPSTREAM_ERROR", url = null, status = null, retryable = false, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.url = url;
    this.status = status;
    this.retryable = retryable;
  }
}

/**
 * The provider told us to slow down: HTTP 429, {"statusCode":429} in the body,
 * or (observed behaviour) an empty 200 body while throttled.
 */
export class RateLimitedError extends InstamartError {
  constructor(message, { retryAfterMs = null, signal = "http_429", ...rest } = {}) {
    super(message, { code: "RATE_LIMITED", status: 429, ...rest });
    this.retryAfterMs = retryAfterMs;
    this.signal = signal; // "http_429" | "body_429" | "empty_body"
  }
}

/** Our own circuit breaker refused to send the request. No network call was made. */
export class CircuitOpenError extends InstamartError {
  constructor(message, { retryAfterMs = null, ...rest } = {}) {
    super(message, { code: "CIRCUIT_OPEN", ...rest });
    this.retryAfterMs = retryAfterMs;
  }
}

/** 401/403: an access control decision. Never retried or worked around. */
export class AccessDeniedError extends InstamartError {
  constructor(message, rest = {}) {
    super(message, { code: "ACCESS_DENIED", ...rest });
  }
}

/** The body was not valid JSON or did not have the expected shape. */
export class InvalidResponseError extends InstamartError {
  constructor(message, rest = {}) {
    super(message, { code: "INVALID_RESPONSE", ...rest });
  }
}

/** Network errors, timeouts, 4xx/5xx other than the cases above. */
export class UpstreamError extends InstamartError {
  constructor(message, rest = {}) {
    super(message, { code: "UPSTREAM_ERROR", ...rest });
  }
}

/** Errors after which no further request should be made in this sync. */
export function isStopError(error) {
  return (
    error instanceof RateLimitedError ||
    error instanceof CircuitOpenError ||
    error instanceof AccessDeniedError
  );
}

/** Machine-readable reason used in sync results and checkpoints. */
export function reasonFor(error) {
  if (error instanceof RateLimitedError) return "rate_limited";
  if (error instanceof CircuitOpenError) return "circuit_open";
  if (error instanceof AccessDeniedError) return "access_denied";
  if (error instanceof InvalidResponseError) return "invalid_response";
  if (error?.code === "REQUEST_REJECTED") return "request_rejected";
  return "upstream_error";
}
