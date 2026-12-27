const lifetimeMs = 10_000;

/** Permission to send one request once. */
export interface SendPermit {
  /**
   * Take the permit at the moment of sending. False means that the request
   * must not leave: it was already used, withdrawn, cancelled or is too old.
   */
  use(): boolean;
}
class Permit implements SendPermit {
  #state: 'open' | 'used' | 'withdrawn' = 'open';
  readonly #expiresAt = Date.now() + lifetimeMs;
  constructor(private readonly signal: AbortSignal) {}
  get open() {
    return (
      this.#state === 'open' &&
      !this.signal.aborted &&
      Date.now() < this.#expiresAt
    );
  }
  get used() {
    return this.#state === 'used';
  }
  use() {
    if (!this.open) return false;
    this.#state = 'used';
    return true;
  }
  withdraw() {
    if (this.#state === 'open') this.#state = 'withdrawn';
  }
}

/**
 * Permits that the database has granted and no request has used. An edit
 * withdraws them before it is acknowledged. The sender takes its permit in the
 * same turn as it sends, so nothing leaves after that.
 */
export class SendPermits {
  readonly #open = new Map<Permit, string>();
  issue(connectionId: string, signal: AbortSignal): Permit {
    const permit = new Permit(signal);
    this.#open.set(permit, connectionId);
    return permit;
  }
  release(permit: Permit) {
    this.#open.delete(permit);
  }
  withdraw(connectionId?: string) {
    for (const [permit, id] of this.#open)
      if (connectionId === undefined || id === connectionId) permit.withdraw();
  }
}
