/**
 * Decides whether live searches may be sent, given how recent ones were answered.
 *
 * Unlike the crawler's CircuitBreaker, one refusal does not stop every other
 * shopper's search. The gate closes when the provider names a wait
 * (Retry-After), or when at least `minRefusals` of the last `window` answers
 * were refusals and they make up `refusalShare` of them. After the pause a
 * single probe goes out; its answer reopens the gate or doubles the pause.
 *
 * Requests overlap, so each one carries the ticket it was sent with: an answer
 * to a request sent before the gate closed cannot reopen it early.
 */
export class RefusalGate {
  #answers = [];
  #epoch = 0;
  #closedUntil = 0;
  #pauses = 0;
  #probing = false;

  constructor({ window = 20, minRefusals = 5, refusalShare = 0.5, basePauseMs = 5_000, maxPauseMs = 5 * 60_000, now = Date.now } = {}) {
    Object.assign(this, { window, minRefusals, refusalShare, basePauseMs, maxPauseMs, now });
  }

  get closed() {
    return this.#pauses > 0;
  }

  remainingMs() {
    return this.closed ? Math.max(0, this.#closedUntil - this.now()) : 0;
  }

  /** A ticket to send one request, or null while paused. Pass it to exactly one of the methods below. */
  acquire() {
    if (!this.closed) return { epoch: this.#epoch, probe: false };
    if (this.#probing || this.remainingMs() > 0) return null;
    this.#probing = true;
    return { epoch: this.#epoch, probe: true };
  }

  answered(ticket) {
    if (ticket.epoch !== this.#epoch) return;
    if (ticket.probe) {
      this.#pauses = 0;
      this.#reset();
    }
    this.#remember(false);
  }

  refused(ticket, retryAfterMs = null) {
    if (ticket.epoch !== this.#epoch) {
      // Sent before the pause. It can lengthen the pause, never shorten it.
      if (this.closed && retryAfterMs != null) this.#closedUntil = Math.max(this.#closedUntil, this.now() + retryAfterMs);
      return;
    }
    this.#remember(true);
    const refusals = this.#answers.filter(Boolean).length;
    const mostlyRefused = refusals >= this.minRefusals && refusals / this.#answers.length >= this.refusalShare;
    if (!ticket.probe && retryAfterMs == null && !mostlyRefused) return;
    this.#pauses += 1;
    const pause = Math.min(this.basePauseMs * 2 ** (this.#pauses - 1), this.maxPauseMs);
    this.#closedUntil = this.now() + (retryAfterMs ?? pause);
    this.#reset();
  }

  /** The request ended without the provider answering (timeout, network, cancelled). Says nothing about refusals. */
  released(ticket) {
    if (ticket.probe && ticket.epoch === this.#epoch) this.#probing = false;
  }

  #remember(wasRefusal) {
    this.#answers.push(wasRefusal);
    if (this.#answers.length > this.window) this.#answers.shift();
  }

  #reset() {
    this.#answers = [];
    this.#probing = false;
    this.#epoch += 1;
  }
}
