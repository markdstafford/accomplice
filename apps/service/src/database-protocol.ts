import type { ContractReply } from '@accomplice/contract';
import type { MutationRequest } from './actions.js';
import type { JobEvent } from '@accomplice/jobs';
import type { JobFixture } from './job-fixture.js';
import type {
  ActionIdentity,
  ConfigRecord,
  ConfigResult,
  SecretGarbage,
  SecretLocation,
  SecretPreparation,
} from '@accomplice/store';
import type { Composition } from './namespaces.js';

export interface DatabaseFacade {
  probe(): Promise<boolean>;
  list(namespace: string): Promise<ConfigResult<ConfigRecord[]>>;
  mutate(request: MutationRequest): Promise<ContractReply>;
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

export interface DatabaseStartup {
  filename: string;
  composition: Composition;
  jobFixture?: JobFixture;
  scratch?: boolean;
  memorySecretBoot?: string;
  receiptRetentionMs?: number;
  publicationGate?: SharedArrayBuffer;
}

export type Operation =
  | { op: 'probe' }
  | { op: 'list'; namespace: string }
  | { op: 'mutate'; mutation: MutationRequest }
  | { op: 'locate_secret'; name: string }
  | { op: 'prepare_secret'; action: ActionIdentity; needsSlot: boolean }
  | { op: 'activate_secret'; activation: SecretActivation }
  | { op: 'secret_garbage'; kind: SecretGarbage; after: string }
  | { op: 'finish_secret_cleanup'; kind: SecretGarbage; key: string };

export type Request = { id: number; operation: Operation } | { close: true };

export type Response =
  | { type: 'ready' }
  | { type: 'head' }
  | { type: 'writer_wait'; ms: number }
  | { type: 'gate_timeout' }
  | { type: 'job_event'; event: JobEvent }
  | {
      type: 'startup_failed';
      stage: 'registry' | 'database' | 'migration' | 'recovery';
    }
  | { type: 'storage_unavailable' | 'internal_error'; id: number }
  | {
      type: 'result';
      id: number;
      value:
        | boolean
        | ConfigResult<ConfigRecord[]>
        | ContractReply
        | SecretLocation
        | SecretPreparation
        | string
        | null;
    };
