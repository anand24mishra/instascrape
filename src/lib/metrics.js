// In-process counters and timings. snapshot() is included in sync results and
// logged at the end of a run.

export class Metrics {
  #counters = new Map();
  #timings = new Map();

  increment(name, by = 1) {
    this.#counters.set(name, (this.#counters.get(name) ?? 0) + by);
  }

  observe(name, valueMs) {
    const t = this.#timings.get(name) ?? { count: 0, sumMs: 0, minMs: Infinity, maxMs: 0 };
    t.count += 1;
    t.sumMs += valueMs;
    t.minMs = Math.min(t.minMs, valueMs);
    t.maxMs = Math.max(t.maxMs, valueMs);
    this.#timings.set(name, t);
  }

  get(name) {
    return this.#counters.get(name) ?? 0;
  }

  snapshot() {
    const timings = {};
    for (const [name, t] of this.#timings) {
      timings[name] = { ...t, avgMs: Math.round(t.sumMs / t.count) };
    }
    return { counters: Object.fromEntries(this.#counters), timings };
  }
}
