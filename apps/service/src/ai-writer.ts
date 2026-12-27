import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
  applyEdit,
  blockedCheck,
  ConfigError,
  connectionById,
  connectionForEndpoint,
  planEdit,
  readConfiguration,
  readinessChange,
  readUsage,
  recoverAi,
  sameDestination,
  snapshot,
  observeCredentialPresence,
  type CredentialPresence,
  type CheckResult,
  type CheckRequest,
  type Edit,
  type Read,
  type ReadinessKey,
  type UsageQuery,
} from '@accomplice/ai';
import {
  routes,
  validateReply,
  type ContractReply,
  type OperationId,
} from '@accomplice/contract';
import {
  executeAction,
  lookupAction,
  type ActionIdentity,
  type ReadDatabase,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type SecretMetadata,
} from '@accomplice/store';
import type { Jobs } from '@accomplice/jobs';
import { errorReply } from './actions.js';
import type { AiRuntime } from './ai-runtime.js';

export type AiEditRequest = {
  action: ActionIdentity;
  edit: Edit;
  nonce: string;
  at: number;
};
export type AiPrepared =
  { reply: ContractReply } | { stamp: string; checks: CheckRequest[] };
export type AiCommit = {
  request: AiEditRequest;
  stamp: string;
  slot: string | null;
  results: CheckResult[];
};
export type AiRead =
  | Read
  | { kind: 'storage-gates' }
  | ({ kind: 'usage' } & UsageQuery)
  | { kind: 'embeddings-status' };
export type BindingObservation = {
  id: string;
  version: number;
  presence: CredentialPresence;
};

const stamp = (value: string) =>
  createHash('sha256').update(value).digest('hex');
/** Wake work that waited for a step to become usable. */
export const unblockCheck =
  (jobs: Jobs) => (tx: DatabaseTransaction) => (key: ReadinessKey) => {
    // Search follows its own model file, not a language choice.
    if (key !== 'embedding') jobs.unblock(tx, blockedCheck(key));
  };

export class AiWriter {
  readonly unblock: ReturnType<typeof unblockCheck>;
  constructor(
    readonly database: ApplicationDatabase,
    readonly metadata: SecretMetadata,
    readonly jobs: Jobs,
    private readonly embeddingsStatus: (db: ReadDatabase) => unknown,
    private readonly readinessChanged?: (tx: DatabaseTransaction) => void,
    private readonly runtime?: AiRuntime,
  ) {
    this.unblock = unblockCheck(jobs);
    database.changeLog.registerKind('ai.readiness.changed', readinessChange);
    database.changeLog.registerKind('embedding-space.changed', {
      spaceId: 'id',
      status: ['serving', 'building', 'discarded', 'retired'],
    });
    database.transaction((tx) => {
      recoverAi(tx, Date.now(), this.unblock(tx));
      this.readinessChanged?.(tx);
    });
  }
  observeCredential({ id, version, presence }: BindingObservation) {
    this.database.transaction((tx) => {
      observeCredentialPresence(
        tx,
        id,
        version,
        presence,
        Date.now(),
        this.unblock(tx),
      );
      this.readinessChanged?.(tx);
    });
  }
  read(read: AiRead): ContractReply {
    try {
      if (read.kind === 'storage-gates')
        return { status: 200, body: this.runtime?.storageDestinations() ?? [] };
      return {
        status: 200,
        body: this.database.readCommitted((db) =>
          read.kind === 'embeddings-status'
            ? this.embeddingsStatus(db)
            : read.kind === 'usage'
              ? readUsage(db, read)
              : readConfiguration(
                  db,
                  read,
                  (id) => {
                    const connection = connectionForEndpoint(db, id);
                    return (
                      connection && this.runtime?.storageSince(connection.id)
                    );
                  },
                  (id) =>
                    !!db.get(sql`
                      SELECT 1 FROM ai_endpoint_runtime e
                      JOIN ai_connections c ON c.endpoint_id = e.endpoint_id
                      JOIN ai_check_retry r ON r.destination = c.id
                      WHERE e.endpoint_id = ${id} AND e.state = 'ready'
                        AND e.recovered_at_ms IS NOT NULL AND r.binding = e.binding
                        AND r.state IN ('waiting', 'released')
                        AND (r.changed_at <= e.recovered_at_ms OR r.batch = 1)
                      LIMIT 1
                    `),
                ),
        ),
      };
    } catch (error) {
      return this.#configurationError(error);
    }
  }

  #configurationError(error: unknown): ContractReply {
    if (error instanceof ConfigError) return errorReply(error.code);
    throw error;
  }
  prepare(request: AiEditRequest): AiPrepared {
    try {
      return this.database.readCommitted((db) => {
        const previous = lookupAction(
          db,
          request.action,
          this.metadata.installationReceipts.active,
        );
        if (previous.state === 'conflict')
          return { reply: errorReply('idempotency_key_reused') };
        if (previous.state === 'replay') return { reply: previous.reply };
        const plan = planEdit(db, request.edit, request.nonce, request.at);
        return { stamp: stamp(plan.stamp), checks: plan.checks };
      });
    } catch (error) {
      return { reply: this.#configurationError(error) };
    }
  }
  commit({ request, stamp: expected, slot, results }: AiCommit): ContractReply {
    const { action, edit, nonce, at } = request;
    const staged = edit.kind === 'credential' && edit.stage;
    if (staged !== (slot !== null)) throw new Error('Invalid AI activation');
    try {
      return (
        executeAction(
          this.database,
          action,
          Date.now,
          (tx) => {
            const plan = planEdit(tx.db, edit, nonce, at);
            if (stamp(plan.stamp) !== expected)
              throw new ConfigError('ai_edit_conflict');
            if (staged)
              this.metadata.bind(tx, plan.credential!.secretRef, slot);
            const before = snapshot(tx.db);
            const choices = this.runtime?.choices(tx.db);
            const body = applyEdit(
              tx,
              plan,
              results,
              nonce,
              at,
              this.unblock(tx),
            );
            const after = snapshot(tx.db);
            if (plan.endpoint) {
              const previous = before.endpoints.find(
                (row) => row.id === plan.endpoint?.id,
              );
              this.runtime?.configurationChanged(
                tx,
                plan.endpoint,
                after.credentials.find(
                  (row) => row.id === plan.endpoint?.credentialId,
                ),
                !!previous && sameDestination(previous, plan.endpoint),
              );
            }
            if (edit.kind === 'credential' && plan.credential)
              for (const endpoint of after.endpoints)
                if (endpoint.credentialId === plan.credential.id)
                  this.runtime?.configurationChanged(
                    tx,
                    endpoint,
                    plan.credential,
                    !edit.stage,
                  );
            if (edit.kind === 'disconnect') {
              const endpoint = connectionById(tx.db, edit.id)?.endpointId;
              if (endpoint) this.runtime?.disconnected(tx, endpoint);
            }
            if (choices) this.runtime?.choicesChanged(tx, choices);
            this.readinessChanged?.(tx);
            const created = [
              'createAiCredential',
              'createAiEndpoint',
              'createAiProfile',
            ].includes(action.route);
            return { status: created ? 201 : 200, body };
          },
          (reply) => validateReply(routes[action.route as OperationId], reply),
          staged
            ? this.metadata.secretReceipts
            : this.metadata.installationReceipts,
        ) ?? errorReply('idempotency_key_reused')
      );
    } catch (error) {
      return this.#configurationError(error);
    }
  }
}
