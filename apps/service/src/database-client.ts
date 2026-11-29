import type { JobEvent } from '@accomplice/jobs';
import { Worker } from 'node:worker_threads';
import type { ConfigRecord, ConfigResult } from '@accomplice/store';
import type {
  DatabaseFacade,
  DatabaseStartup,
  Operation,
  Request,
  Response,
} from './database-protocol.js';

type Result = Extract<Response, { type: 'result' }>['value'];

export class StorageUnavailable extends Error {}

export class DatabaseWorker implements DatabaseFacade {
  readonly #thread: Worker;
  readonly #exited: Promise<number>;
  readonly ready: Promise<
    'registry' | 'database' | 'migration' | 'recovery' | 'worker' | undefined
  >;
  readonly #pending = new Map<number, (response?: Result) => void>();
  #closing = false;
  #failed = false;
  #nextId = 0;

  constructor(
    startup: DatabaseStartup,
    onUnexpectedExit: () => void,
    onJobEvent?: (event: JobEvent) => void,
  ) {
    this.#thread = new Worker(
      new URL('./database-worker.js', import.meta.url),
      { workerData: startup },
    );
    let signalExit: (code: number) => void;
    this.#exited = new Promise((resolve) => {
      signalExit = resolve;
    });
    this.ready = new Promise((resolve) => {
      let initialized = false;
      this.#thread.on('message', (response: Response) => {
        switch (response.type) {
          case 'job_event':
            try {
              onJobEvent?.(response.event);
            } catch {
              /* A diagnostic cannot affect readiness. */
            }
            break;
          case 'ready':
            initialized = true;
            resolve(undefined);
            break;
          case 'startup_failed':
            this.#failed = true;
            resolve(response.stage);
            break;
          case 'result':
          case 'storage_unavailable':
            this.#pending.get(response.id)?.(
              response.type === 'result' ? response.value : undefined,
            );
            this.#pending.delete(response.id);
            break;
        }
      });
      // The exit event follows error; don't surface Node's exception or its stack.
      this.#thread.on('error', () => undefined);
      this.#thread.once('exit', (code) => {
        const expected = this.#closing || this.#failed;
        this.#failed = true;
        for (const finish of this.#pending.values()) finish();
        this.#pending.clear();
        resolve('worker');
        signalExit(code);
        if (initialized && !expected) onUnexpectedExit();
      });
    });
  }

  #post(request: Request): void {
    this.#thread.postMessage(request);
  }

  async #call(operation: Operation): Promise<Result> {
    if (this.#closing || this.#failed) throw new StorageUnavailable();
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, (response) => {
        if (response === undefined) reject(new StorageUnavailable());
        else resolve(response);
      });
      try {
        this.#post({ id, operation });
      } catch {
        this.#pending.delete(id);
        reject(new StorageUnavailable());
      }
    });
  }

  async probe() {
    return (await this.#call({ op: 'probe' })) === true;
  }
  async list(namespace: string) {
    return (await this.#call({ op: 'list', namespace })) as ConfigResult<
      ConfigRecord[]
    >;
  }
  async put(
    namespace: string,
    key: string,
    value: ConfigRecord['value'],
    updatedAtMs: number,
  ) {
    return (await this.#call({
      op: 'put',
      namespace,
      key,
      value,
      updatedAtMs,
    })) as ConfigResult<ConfigRecord>;
  }

  async close(): Promise<void> {
    if (!this.#closing && !this.#failed) {
      this.#closing = true;
      this.#post({ close: true });
    }
    if ((await this.#exited) !== 0)
      throw new Error('Database worker failed to close');
  }
}
