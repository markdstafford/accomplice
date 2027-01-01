import type { PublicationDiagnostic } from './live/permit-telemetry.js';
import type { VectorFixture } from './vector-fixture.js';
import type { ViewPatch } from '@accomplice/contract';
import type { AttentionCommand } from '@accomplice/attention';
import type { TopicRequest } from './topics-writer.js';
import type { ConversationSelector } from '@accomplice/contract';
import type {
  LiveCommand,
  LiveResult,
  SlackHistoryEvent,
} from '@accomplice/source-slack';
import type { ParticipantAction } from './participant-http.js';
import type { MessagePort } from 'node:worker_threads';
import type {
  accountInput,
  activityInput,
  workItemInput,
  evidenceInput,
  messageInput,
  OriginalsRequest,
  OriginalsResult,
  placeAccessInput,
  placeInput,
} from '@accomplice/sources';
import type { z } from 'zod';
import type {
  BeginCall,
  CallRequest,
  DispatchIdentity,
  CallObservation,
  CallResult,
} from './ai-jobs.js';
import type { ModelList } from '@accomplice/ai';
import type { ConnectionObservation } from './ai-broker.js';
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
import type { RebuildWrite } from '@accomplice/conversations';
import type { JobFixture } from './job-fixture.js';
import type {
  ActionIdentity,
  ConfigRecord,
  ConfigResult,
  SecretGarbage,
  SecretLocation,
  SecretPreparation,
  StoredAction,
} from '@accomplice/store';
import type { Composition } from './namespaces.js';

import type { ProfileRequest } from './profile-writer.js';
import type { SetupRequest } from './onboarding.js';

export interface DatabaseFacade {
  setupRequest?(request: SetupRequest): Promise<ContractReply>;
  probe(): Promise<boolean>;
  list(namespace: string): Promise<ConfigResult<ConfigRecord[]>>;
  mutate(request: MutationRequest): Promise<ContractReply>;
}

export type AttentionReadRequest =
  | { kind: 'policy' }
  | { kind: 'todo' }
  | { kind: 'detail'; itemId: string; extended?: boolean }
  | { kind: 'action'; identity: ActionIdentity; command: AttentionCommand };
export type CoveredRequest =
  | { family: 'attention'; request: AttentionReadRequest }
  | { family: 'topics'; request: TopicRequest; at: number }
  | { family: 'profile'; request: ProfileRequest };

export type CoveredOffer = {
  status: number;
  gate?: Pick<
    typeof import('@accomplice/sources').slackLiveState.$inferSelect,
    'held' | 'opening' | 'confirmed' | 'confirmedMono'
  >;
} & (
  | { body?: Uint8Array<ArrayBuffer>; page?: never }
  | { body?: never; page: Record<string, unknown> & { nextCursor: string } }
);

/** Successful attention bodies stay on the writer, even after their offer expires. */
export type CoveredAction =
  { kind: 'receipt' } | { kind: 'outcome'; reply: ContractReply };

export type CoveredRelease = {
  failed?: true;
  action?: CoveredAction;
  timings: {
    start: number;
    postedAt?: number;
    permitMs?: number;
    settled: number;
    sealed: number;
    encoded: number;
    offered: number;
    released: number;
  };
};

export interface ConversationRead {
  status: 200 | 404;
  body: Uint8Array<ArrayBuffer>;
  timings: {
    start: number;
    transactionMs: number;
    projectionMs: number;
    sealMs: number;
    encodingMs: number;
    handoffStart: number;
    seedMs: number;
    replayBacklogMs: number;
    sourceCommitAt: number | null;
    checkingStoredAt?: number;
  };
}

export interface AiDatabase {
  aiRead(read: AiRead): Promise<ContractReply>;
  aiPrepare(request: AiEditRequest): Promise<AiPrepared>;
  aiCommit(commit: AiCommit): Promise<ContractReply>;
  aiObserveCredential(observation: BindingObservation): Promise<void>;
  aiFinishSignIn(result: FinishedSignIn): Promise<void>;
  aiSaveModelList(list: ModelList): Promise<void>;
  aiObserveConnection(seen: ConnectionObservation): Promise<void>;
}

export interface SecretActivation {
  action: ActionIdentity;
  name: string;
  slot: string | null;
}

export interface SecretDatabase {
  locateSecret(name: string): Promise<SecretLocation>;
  prepareSecret(
    action: ActionIdentity,
    needsSlot: boolean,
  ): Promise<SecretPreparation>;
  activateSecret(input: SecretActivation): Promise<ContractReply>;
  secretGarbage(kind: SecretGarbage, after: string): Promise<string | null>;
  finishSecretCleanup(kind: SecretGarbage, key: string): Promise<void>;
}

export interface SourceDatabase {
  slackState(now: number): Promise<SourceState | null>;
  lookupSourceAction(action: ActionIdentity): Promise<StoredAction>;
  reserveSecretPair(): Promise<[string, string]>;
  commitSource(write: SourceWrite): Promise<ContractReply>;
}

export interface DatabaseStartup {
  filename: string;
  throughMigration?: number;
  checkpointOnClose?: boolean;
  slackHistoryPort?: MessagePort;
  slackPictureFixture?: true;
  slackLive?: { overlap?: number; testFaults?: true };
  /** Composition-only acceleration for synthetic emitted-worker tests. */
  slackHistoryTestSpeed?: number;
  conversationFixtureClock?: true;
  /** Development-only work clock; Socket Mode still uses real wall and monotonic time. */
  reconciliationFixtureStart?: number;
  conversationFixture?: true | 'pause-seed-after-first-place';
  tracePrefixRebuild?: true;
  syntheticParticipantDirectory?: true;
  composition: Composition;
  jobFixture?: JobFixture;
  aiFixtureCount?: number;
  /** Development only: made-up vectors in place of the local model. */
  vectorFixture?: VectorFixture;
  jobInventoryFixture?: true;
  scratch?: boolean;
  memorySecretBoot?: string;
  receiptRetentionMs?: number;
  /** Only the real service entrypoint enables managed model network access. */
  downloadLocalModel?: true;
  publicationGate?: SharedArrayBuffer;
  publicationTelemetry?: SharedArrayBuffer;
}

export type ConversationFixture =
  | { kind: 'address'; messageId: string }
  | { kind: 'quiet-author-withdrawal'; accountId: string }
  | {
      kind: 'quiet-profile-access';
      target: 'place' | 'account';
      id: string;
      visible: boolean;
    }
  /** Arm a hold at the next qualified terminal publication, or release it. */
  | { kind: 'rebuild-reconcile'; held: boolean }
  | { kind: 'view-reconcile'; held: boolean }
  | { kind: 'judge-attention'; address: string }
  | { kind: 'topic-gate'; held: boolean }
  | { kind: 'topic-binding'; viewer: string }
  | { kind: 'topic-signals'; address: string }
  | { kind: 'topic-scan'; history: boolean }
  | { kind: 'topic-retry'; address: string }
  | {
      kind: 'grouping-inputs';
      historyPage?: true;
      accounts?: z.input<typeof accountInput>[];
      access?: z.input<typeof placeAccessInput>[];
      accountAccess?: { id: string; visible: boolean; sequence: number }[];
      places?: z.input<typeof placeInput>[];
      messages?: (z.input<typeof messageInput> & {
        /** Explicit synthetic normalization; absent means a legacy-only fixture. */
        normalizedMarkdown?: string;
      })[];
      workItems?: z.input<typeof workItemInput>[];
      activities?: z.input<typeof activityInput>[];
      evidence?: z.input<typeof evidenceInput>[];
      reactions?: {
        message: { sourceId: string; identifier: string };
        name: string;
        user: string;
        revision: string;
        sequence: number;
        present: boolean;
      }[];
    }
  | { kind: 'after-outcome'; conversationId: string; messages: string[] }
  | { kind: 'merge'; left: string; right: string; proof: string }
  | {
      kind: 'split';
      conversationId: string;
      messages: string[];
      proof: string;
    };

export type SlackTestFault =
  'intake-commit' | 'gap-disposition' | 'locale-receipt' | 'locale-pending';

export type Operation =
  | {
      op: 'covered_read';
      reservation: SharedArrayBuffer;
      last: boolean;
      postedAt: number;
      input: CoveredRequest;
      action?: CoveredAction;
    }
  | { op: 'setup_request'; request: SetupRequest }
  | { op: 'slack_live'; command: LiveCommand }
  | { op: 'slack_test_fault'; fault: SlackTestFault; enabled: boolean }
  | { op: 'conversation_clock'; ms: number; reconciliationOnly?: boolean }
  | {
      op: 'conversation_read';
      reservation: SharedArrayBuffer;
      last: boolean;
      address: string;
      selector?: ConversationSelector;
    }
  | { op: 'conversation_fixture'; command: ConversationFixture }
  | { op: 'participant_list'; after: string; limit: number }
  | { op: 'participant_detail'; id: string }
  | {
      op: 'participant_mutate';
      action: ActionIdentity;
      input: ParticipantAction;
      now: number;
    }
  | { op: 'slack_originals'; request: OriginalsRequest }
  | { op: 'ai_inspect'; request: DispatchIdentity }
  | { op: 'ai_begin'; request: BeginCall }
  | { op: 'ai_read'; read: AiRead }
  | { op: 'ai_prepare'; request: AiEditRequest }
  | { op: 'ai_commit'; commit: AiCommit }
  | { op: 'ai_observe_credential'; observation: BindingObservation }
  | { op: 'ai_finish_sign_in'; result: FinishedSignIn }
  | { op: 'ai_save_model_list'; list: ModelList }
  | { op: 'ai_observe_connection'; seen: ConnectionObservation }
  | { op: 'slack_state'; now: number }
  | { op: 'source_lookup'; action: ActionIdentity }
  | { op: 'source_reserve_pair' }
  | { op: 'source_commit'; write: SourceWrite }
  | { op: 'probe' }
  | { op: 'list'; namespace: string }
  | {
      op: 'view_patch';
      identity: ActionIdentity;
      viewId: string;
      patch: ViewPatch;
    }
  | { op: 'mutate'; mutation: MutationRequest }
  | { op: 'locate_secret'; name: string }
  | { op: 'prepare_secret'; action: ActionIdentity; needsSlot: boolean }
  | { op: 'activate_secret'; activation: SecretActivation }
  | { op: 'secret_garbage'; kind: SecretGarbage; after: string }
  | { op: 'finish_secret_cleanup'; kind: SecretGarbage; key: string };

export type Request =
  | { id: number; operation: Operation }
  | { close: true }
  | { startEmbeddings: true }
  | { callId: string; callResult: CallResult };

export type RebuildTrace =
  | { kind: 'tag'; tag: RebuildWrite }
  | {
      kind: 'hold';
      tag: RebuildWrite;
      acquired: number;
      released: number;
      head?: number;
    }
  | { kind: 'settled'; acquired: number; released: number; head: number };

export type Response =
  | { type: 'ready' }
  | { type: 'conversation_offer'; id: number; read: ConversationRead }
  | { type: 'covered_offer'; id: number; read: CoveredOffer }
  | { type: 'ai_call'; request: CallRequest }
  | { type: 'ai_cancel'; callId: string }
  /** A signed-in connection has a new time to be looked at. */
  | { type: 'ai_connections' }
  | { type: 'head' }
  | { type: 'writer_wait'; ms: number }
  | { type: 'rebuild_trace'; trace: RebuildTrace }
  | { type: 'gate_timeout' | 'gate_diagnostic'; event: PublicationDiagnostic }
  | { type: 'job_event'; event: JobEvent }
  | { type: 'slack_history_event'; event: SlackHistoryEvent }
  | {
      type: 'startup_failed';
      stage: 'registry' | 'database' | 'migration' | 'recovery';
    }
  | { type: 'storage_unavailable' | 'internal_error'; id: number }
  | {
      type: 'result';
      id: number;
      value:
        | OriginalsResult
        | LiveResult
        | boolean
        | ConfigResult<ConfigRecord[]>
        | ContractReply
        | CoveredRelease
        | string[]
        | SecretLocation
        | SourceState
        | StoredAction
        | [string, string]
        | SecretPreparation
        | AiPrepared
        | CallObservation
        | string
        | null;
    };
