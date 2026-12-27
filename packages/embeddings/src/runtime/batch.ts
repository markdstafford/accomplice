import type { Revision } from '@accomplice/ai';
import type { LocalModels } from './local.js';

type Request = {
  text: string;
  allowed: () => boolean;
  done: (value: Float32Array | null) => void;
  rejected: (failure: unknown) => void;
};

// The worker supplies independent leased calls; this combines only the slow
// native work. A canceled/stale request never donates text to the batch.
export class LocalBatches {
  readonly #pending = new Map<string, Request[]>();
  constructor(
    private readonly runtime: Pick<LocalModels, 'embed'>,
    private readonly limit = 16,
  ) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 64)
      throw new Error('Invalid embedding batch size');
  }

  embed(
    revision: Revision,
    text: string,
    allowed: () => boolean,
  ): Promise<Float32Array | null> {
    return new Promise((done, rejected) => {
      let pending = this.#pending.get(revision.id);
      if (!pending) {
        pending = [];
        this.#pending.set(revision.id, pending);
        setImmediate(() => void this.#flush(revision, pending!));
      }
      pending.push({ text, allowed, done, rejected });
    });
  }

  async #flush(revision: Revision, pending: Request[]): Promise<void> {
    this.#pending.delete(revision.id);
    for (let i = 0; i < pending.length; i += this.limit) {
      const batch = pending.slice(i, i + this.limit);
      try {
        const allowed = batch.filter((item) => {
          if (item.allowed()) return true;
          item.done(null);
          return false;
        });
        if (!allowed.length) continue;
        const result = await this.runtime.embed(
          revision,
          allowed.map(({ text }) => text),
        );
        if (result.length !== allowed.length)
          throw new Error('Invalid embedding count');
        allowed.forEach((item, j) => item.done(result[j]!));
      } catch (error) {
        for (const item of batch) item.rejected(error);
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
}
