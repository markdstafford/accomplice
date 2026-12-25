import { sql } from 'drizzle-orm';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  applyEdit,
  blockedRoute,
  ConfigError,
  planEdit,
  readConfiguration,
  readUsage,
  readinessReasons,
  recoverAi,
  sameDestination,
  snapshot,
  observeCredentialPresence,
  type CredentialPresence,
  tasks,
  type CheckResult,
  type CheckRequest,
  type Edit,
  type EditPlan,
  type Read,
  type Task,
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
import { canonical, errorReply } from './actions.js';
import { safeSubscription, SubscriptionWriter } from './ai-subscription.js';
import type { AiRuntime } from './ai-runtime.js';
import { teamDestination } from './ai-check-retry.js';

export type AiEditRequest = {
  action: ActionIdentity;
  edit: Edit;
  nonce: string;
  at: number;
  embeddingConfirmation?: string;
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
  | { kind: 'subscription' }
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
export class AiWriter {
  readonly subscription: SubscriptionWriter;
  readonly #confirmationKey = randomBytes(32);
  constructor(
    readonly database: ApplicationDatabase,
    readonly metadata: SecretMetadata,
    readonly jobs: Jobs,
    private readonly embeddingsStatus: (db: ReadDatabase) => unknown,
    private readonly readinessChanged?: (tx: DatabaseTransaction) => void,
    private readonly runtime?: AiRuntime,
  ) {
    database.changeLog.registerKind('ai.readiness.changed', {
      task: tasks,
      status: ['ready', 'needs-setup', 'invalid', 'pending-download'],
      reason: ['none', ...readinessReasons],
    });
    database.changeLog.registerKind('ai.job.handoff', {
      task: tasks,
      revisionId: 'id',
    });
    database.changeLog.registerKind('embedding-space.changed', {
      spaceId: 'id',
      status: ['serving', 'building', 'discarded', 'retired'],
    });
    this.subscription = new SubscriptionWriter(
      database,
      metadata,
      jobs,
      readinessChanged,
      (tx) => this.runtime?.retries.wake(tx, teamDestination),
    );
    database.transaction((tx) => {
      this.subscription.recover(tx, Date.now());
      recoverAi(tx, Date.now(), this.unblock(tx));
      this.readinessChanged?.(tx);
    });
  }
  unblock(tx: DatabaseTransaction) {
    return (task: Task) => {
      this.jobs.unblock(tx, blockedRoute(task));
    };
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
              : read.kind === 'subscription'
                ? safeSubscription(
                    db,
                    Date.now(),
                    this.runtime?.storageSince(teamDestination) !== undefined,
                  )
                : readConfiguration(
                    db,
                    read,
                    (id) => this.runtime?.storageSince(id),
                    (id) =>
                      !!db.get(sql`
                      SELECT 1 FROM ai_endpoint_runtime e
                      JOIN ai_check_retry r ON r.destination = e.endpoint_id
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

  #confirmation(request: AiEditRequest, plan: EditPlan) {
    // Bind only structural dependencies of the embedding selection. Rechecks do not invalidate approval.
    const { current, selected, edit, impact, spaceIdentity } = plan;
    const route = current.routes.find((r) => r.task === 'embedding');
    const routeProfile = current.profiles.find(
      (p) => p.id === route?.profileId,
    );
    const ids = new Set([routeProfile?.id, selected?.profileId]);
    const profiles = current.profiles.filter((p) => ids.has(p.id));
    const endpoints = new Set([
      selected?.endpointId,
      ...current.revisions
        .filter((r) => ids.has(r.profileId))
        .map((r) => r.endpointId),
    ]);
    const endpointVersions = current.endpoints
      .filter((e) => endpoints.has(e.id))
      .map((e) => [e.id, e.version]);
    return createHmac('sha256', this.#confirmationKey)
      .update(
        canonical([
          edit,
          route,
          profiles,
          endpointVersions,
          current.spaces,
          selected?.model,
          spaceIdentity,
          impact,
        ]),
      )
      .digest('hex');
  }
  #preview(request: AiEditRequest, plan: EditPlan): ContractReply | undefined {
    if (!plan.impact && !request.embeddingConfirmation) return;
    const token = this.#confirmation(request, plan);
    if (request.embeddingConfirmation)
      return request.embeddingConfirmation === token
        ? undefined
        : errorReply('ai_edit_conflict');
    return {
      status: 409,
      body: {
        error: {
          code: 'ai_embedding_confirmation_required',
          message: 'Review the embedding space change',
          impact: plan.impact,
          embeddingConfirmation: token,
        },
      },
    };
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
        const preview = this.#preview(request, plan);
        if (preview) return { reply: preview };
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
            if (stamp(plan.stamp) !== expected || this.#preview(request, plan))
              throw new ConfigError('ai_edit_conflict');
            if (staged)
              this.metadata.bind(tx, plan.credential!.secretRef, slot);
            const body = applyEdit(
              tx,
              plan,
              results,
              nonce,
              at,
              this.unblock(tx),
            );
            this.subscription.configurationChanged(tx, plan.current);
            if (plan.endpoint) {
              const previous = plan.current.endpoints.find(
                (row) => row.id === plan.endpoint?.id,
              );
              this.runtime?.configurationChanged(
                tx,
                plan.endpoint,
                plan.state.credentials.find(
                  (row) => row.id === plan.endpoint?.credentialId,
                ),
                !!previous && sameDestination(previous, plan.endpoint),
              );
            }
            if (edit.kind === 'credential' && plan.credential)
              for (const endpoint of plan.state.endpoints)
                if (endpoint.credentialId === plan.credential.id)
                  this.runtime?.configurationChanged(
                    tx,
                    endpoint,
                    plan.credential,
                    !edit.stage,
                  );
            if (
              this.runtime &&
              (edit.kind === 'route' || plan.revisions.length)
            ) {
              const after = snapshot(tx.db);
              for (const priorRoute of plan.current.routes) {
                const next = after.routes.find(
                  (row) => row.task === priorRoute.task,
                );
                const before = plan.current.profiles.find(
                  (row) => row.id === priorRoute.profileId,
                );
                const current = after.profiles.find(
                  (row) => row.id === next?.profileId,
                );
                if (
                  before &&
                  current &&
                  before.currentRevisionId !== current.currentRevisionId
                )
                  this.runtime.routeChanged(
                    tx,
                    priorRoute.task,
                    before.currentRevisionId,
                    after.revisions.find(
                      ({ id }) => id === current.currentRevisionId,
                    ),
                    edit.kind === 'route',
                  );
              }
            }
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
