import { sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
  applyEdit,
  blockedCheck,
  finishSignIn,
  ConfigError,
  planEdit,
  readConfiguration,
  notifyReadiness,
  readinessChange,
  readinessState,
  readUsage,
  recoverAi,
  saveModelList,
  stagesKey,
  observeCredentialPresence,
  type CredentialPresence,
  type CheckResult,
  type Edit,
  type EditPlan,
  type Read,
  type ReadinessKey,
  type ModelList,
  type SessionObservation,
  type SignInResult,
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
import type { ConnectionObservation } from './ai-broker.js';
import { dailyCheckStatus } from './ai-daily-limit.js';
import type { AiRuntime } from './ai-runtime.js';

export type AiEditRequest = {
  action: ActionIdentity;
  edit: Edit;
  nonce: string;
  at: number;
};
export type AiPrepared =
  | { reply: ContractReply }
  | ({ stamp: string } & Pick<EditPlan, 'checks' | 'session'>);
export type AiCommit = {
  request: AiEditRequest;
  stamp: string;
  slot: string | null;
  results: CheckResult[];
  /** What a look at the account found, for an edit that asked for one. */
  observed?: SessionObservation;
};
export type AiRead =
  | Read
  | { kind: 'storage-gates' }
  | ({ kind: 'usage' } & UsageQuery)
  | { kind: 'embeddings-status' };
/** How an attempt to sign in ended. */
export type FinishedSignIn = {
  id: string;
  attempt: string;
  value: SignInResult;
};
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
  /** A signed-in account was looked at outside an edit. */
  observeConnection(seen: ConnectionObservation) {
    this.database.transaction((tx) => {
      const before = readinessState(tx.db);
      this.runtime?.observed(tx, seen);
      notifyReadiness(tx, before, this.unblock(tx));
      this.readinessChanged?.(tx);
    });
  }
  finishSignIn({ id, attempt, value }: FinishedSignIn) {
    this.database.transaction((tx) => {
      const before = readinessState(tx.db);
      const write = () => finishSignIn(tx.db, id, attempt, value, Date.now());
      if (this.runtime) this.runtime.edit(tx, write);
      else write();
      notifyReadiness(tx, before, this.unblock(tx));
      this.readinessChanged?.(tx);
    });
  }
  saveModelList(list: ModelList) {
    this.database.transaction((tx) => {
      saveModelList(tx, list, Date.now(), this.unblock(tx));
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
        body: this.database.readCommitted((db) => {
          if (read.kind === 'embeddings-status')
            return this.embeddingsStatus(db);
          if (read.kind === 'usage') return readUsage(db, read);
          const body = readConfiguration(
            db,
            read,
            (id) => this.runtime?.storageSince(id),
            (id) =>
              !!db.get(sql`
                      SELECT 1 FROM ai_connections c
                      LEFT JOIN ai_endpoint_runtime e
                        ON e.endpoint_id = c.endpoint_id AND e.state = 'ready'
                        AND e.binding = c.active_binding
                      JOIN ai_check_retry r ON r.destination = c.id
                      WHERE c.id = ${id} AND r.binding = c.active_binding
                        AND r.state IN ('waiting', 'released')
                        AND (r.batch = 1 OR r.changed_at <= coalesce(
                          e.recovered_at_ms,
                          json_extract(c.availability, '$.recoveredAt')))
                        AND coalesce(e.recovered_at_ms,
                          json_extract(c.availability, '$.recoveredAt')) IS NOT NULL
                      LIMIT 1
                    `),
          );
          return read.kind === 'connections'
            ? {
                ...(body as object),
                dailyLimit: dailyCheckStatus(
                  db,
                  this.runtime?.now() ?? Date.now(),
                ),
              }
            : body;
        }),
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
        return {
          stamp: stamp(plan.stamp),
          checks: plan.checks,
          ...(plan.session && { session: plan.session }),
        };
      });
    } catch (error) {
      return { reply: this.#configurationError(error) };
    }
  }
  commit({
    request,
    stamp: expected,
    slot,
    results,
    observed,
  }: AiCommit): ContractReply {
    const { action, edit, nonce, at } = request;
    const staged = stagesKey(edit);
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
            const write = () =>
              applyEdit(
                tx,
                plan,
                results,
                nonce,
                at,
                this.unblock(tx),
                observed,
              );
            const body = this.runtime ? this.runtime.edit(tx, write) : write();
            if (edit.kind === 'recheck') this.runtime?.rechecked(tx, edit.id);
            this.readinessChanged?.(tx);
            const created = [
              'createAiCredential',
              'createAiEndpoint',
              'createAiProfile',
              'createAiConnection',
            ].includes(action.route);
            const accepted =
              edit.kind === 'start-sign-in' || edit.kind === 'sign-in-again';
            return { status: created ? 201 : accepted ? 202 : 200, body };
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
