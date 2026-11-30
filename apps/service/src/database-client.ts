import type { SourceState, SourceWrite } from './sources/state.js';
import type { ContractReply } from '@accomplice/contract';
import type { MutationRequest } from './actions.js';
import type { JobEvent } from '@accomplice/jobs';
import { Worker } from 'node:worker_threads';
import type {
  ActionIdentity,
  ConfigRecord,
  ConfigResult,
  SecretGarbage,
  SecretLocation,
  SecretPreparation,
  StoredAction,
} from '@accomplice/store';
import type {
  DatabaseFacade,
  DatabaseStartup,
  Operation,
  Request,
  Response,
  SecretActivation,
  SecretDatabase,
  SourceDatabase,
} from './database-protocol.js';

type Result = Extract<Response, { type: 'result' }>['value'];

export class StorageUnavailable extends Error {}

export class DatabaseWorker
  implements DatabaseFacade, SecretDatabase, SourceDatabase
{
  readonly #thread: Worker;
  readonly #exited: Promise<number>;
  readonly ready: Promise<
    'registry' | 'database' | 'migration' | 'recovery' | 'worker' | undefined
  >;
  readonly #pending = new Map<
    number,
    (response?: Result, internal?: boolean) => void
  >();
  #closing = false;
  #failed = false;
  #nextId = 0;

  constructor(
    startup: DatabaseStartup,
    onUnexpectedExit: () => void,
    onJobEvent?: (event: JobEvent) => void,
    live?: { wake(): void; writerWait(ms: number): void; gateTimeout(): void },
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
          case 'head':
            live?.wake();
            break;
          case 'writer_wait':
            live?.writerWait(response.ms);
            break;
          case 'gate_timeout':
            live?.gateTimeout();
            break;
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
          case 'internal_error':
          case 'storage_unavailable':
            this.#pending.get(response.id)?.(
              response.type === 'result' ? response.value : undefined,
              response.type === 'internal_error',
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
      this.#pending.set(id, (response, internal) => {
        if (internal) reject(new Error('Invalid worker result'));
        else if (response === undefined) reject(new StorageUnavailable());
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
  async mutate(mutation: MutationRequest): Promise<ContractReply> {
    return (await this.#call({ op: 'mutate', mutation })) as ContractReply;
  }

  async locateSecret(name: string) {
    return (await this.#call({ op: 'locate_secret', name })) as SecretLocation;
  }
  async prepareSecret(action: ActionIdentity, needsSlot: boolean) {
    return (await this.#call({
      op: 'prepare_secret',
      action,
      needsSlot,
    })) as SecretPreparation;
  }
  async activateSecret(activation: SecretActivation) {
    return (await this.#call({
      op: 'activate_secret',
      activation,
    })) as ContractReply;
  }
  async secretGarbage(kind: SecretGarbage, after: string) {
    return (await this.#call({ op: 'secret_garbage', kind, after })) as
      string | null;
  }
  async finishSecretCleanup(kind: SecretGarbage, key: string) {
    await this.#call({ op: 'finish_secret_cleanup', kind, key });
  }

  async slackState(now: number) {
    return (await this.#call({ op: 'slack_state', now })) as SourceState | null;
  }
  async lookupSourceAction(action: ActionIdentity) {
    return (await this.#call({ op: 'source_lookup', action })) as StoredAction;
  }
  async reserveSecretPair() {
    return (await this.#call({ op: 'source_reserve_pair' })) as [
      string,
      string,
    ];
  }
  async commitSource(write: SourceWrite) {
    return (await this.#call({ op: 'source_commit', write })) as ContractReply;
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
