import type { WorkerClock } from './types.js';

export interface DestinationLimits {
  ratePerSecond: number;
  burst: number;
  maxInFlight: number;
}

/** Adapter-provided relative delay; the worker never logs provider exceptions. */
export class ProviderRetryAfter extends Error {
  constructor(readonly delayMs: number) {
    super('Provider requested a delay');
    if (!Number.isSafeInteger(delayMs) || delayMs < 0)
      throw new RangeError('Invalid provider delay');
  }
}

/** The call never occupied capacity. A handler can return defer(until). */
export class DestinationWaitElapsed extends Error {
  constructor(readonly until: number) {
    super('Destination capacity wait elapsed');
  }
}

interface Waiter {
  grant(): void;
  expiresAt: number;
  expire(): void;
}
class Destination {
  #tokens: number;
  #refilledAt: number;
  #notBefore = 0;
  #inFlight = 0;
  readonly #waiters = new Set<Waiter>();
  #cancelTimer: (() => void) | undefined;

  constructor(
    private readonly limits: DestinationLimits,
    private readonly clock: WorkerClock,
  ) {
    this.#tokens = limits.burst;
    this.#refilledAt = clock.now();
  }

  #dispatch(): void {
    this.#cancelTimer?.();
    this.#cancelTimer = undefined;
    if (!this.#waiters.size || this.#inFlight >= this.limits.maxInFlight)
      return;
    const now = this.clock.now();
    const rate = this.limits.ratePerSecond / 1000;
    this.#tokens = Math.min(
      this.limits.burst,
      this.#tokens + Math.max(0, now - this.#refilledAt) * rate,
    );
    this.#refilledAt = Math.max(this.#refilledAt, now);
    for (const waiter of this.#waiters) {
      if (now >= waiter.expiresAt) {
        this.#waiters.delete(waiter);
        waiter.expire();
        continue;
      }
      if (
        this.#inFlight >= this.limits.maxInFlight ||
        this.#tokens < 1 ||
        now < this.#notBefore
      )
        break;
      this.#waiters.delete(waiter);
      this.#tokens--;
      this.#inFlight++;
      waiter.grant();
    }
    if (this.#waiters.size && this.#inFlight < this.limits.maxInFlight) {
      const delay = Math.max(
        1,
        this.#notBefore - now,
        this.#refilledAt - now + (1 - this.#tokens) / rate,
      );
      this.#cancelTimer = this.clock.timer(Math.ceil(delay), () =>
        this.#dispatch(),
      );
    }
  }

  async call<T>(
    signal: AbortSignal,
    fn: (signal: AbortSignal) => T | PromiseLike<T>,
    expiresAt = Infinity,
  ): Promise<T> {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      let cancelTimer: (() => void) | undefined;
      const cleanup = () => {
        cancelTimer?.();
        signal.removeEventListener('abort', cancel);
      };
      const waiter: Waiter = {
        expiresAt,
        grant: () => {
          cleanup();
          resolve();
        },
        expire: () => {
          cleanup();
          reject(
            new DestinationWaitElapsed(
              Math.max(this.clock.now() + 1000, this.#notBefore),
            ),
          );
        },
      };
      const cancel = () => {
        if (!this.#waiters.delete(waiter)) return;
        cleanup();
        reject(signal.reason);
        this.#dispatch();
      };
      signal.addEventListener('abort', cancel, { once: true });
      this.#waiters.add(waiter);
      if (Number.isFinite(expiresAt))
        cancelTimer = this.clock.timer(
          Math.max(0, expiresAt - this.clock.now()),
          () => {
            if (!this.#waiters.delete(waiter)) return;
            waiter.expire();
            this.#dispatch();
          },
        );
      this.#dispatch();
    });
    try {
      signal.throwIfAborted();
      return await fn(signal);
    } catch (error) {
      if (error instanceof ProviderRetryAfter)
        this.#notBefore = Math.max(
          this.#notBefore,
          this.clock.now() + error.delayMs,
        );
      throw error;
    } finally {
      this.#inFlight--;
      this.#dispatch();
    }
  }
}

export class Destinations {
  readonly #destinations = new Map<string, Destination>();

  constructor(private readonly clock: WorkerClock) {}

  define(name: string, limits: DestinationLimits): void {
    if (
      !/^[a-z][a-z0-9._:-]{0,127}$/.test(name) ||
      this.#destinations.has(name) ||
      !Number.isFinite(limits.ratePerSecond) ||
      limits.ratePerSecond / 1000 <= 0 ||
      !Number.isSafeInteger(limits.burst) ||
      limits.burst < 1 ||
      !Number.isSafeInteger(limits.maxInFlight) ||
      limits.maxInFlight < 1
    )
      throw new TypeError('Invalid or duplicate destination');
    this.#destinations.set(name, new Destination({ ...limits }, this.clock));
  }

  ensure(name: string, limits: DestinationLimits): void {
    if (!this.#destinations.has(name)) this.define(name, limits);
  }

  call<T>(
    name: string,
    signal: AbortSignal,
    fn: (signal: AbortSignal) => T | PromiseLike<T>,
    expiresAt?: number,
  ): Promise<T> {
    const destination = this.#destinations.get(name);
    if (!destination) return Promise.reject(new Error('Unknown destination'));
    return destination.call(signal, fn, expiresAt);
  }
}
