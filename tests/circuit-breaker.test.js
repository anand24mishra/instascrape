import { describe, expect, it } from "vitest";
import { CircuitBreaker } from "../src/lib/circuit-breaker.js";
import { fakeClock } from "./helpers.js";

describe("CircuitBreaker", () => {
  const make = (opts = {}) => {
    const clock = fakeClock();
    return { clock, breaker: new CircuitBreaker({ now: clock.now, baseCooldownMs: 1000, maxCooldownMs: 8000, ...opts }) };
  };

  it("starts closed and lets requests through", () => {
    const { breaker } = make();
    expect(breaker.state).toBe("closed");
    expect(breaker.tryAcquire()).toBe(true);
  });

  it("opens on throttle and refuses requests until the cooldown ends", () => {
    const { breaker, clock } = make();
    expect(breaker.recordThrottle()).toBe(1000);
    expect(breaker.state).toBe("open");
    expect(breaker.tryAcquire()).toBe(false);
    expect(breaker.remainingMs()).toBe(1000);
    clock.advance(999);
    expect(breaker.tryAcquire()).toBe(false);
    clock.advance(1);
    expect(breaker.state).toBe("half_open");
  });

  it("uses the server's Retry-After instead of its own backoff", () => {
    const { breaker } = make();
    expect(breaker.recordThrottle(45_000)).toBe(45_000);
    expect(breaker.remainingMs()).toBe(45_000);
  });

  it("allows exactly one probe when half-open; success closes it", () => {
    const { breaker, clock } = make();
    breaker.recordThrottle();
    clock.advance(1000);
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
    breaker.recordSuccess();
    expect(breaker.state).toBe("closed");
    expect(breaker.tryAcquire()).toBe(true);
  });

  it("backs off exponentially on repeated throttles, capped", () => {
    const { breaker, clock } = make();
    const cooldowns = [];
    for (let i = 0; i < 6; i++) {
      cooldowns.push(breaker.recordThrottle());
      clock.advance(cooldowns.at(-1));
      breaker.tryAcquire();
    }
    expect(cooldowns).toEqual([1000, 2000, 4000, 8000, 8000, 8000]);
  });

  it("opens after N consecutive non-throttle failures, and a failed probe re-opens", () => {
    const { breaker, clock } = make({ failureThreshold: 3 });
    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.state).toBe("closed");
    breaker.recordFailure();
    expect(breaker.state).toBe("open");
    clock.advance(1000);
    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordFailure();
    expect(breaker.state).toBe("open");
  });
});
