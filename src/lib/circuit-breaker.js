import { silentLogger } from "./logger.js";

/**
 * Circuit breaker shared by every request to the provider.
 *
 *   closed    -> requests flow normally
 *   open      -> requests are refused locally until the cooldown ends
 *   half_open -> cooldown over; exactly one probe request is let through.
 *                Success closes the circuit, another failure re-opens it.
 *
 * Throttling opens the circuit immediately, for the server's Retry-After when
 * given, otherwise for an exponentially growing cooldown. Other failures open
 * it after `failureThreshold` consecutive occurrences.
 */
export class CircuitBreaker {
  #state = "closed";
  #openUntil = 0;
  #consecutiveTrips = 0;
  #consecutiveFailures = 0;
  #probeInFlight = false;

  constructor({
    baseCooldownMs = 60_000,
    maxCooldownMs = 15 * 60_000,
    failureThreshold = 5,
    now = Date.now,
    logger = silentLogger,
    metrics = null,
  } = {}) {
    this.baseCooldownMs = baseCooldownMs;
    this.maxCooldownMs = maxCooldownMs;
    this.failureThreshold = failureThreshold;
    this.now = now;
    this.logger = logger;
    this.metrics = metrics;
  }

  get state() {
    if (this.#state === "open" && this.now() >= this.#openUntil) return "half_open";
    return this.#state;
  }

  /** Milliseconds until a request may be attempted again (0 if allowed now). */
  remainingMs() {
    return this.#state === "open" ? Math.max(0, this.#openUntil - this.now()) : 0;
  }

  /** Ask permission to send a request. Must be followed by a record* call. */
  tryAcquire() {
    const state = this.state;
    if (state === "closed") return true;
    if (state === "half_open" && !this.#probeInFlight) {
      this.#probeInFlight = true;
      this.logger.info("circuit half-open, sending probe request");
      return true;
    }
    return false;
  }

  recordSuccess() {
    this.#probeInFlight = false;
    this.#consecutiveFailures = 0;
    this.#consecutiveTrips = 0;
    if (this.#state !== "closed") {
      this.#state = "closed";
      this.logger.info("circuit closed");
      this.metrics?.increment("circuit_closed_total");
    }
  }

  /** Open the circuit because the provider throttled us. Returns the cooldown in ms. */
  recordThrottle(retryAfterMs = null) {
    this.#probeInFlight = false;
    this.#consecutiveTrips += 1;
    const backoff = Math.min(this.baseCooldownMs * 2 ** (this.#consecutiveTrips - 1), this.maxCooldownMs);
    const cooldownMs = retryAfterMs != null ? Math.max(0, retryAfterMs) : backoff;
    this.#open(cooldownMs, "throttled");
    return cooldownMs;
  }

  recordFailure() {
    const wasProbe = this.#probeInFlight;
    this.#probeInFlight = false;
    this.#consecutiveFailures += 1;
    if (wasProbe || this.#consecutiveFailures >= this.failureThreshold) {
      this.#open(this.baseCooldownMs, wasProbe ? "probe_failed" : "failure_threshold");
    }
  }

  #open(cooldownMs, cause) {
    this.#state = "open";
    this.#openUntil = this.now() + cooldownMs;
    this.metrics?.increment("circuit_opened_total");
    this.logger.warn("circuit opened", { cause, cooldownMs, trips: this.#consecutiveTrips });
  }

  snapshot() {
    return {
      state: this.state,
      remainingMs: this.remainingMs(),
      consecutiveTrips: this.#consecutiveTrips,
      consecutiveFailures: this.#consecutiveFailures,
    };
  }
}
