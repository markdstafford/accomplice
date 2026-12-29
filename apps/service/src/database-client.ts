import type { PublicationDiagnostic } from './live/permit-telemetry.js';
import type { ViewPatch } from '@accomplice/contract';
import {
  conversationNow,
  type ConversationReservation,
} from './conversation-reservation.js';
import type { ConversationSelector } from '@accomplice/contract';
import type {
  ConversationFixture,
  ConversationRead,
  CoveredAction,
  CoveredOffer,
  CoveredRelease,
  CoveredRequest,
} from './database-protocol.js';
import type { ParticipantDatabase } from './participant-http.js';
import type {
  BeginCall,
  CallRequest,
  DispatchIdentity,
  CallObservation,
  CallPort,
} from './ai-jobs.js';
import type {
  AiCommit,
  AiEditRequest,
  AiPrepared,
  AiRead,
  BindingObservation,
  FinishedSignIn,
} from './ai-writer.js';
import type { SourceState, SourceWrite } from './sources/state.js';
import type { ContractReply } from '@accomplice/contract';
import type { MutationRequest } from './actions.js';
import type { JobEvent } from '@accomplice/jobs';
import type {
  SlackHistoryEvent,
  LiveCommand,
  LiveResult,
  SlackReadTransport,
} from '@accomplice/source-slack';
import type { OriginalsRequest, OriginalsResult } from '@accomplice/sources';
import {
  serveSlackHistory,
  type PictureFixture,
} from './sources/history-transport.js';
import { Worker, MessageChannel } from 'node:worker_threads';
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
  AiDatabase,
  DatabaseStartup,
  Operation,
  Request,
  RebuildTrace,
  Response,
  SecretActivation,
  SecretDatabase,
  SlackTestFault,
  SourceDatabase,
} from './database-protocol.js';

import type { ModelList } from '@accomplice/ai';
import type { ConnectionObservation } from './ai-broker.js';
import type { SetupRequest } from './onboarding.js';

type Result = Extract<Response, { type: 'result' }>['value'];

export class StorageUnavailable extends Error {}

type ReservedSlot<T> = {
  queue: (() => void)[];
  offer?: { id: number; receive(read: T): void } | undefined;
};

export class DatabaseWorker
  implements
    DatabaseFacade,
    SecretDatabase,
    AiDatabase,
    SourceDatabase,
    ParticipantDatabase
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
  readonly #conversationSlot: ReservedSlot<ConversationRead> = { queue: [] };
  readonly #coveredSlot: ReservedSlot<CoveredOffer> = { queue: [] };
  readonly #reservationStop = new AbortController();
  #closing = false;
  #failed = false;
  #nextId = 0;
  #broker: CallPort | undefined;
  #connectionsChanged: (() => void) | undefined;
  readonly #calls = new Map<string, AbortController>();
  readonly #brokerReady: Promise<void>;
  #brokerSettle!: () => void;

  constructor(
    startup: DatabaseStartup,
    onUnexpectedExit: () => void,
    onJobEvent?: (event: JobEvent) => void,
    live?: {
      wake(): void;
      writerWait(ms: number): void;
      gateTimeout(event: PublicationDiagnostic): void;
      gateDiagnostic?(event: PublicationDiagnostic): void;
    },
    history?: SlackReadTransport,
    onHistoryEvent?: (event: SlackHistoryEvent) => void,
    onRebuildTrace?: (trace: RebuildTrace) => void,
    installed?: true,
    pictures?: PictureFixture,
  ) {
    const channel = history ? new MessageChannel() : undefined;
    const pictureFixture =
      startup.composition === 'development' ? pictures : undefined;
    if (channel && history)
      serveSlackHistory(channel.port1, history, pictureFixture);
    this.#brokerReady = new Promise<void>((resolve) => {
      this.#brokerSettle = resolve;
    });
    this.#thread = new Worker(
      new URL('./database-worker.js', import.meta.url),
      {
        workerData: {
          ...startup,
          ...(pictureFixture && { slackPictureFixture: true }),
          ...(channel ? { slackHistoryPort: channel.port2 } : {}),
        },
        transferList: channel ? [channel.port2] : [],
        ...(installed && { execArgv: ['--no-global-search-paths'] }),
      },
    );
    let signalExit: (code: number) => void;
    this.#exited = new Promise((resolve) => {
      signalExit = resolve;
    });
    this.ready = new Promise((resolve) => {
      let initialized = false;
      this.#thread.on('message', (response: Response) => {
        switch (response.type) {
          case 'ai_call':
            this.#brokerCall(response.request);
            break;
          case 'ai_connections':
            this.#connectionsChanged?.();
            break;
          case 'ai_cancel':
            this.#calls.get(response.callId)?.abort();
            break;
          case 'head':
            live?.wake();
            break;
          case 'writer_wait':
            live?.writerWait(response.ms);
            break;
          case 'rebuild_trace':
            onRebuildTrace?.(response.trace);
            break;
          case 'gate_timeout':
            live?.gateTimeout(response.event);
            break;
          case 'gate_diagnostic':
            live?.gateDiagnostic?.(response.event);
            break;
          case 'slack_history_event':
            try {
              onHistoryEvent?.(response.event);
            } catch {
              /* Diagnostic only. */
            }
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
          case 'conversation_offer':
            if (this.#conversationSlot.offer?.id === response.id)
              this.#conversationSlot.offer.receive(response.read);
            break;
          case 'covered_offer':
            if (this.#coveredSlot.offer?.id === response.id)
              this.#coveredSlot.offer.receive(response.read);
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
        this.#reservationStop.abort();
        channel?.port1.close();
        this.#brokerSettle();
        for (const call of this.#calls.values()) call.abort();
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

  attachBroker(broker: CallPort, connectionsChanged?: () => void) {
    if (this.#broker) throw new Error('AI broker already configured');
    this.#broker = broker;
    this.#connectionsChanged = connectionsChanged;
    this.#brokerSettle();
  }
  startEmbeddings(): void {
    if (!this.#closing && !this.#failed) this.#post({ startEmbeddings: true });
  }
  #brokerCall(request: CallRequest) {
    const abort = new AbortController();
    this.#calls.set(request.id, abort);
    void (async () => {
      await this.#brokerReady;
      const result = await (!abort.signal.aborted && this.#broker
        ? this.#broker(request, abort.signal).catch(
            () => ({ status: 'stopped' }) as const,
          )
        : ({ status: 'stopped' } as const));
      this.#calls.delete(request.id);
      if (!this.#failed) this.#post({ callId: request.id, callResult: result });
    })().catch(() => {});
  }
  async setupRequest(request: SetupRequest) {
    return (await this.#call({
      op: 'setup_request',
      request,
    })) as ContractReply;
  }
  async aiInspect(request: DispatchIdentity) {
    return (await this.#call({ op: 'ai_inspect', request })) as CallObservation;
  }
  async aiBegin(request: BeginCall) {
    return (await this.#call({ op: 'ai_begin', request })) as CallObservation;
  }
  async aiRead(read: AiRead) {
    return (await this.#call({ op: 'ai_read', read })) as ContractReply;
  }
  async aiPrepare(request: AiEditRequest) {
    return (await this.#call({ op: 'ai_prepare', request })) as AiPrepared;
  }
  async aiCommit(commit: AiCommit) {
    return (await this.#call({ op: 'ai_commit', commit })) as ContractReply;
  }
  async aiObserveCredential(observation: BindingObservation) {
    await this.#call({ op: 'ai_observe_credential', observation });
  }
  async aiFinishSignIn(result: FinishedSignIn) {
    await this.#call({ op: 'ai_finish_sign_in', result });
  }
  async aiSaveModelList(list: ModelList) {
    await this.#call({ op: 'ai_save_model_list', list });
  }
  async aiObserveConnection(seen: ConnectionObservation) {
    await this.#call({ op: 'ai_observe_connection', seen });
  }
  /** State of the owner, independent of how much work is in its mailbox. */
  get running() {
    return !this.#closing && !this.#failed;
  }
  async probe() {
    return (await this.#call({ op: 'probe' })) === true;
  }
  async list(namespace: string) {
    return (await this.#call({ op: 'list', namespace })) as ConfigResult<
      ConfigRecord[]
    >;
  }
  async patchView(
    identity: MutationRequest['identity'],
    viewId: string,
    patch: ViewPatch,
  ) {
    return (await this.#call({
      op: 'view_patch',
      identity,
      viewId,
      patch,
    })) as ContractReply;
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

  async slackLive(command: LiveCommand): Promise<LiveResult> {
    return (await this.#call({ op: 'slack_live', command })) as LiveResult;
  }

  /** Test-only IPC, enabled explicitly in emitted-worker fixture startup. */
  async setSlackTestFault(fault: SlackTestFault, enabled: boolean) {
    await this.#call({ op: 'slack_test_fault', fault, enabled });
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

  async advanceConversationFixtureClock(
    ms: number,
    reconciliationOnly = false,
  ): Promise<void> {
    await this.#call({
      op: 'conversation_clock',
      ms,
      ...(reconciliationOnly && { reconciliationOnly }),
    });
  }

  async conversationFixture(
    command: ConversationFixture,
  ): Promise<string | string[] | null> {
    return (await this.#call({ op: 'conversation_fixture', command })) as
      string | string[] | null;
  }

  async conversation(
    address: string,
    selector: ConversationSelector,
    reservation: ConversationReservation,
    last: boolean,
    requestSignal: AbortSignal,
  ): Promise<ConversationRead | null> {
    return this.#reserved(
      this.#conversationSlot,
      reservation,
      requestSignal,
      () => ({
        op: 'conversation_read',
        address,
        selector,
        reservation: reservation.buffer,
        last,
      }),
    );
  }

  covered(
    input: CoveredRequest,
    reservation: ConversationReservation,
    last: boolean,
    signal: AbortSignal,
    previous?: CoveredAction,
  ) {
    const release = Promise.withResolvers<CoveredRelease | undefined>();
    const offer = this.#reserved(
      this.#coveredSlot,
      reservation,
      signal,
      () => ({
        op: 'covered_read',
        input,
        postedAt: conversationNow(),
        reservation: reservation.buffer,
        last,
        ...(previous && { action: previous }),
      }),
      (result) => release.resolve(result as CoveredRelease | undefined),
    );
    return { offer, released: release.promise };
  }

  async #reserved<T>(
    slot: ReservedSlot<T>,
    reservation: ConversationReservation,
    requestSignal: AbortSignal,
    operation: () => Operation,
    released?: (result?: Result) => void,
  ): Promise<T | null> {
    const signal = AbortSignal.any([
      requestSignal,
      this.#reservationStop.signal,
    ]);
    if (this.#closing || this.#failed || signal.aborted) {
      reservation.cancel();
      released?.();
      throw new StorageUnavailable();
    }
    return new Promise((resolve, reject) => {
      const abort = () => {
        reservation.cancel();
        const index = slot.queue.indexOf(dispatch);
        if (index !== -1) {
          slot.queue.splice(index, 1);
          released?.();
        }
        reject(new StorageUnavailable());
      };
      const dispatch = () => {
        const id = ++this.#nextId;
        // Do not dispatch another turn until the writer acknowledges release,
        // even if HTTP has cancelled or already received this attempt's offer.
        slot.offer = {
          id,
          receive(read) {
            if (!signal.aborted) resolve(read);
          },
        };
        const finish = (response?: Result, internal?: boolean) => {
          slot.offer = undefined;
          signal.removeEventListener('abort', abort);
          released?.(response);
          if (internal) reject(new Error('Invalid worker result'));
          else if (response === undefined) reject(new StorageUnavailable());
          else resolve(null);
          if (!this.#closing && !this.#failed) slot.queue.shift()?.();
        };
        this.#pending.set(id, finish);
        try {
          this.#post({ id, operation: operation() });
        } catch {
          reservation.cancel();
          this.#pending.delete(id);
          finish();
        }
      };
      signal.addEventListener('abort', abort, { once: true });
      if (slot.offer) slot.queue.push(dispatch);
      else dispatch();
    });
  }

  async participantRequest(
    input: Parameters<ParticipantDatabase['participantRequest']>[0],
  ) {
    return (await this.#call(input)) as ContractReply;
  }

  async fetchSlackOriginals(
    request: OriginalsRequest,
  ): Promise<OriginalsResult> {
    return (await this.#call({
      op: 'slack_originals',
      request,
    })) as OriginalsResult;
  }

  async close(): Promise<void> {
    if (!this.#closing && !this.#failed) {
      this.#closing = true;
      this.#reservationStop.abort();
      this.#brokerSettle();
      for (const call of this.#calls.values()) call.abort();
      this.#post({ close: true });
    }
    if ((await this.#exited) !== 0)
      throw new Error('Database worker failed to close');
  }
}
