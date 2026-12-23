// Positive state is the absolute offer deadline in hrtime nanoseconds,
// shared by the writer and HTTP. This is not a publication permit.
const preparing = 0n;
const cancelled = -1n;
const expired = -2n;
const claimed = -3n;

export const conversationNow = () => Number(process.hrtime.bigint()) / 1e6;

export class ConversationReservation {
  readonly #state: BigInt64Array;

  constructor(
    readonly buffer = new SharedArrayBuffer(BigInt64Array.BYTES_PER_ELEMENT),
    private readonly now = process.hrtime.bigint,
  ) {
    this.#state = new BigInt64Array(buffer);
  }

  get preparing() {
    return Atomics.load(this.#state, 0) === preparing;
  }

  offer(start: number, last: boolean): number | undefined {
    const now = this.now();
    const handoff = Number(now) / 1e6;
    const budget = last ? Math.max(100, 250 - (handoff - start)) : 100;
    const deadline = now + BigInt(Math.floor(budget * 1e6));
    if (this.#transition(preparing, deadline)) return handoff;
  }

  remaining(): number {
    const deadline = Atomics.load(this.#state, 0);
    return deadline > 0n ? Math.max(0, Number(deadline - this.now()) / 1e6) : 0;
  }

  /** Caller must own the publication permit before claiming. */
  claim(): boolean {
    const deadline = Atomics.load(this.#state, 0);
    if (deadline <= 0n) return false;
    if (this.now() >= deadline) {
      this.#transition(deadline, expired);
      return false;
    }
    if (!this.#transition(deadline, claimed)) return false;
    // Suspension between time check and CAS cannot admit expired bytes.
    return this.now() < deadline;
  }

  cancel(): void {
    for (;;) {
      const state = Atomics.load(this.#state, 0);
      if (state < preparing || this.#transition(state, cancelled)) return;
    }
  }

  /** Worker only. No SQLite scope or permit is held during this wait. */
  wait(): void {
    for (;;) {
      const state = Atomics.load(this.#state, 0);
      if (state <= preparing) return;
      const remaining = state - this.now();
      if (remaining <= 0n) {
        if (this.#transition(state, expired)) return;
      } else {
        Atomics.wait(this.#state, 0, state, Number(remaining) / 1e6);
      }
    }
  }

  #transition(from: bigint, to: bigint): boolean {
    if (Atomics.compareExchange(this.#state, 0, from, to) !== from)
      return false;
    Atomics.notify(this.#state, 0);
    return true;
  }
}
