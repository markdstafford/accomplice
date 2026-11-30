import type { ActionIdentity, SecretStore } from '@accomplice/store';
import type { ContractReply } from '@accomplice/contract';
import { errorReply } from './actions.js';
import { StorageUnavailable } from './database-client.js';
import type { SecretDatabase } from './database-protocol.js';

// All logical reads, stages, activation and collection take a turn. No SQLite
// transaction or publication permit spans a Keychain operation.
export class ManagedSecrets {
  #tail = Promise.resolve();
  #timer?: ReturnType<typeof setInterval> | undefined;
  #collecting?: Promise<void> | undefined;
  #draining = false;
  readonly #cursor = { slot: '', legacy: '' };

  constructor(
    private readonly database: SecretDatabase,
    private readonly legacy: SecretStore,
    private readonly slots: SecretStore,
    private readonly warn: () => void,
  ) {}

  #serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.#draining) return Promise.reject(new StorageUnavailable());
    const task = this.#tail.then(() => {
      if (this.#draining) throw new StorageUnavailable();
      return work();
    });
    this.#tail = task.then(
      () => {},
      () => {},
    );
    return task;
  }

  async #keychain<T>(work: () => Promise<T>): Promise<T> {
    if (this.#draining) throw new StorageUnavailable();
    try {
      return await work();
    } catch {
      throw new StorageUnavailable();
    }
  }

  has(name: string): Promise<boolean> {
    return this.#serial(async () => {
      const target = await this.database.locateSecret(name);
      if (target.kind === 'absent') return false;
      return this.#keychain(() =>
        target.kind === 'slot'
          ? this.slots.has(target.key)
          : this.legacy.has(name),
      );
    });
  }

  async mutate(
    action: ActionIdentity,
    name: string,
    value?: string,
  ): Promise<ContractReply> {
    let activated = false;
    const reply = await this.#serial(async () => {
      const prepared = await this.database.prepareSecret(
        action,
        value !== undefined,
      );
      if (prepared.state === 'conflict')
        return errorReply('idempotency_key_reused');
      if (prepared.state === 'replay') return prepared.reply;
      const { slot } = prepared;
      if (value !== undefined) {
        if (slot === null) throw new Error('Expected a reserved slot');
        await this.#keychain(() => this.slots.set(slot, value));
      }
      const result = await this.database.activateSecret({ action, name, slot });
      activated = result.status < 300;
      return result;
    });
    if (activated && this.#timer) void this.collect();
    return reply;
  }

  readPair(
    slots: readonly [string | null, string | null],
  ): Promise<[string | undefined, string | undefined]> {
    return this.#serial(async () => {
      const user = slots[0]
        ? await this.#keychain(() => this.slots.get(slots[0]!))
        : undefined;
      const app = slots[1]
        ? await this.#keychain(() => this.slots.get(slots[1]!))
        : undefined;
      return [user, app];
    });
  }

  async stagePair<T>(
    values: readonly [string, string],
    reserve: () => Promise<[string, string]>,
    activate: (slots: [string, string]) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.#serial(async () => {
        const keys = await reserve();
        await this.#keychain(() => this.slots.set(keys[0], values[0]));
        await this.#keychain(() => this.slots.set(keys[1], values[1]));
        if (this.#draining) throw new StorageUnavailable();
        return activate(keys);
      });
    } finally {
      // Either superseded slots or failed, unbound reservations may now be collected.
      if (this.#timer) void this.collect();
    }
  }

  start(): void {
    if (this.#timer || this.#draining) return;
    this.#timer = setInterval(() => void this.collect(), 30_000);
    this.#timer.unref();
    void this.collect();
  }

  beginDrain(): void {
    this.#draining = true;
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  async close(): Promise<void> {
    this.beginDrain();
    await this.#collecting;
    await this.#tail;
  }

  collect(): Promise<void> {
    return (this.#collecting ??= this.#collect().finally(() => {
      this.#collecting = undefined;
    }));
  }

  async #collect(): Promise<void> {
    // At most four turns per category per batch, with a cursor so a failed
    // deletion cannot starve later keys. Each deletion reselects under the gate.
    for (const kind of ['slot', 'legacy'] as const) {
      for (let i = 0; i < 4; i++) {
        if (this.#draining) return;
        const more = await this.#serial(async () => {
          const key = await this.database.secretGarbage(
            kind,
            this.#cursor[kind],
          );
          this.#cursor[kind] = key ?? '';
          if (key === null) return false;
          const store = kind === 'slot' ? this.slots : this.legacy;
          try {
            await this.#keychain(() => store.delete(key));
            await this.database.finishSecretCleanup(kind, key);
          } catch {
            if (!this.#draining) this.warn();
          }
          return true;
        }).catch(() => {
          if (!this.#draining) this.warn();
          return false;
        });
        if (!more) break;
      }
    }
  }
}
