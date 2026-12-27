import { describe, expect, it } from "vitest";
import { RefusalGate } from "../src/lib/refusal-gate.js";
import { fakeClock } from "./helpers.js";

const make = (clock) => new RefusalGate({ now: clock.now, basePauseMs: 1_000 });
const refuse = (gate, times) => {
  for (let i = 0; i < times; i++) gate.refused(gate.acquire());
};

describe("RefusalGate", () => {
  it("one refusal does not stop the next search", () => {
    const gate = make(fakeClock());
    refuse(gate, 1);
    expect(gate.acquire()).not.toBeNull();
  });

  it("pauses when most recent answers are refusals, then sends one probe", () => {
    const clock = fakeClock();
    const gate = make(clock);
    refuse(gate, 5);
    expect(gate.acquire()).toBeNull();
    clock.advance(1_000);
    const probe = gate.acquire();
    expect(probe.probe).toBe(true);
    expect(gate.acquire()).toBeNull();
    gate.answered(probe);
    expect(gate.closed).toBe(false);
  });

  it("doubles the pause when the probe is refused", () => {
    const clock = fakeClock();
    const gate = make(clock);
    refuse(gate, 5);
    clock.advance(1_000);
    gate.refused(gate.acquire());
    expect(gate.remainingMs()).toBe(2_000);
  });

  it("obeys Retry-After at once, and an older success cannot cut it short", () => {
    const gate = make(fakeClock());
    const older = gate.acquire();
    gate.refused(gate.acquire(), 30_000);
    gate.answered(older);
    expect(gate.acquire()).toBeNull();
    expect(gate.remainingMs()).toBe(30_000);
  });

  it("sends another probe when the first one got no answer", () => {
    const clock = fakeClock();
    const gate = make(clock);
    refuse(gate, 5);
    clock.advance(1_000);
    gate.released(gate.acquire());
    expect(gate.acquire()?.probe).toBe(true);
  });
});
