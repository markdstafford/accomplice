import { z } from 'zod';
import {
  aiEmbeddingsProgress,
  aiSubscriptionState,
  type AiSubscriptionAction,
  type ContractReply,
  validateReply,
  projectAiEmbeddingsStatus,
} from '@accomplice/contract';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  checkProvider,
  ConfigError,
  readConfiguration,
  snapshot,
  type AiFetch,
  type Edit,
} from '@accomplice/ai';
import { routes, type ErrorCode, type OperationId } from '@accomplice/contract';
import type { ActionIdentity, CommittedReader } from '@accomplice/store';
import { validBearer } from './access.js';
import {
  actionIdentity,
  errorReply,
  secretReceiptKey,
  type InFlightActions,
} from './actions.js';
import type { ClaudeRuntime, ClaudeHandoff } from './claude-runtime.js';
import type { AiDatabase } from './database-protocol.js';
import type { AiRead } from './ai-writer.js';
import type { Input } from './http-contract.js';
import type { PublicationPermit } from './live/permit.js';
import type { ManagedSecrets } from './managed-secrets.js';
import { readIncompleteChecks } from './ai-incomplete-checks.js';
import type { FastifyReply } from 'fastify';

export class AiHttp {
  readonly #cursorKey = randomBytes(32);
  #reconciliation?: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #teamTimer: ReturnType<typeof setTimeout> | undefined;
  #teamRecovery: Promise<void> | undefined;
  #teamAccess: Buffer | undefined;
  #closed = false;
  #delay = 1_000;

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
    clearTimeout(this.#teamTimer);
  }

  async credentialUnavailable(observation: { id: string; version: number }) {
    if (this.#closed) return;
    await this.db.aiObserveCredential({
      ...observation,
      presence: 'unavailable',
    });
    this.#recheckLater();
  }

  #recheckLater() {
    if (this.#closed || this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#delay = Math.min(this.#delay * 2, 30_000);
      void this.reconcile().catch(() => this.#recheckLater());
    }, this.#delay);
    this.#timer.unref();
  }
  constructor(
    private readonly db: AiDatabase,
    private readonly secrets: ManagedSecrets,
    private readonly reader: CommittedReader,
    private readonly fetchPort?: AiFetch,
    private readonly permit?: PublicationPermit,
    private readonly claude?: {
      runtime: ClaudeRuntime;
      handoff: ClaudeHandoff;
    },
  ) {}

  reconcile() {
    return (this.#reconciliation ??= this.#reconcile().finally(() => {
      this.#reconciliation = undefined;
    }));
  }
  async #reconcile() {
    if (this.#closed) return;
    const credentials = this.reader.readCommitted((db) =>
      snapshot(db).credentials.filter(
        (c) => c.keyPresent || c.status === 'invalid',
      ),
    );
    let unavailable = false;
    for (const credential of credentials) {
      const presence = await this.secrets.aiPresence(credential.secretRef);
      unavailable ||= presence === 'unavailable';
      if (this.#closed) return;
      if (
        (presence === 'present' && !credential.keyPresent) ||
        (presence === 'unavailable' && credential.keyPresent) ||
        presence === 'absent'
      )
        await this.db.aiObserveCredential({
          id: credential.id,
          version: credential.version,
          presence,
        });
    }
    if (unavailable) this.#recheckLater();
    else if (!this.#timer) this.#delay = 1_000;
  }
  async read(query: AiRead) {
    if (
      query.kind === 'routes' ||
      query.kind === 'embeddings-status' ||
      query.kind === 'credentials' ||
      query.kind === 'readiness' ||
      query.kind === 'profiles' ||
      query.kind === 'endpoints'
    )
      void this.reconcile().catch(() => {});
    if (
      this.permit &&
      query.kind !== 'storage-gates' &&
      query.kind !== 'embeddings-status' &&
      query.kind !== 'usage' &&
      query.kind !== 'subscription' &&
      query.kind !== 'routes' &&
      query.kind !== 'endpoints' &&
      query.kind !== 'readiness'
    ) {
      try {
        return await this.permit.run(() => ({
          status: 200 as const,
          body: this.reader.readCommitted((db) => readConfiguration(db, query)),
        }));
      } catch (error) {
        if (error instanceof ConfigError) return errorReply(error.code);
        throw error;
      }
    }
    return this.db.aiRead(query);
  }
  async incompleteChecks(
    query: Input<'listAiIncompleteChecks'>['query'],
    reply: FastifyReply,
  ) {
    try {
      const storage = await this.db.aiRead({ kind: 'storage-gates' });
      if (storage.status !== 200) return errorReply('storage_unavailable');
      const destinations = z.array(z.string()).parse(storage.body);
      const read = () => {
        if (reply.raw.destroyed) return;
        const result: ContractReply = this.reader.readCommitted((db) =>
          readIncompleteChecks(
            db,
            this.#cursorKey,
            Number(query.limit ?? 25),
            query.after,
            Date.now(),
            destinations,
          ),
        );
        const body = validateReply(
          routes.listAiIncompleteChecks,
          result,
          query,
        );
        reply.code(result.status).send(body);
      };
      return this.permit ? await this.permit.run(read) : read();
    } catch {
      return errorReply('storage_unavailable');
    }
  }
  async updateSubscription(
    identity: ActionIdentity,
    action: AiSubscriptionAction,
  ) {
    if (!this.db.aiSubscription) return errorReply('storage_unavailable');
    const input = { identity, action };
    const previous = await this.db.aiSubscription(input, 'prepare');
    if (previous) return previous;
    const runtime = this.claude?.runtime;
    const session =
      action.action === 'check'
        ? await runtime
            ?.inspectSession?.()
            .catch(() => ({ kind: 'unavailable' as const }))
        : undefined;
    const checked =
      action.action !== 'check'
        ? undefined
        : session?.kind === 'matching'
          ? session.value
          : session
            ? null
            : ((await runtime?.inspect().catch(() => null)) ?? null);
    const commit = async () => {
      const reply = await this.db.aiSubscription!(
        {
          ...input,
          ...(checked !== undefined && { checked }),
          ...(session?.kind === 'incompatible' && { incompatible: true }),
        },
        'commit',
      );
      if (
        reply?.status === 200 &&
        (action.action === 'disable' ||
          action.action === 'disconnect' ||
          action.action === 'attest' ||
          action.action === 'select' ||
          action.action === 'authorize' ||
          (action.action === 'check' &&
            aiSubscriptionState.parse(reply.body).pause?.reason === 'runtime'))
      )
        this.claude?.handoff.cancel();
      if (action.action === 'check' && reply?.status === 200) {
        this.#scheduleTeamCheck(
          aiSubscriptionState.parse(reply.body).availability?.nextCheckAt,
        );
      }
      return reply ?? errorReply('storage_unavailable');
    };
    return this.claude ? this.claude.handoff.serialize(commit) : commit();
  }
  recoverSubscription(access: Buffer) {
    this.#teamAccess = access;
    return (this.#teamRecovery ??= this.#recoverSubscription(access).finally(
      () => {
        this.#teamRecovery = undefined;
      },
    ));
  }
  #scheduleTeamCheck(at: number | null | undefined) {
    clearTimeout(this.#teamTimer);
    if (at == null || this.#closed || !this.#teamAccess) return;
    const access = this.#teamAccess;
    this.#teamTimer = setTimeout(
      () => {
        void this.recoverSubscription(access).catch(() =>
          this.#scheduleTeamCheck(Date.now() + 15_000),
        );
      },
      Math.max(0, at - Date.now()),
    );
    this.#teamTimer.unref();
  }
  async #recoverSubscription(access: Buffer) {
    if (this.#closed || !this.claude || !this.db.aiSubscription) return;
    const snapshot = await this.read({ kind: 'subscription' });
    if (snapshot.status !== 200) {
      this.#scheduleTeamCheck(Date.now() + 15_000);
      return;
    }
    const state = aiSubscriptionState.parse(snapshot.body);
    const at = state.availability?.nextCheckAt;
    if (state.pause?.reason !== 'restart' && (at == null || at > Date.now())) {
      this.#scheduleTeamCheck(at);
      return;
    }
    const action = { action: 'check', expectedVersion: state.version } as const;
    const identity = actionIdentity(
      randomUUID(),
      'updateAiSubscription',
      {},
      action,
      secretReceiptKey(access),
    );
    const reply = await this.updateSubscription(identity, action);
    if (reply.status !== 200) this.#scheduleTeamCheck(Date.now() + 15_000);
  }
  async mutate(
    action: ActionIdentity,
    edit: Edit,
    access: Buffer,
    secret?: string,
    embeddingConfirmation?: string,
  ) {
    if (
      secret &&
      (validBearer('Bearer ' + secret, access) ||
        (edit.kind === 'credential' && edit.name.includes(secret)))
    )
      return errorReply('invalid_config');
    const request = {
      action,
      edit,
      nonce: randomUUID(),
      at: Date.now(),
      ...(embeddingConfirmation && { embeddingConfirmation }),
    };
    const prepared = await this.db.aiPrepare(request);
    if ('reply' in prepared) return prepared.reply;
    const commit = async (slot: string | null) => {
      const results = await Promise.all(
        prepared.checks.map(async (check) => {
          const key =
            slot !== null
              ? secret!
              : check.credential
                ? await this.secrets.readAi(check.credential.secretRef)
                : null;
          return checkProvider(check, key, this.fetchPort);
        }),
      );
      const finish = async () => {
        const reply = await this.db.aiCommit({
          request,
          stamp: prepared.stamp,
          slot,
          results,
        });
        if (reply.status >= 200 && reply.status < 300) {
          if (edit.kind === 'profile' && edit.expectedRevisionId)
            this.claude?.handoff.cancel({ profileId: edit.id });
          if (edit.kind === 'route')
            this.claude?.handoff.cancel({ task: edit.task });
        }
        return reply;
      };
      return this.claude && (edit.kind === 'profile' || edit.kind === 'route')
        ? this.claude.handoff.serialize(finish)
        : finish();
    };
    return secret === undefined
      ? commit(null)
      : this.secrets.stageAi(action, secret, commit);
  }
}

export function aiHandlers(
  get: () => AiHttp,
  access: Buffer,
  actions: InFlightActions,
  conflict: (code: ErrorCode) => void,
) {
  function mutate<K extends OperationId>(
    operation: K,
    input: Input<K>,
    edit: Edit,
    secret?: string,
    embeddingConfirmation?: string,
  ) {
    const identity = actionIdentity(
      input.identity,
      routes[operation].operationId,
      input.params,
      input.body,
      secretReceiptKey(access),
    );
    return actions.run(
      identity,
      () => get().mutate(identity, edit, access, secret, embeddingConfirmation),
      conflict,
    );
  }
  return {
    getAiSubscription: () => get().read({ kind: 'subscription' }),
    updateAiSubscription(input: Input<'updateAiSubscription'>) {
      const identity = actionIdentity(
        input.identity,
        'updateAiSubscription',
        input.params,
        input.body,
        secretReceiptKey(access),
      );
      return actions.run(
        identity,
        () => get().updateSubscription(identity, input.body),
        conflict,
      );
    },
    listAiExtendedProfiles: () => get().read({ kind: 'subscription-profiles' }),
    listAiExtendedProfileRevisions: ({
      params,
      query,
    }: Input<'listAiExtendedProfileRevisions'>) =>
      get().read({
        kind: 'history',
        id: params.id,
        includeSubscription: true,
        ...(query.beforeRevision && {
          beforeRevision: Number(query.beforeRevision),
        }),
        ...(query.limit && { limit: Number(query.limit) }),
      }),
    listAiCredentials: () => get().read({ kind: 'credentials' }),
    listAiEndpoints: () => get().read({ kind: 'endpoints' }),
    listAiProfiles: () => get().read({ kind: 'profiles' }),
    listAiRoutes: () => get().read({ kind: 'routes' }),
    listAiIncompleteChecks: (
      { query }: Input<'listAiIncompleteChecks'>,
      reply: FastifyReply,
    ) => get().incompleteChecks(query, reply),
    listAiReadiness: () => get().read({ kind: 'readiness' }),
    listAiEmbeddingSpaces: () => get().read({ kind: 'spaces' }),
    async getAiEmbeddingsStatus({ query }: Input<'getAiEmbeddingsStatus'>) {
      const reply = await get().read({ kind: 'embeddings-status' });
      if (reply.status !== 200 || query.detail === 'progress') return reply;
      return {
        status: 200,
        body: projectAiEmbeddingsStatus(aiEmbeddingsProgress.parse(reply.body)),
      };
    },
    getAiUsage: ({ query }: Input<'getAiUsage'>) =>
      get().read({ kind: 'usage', ...query }),
    listAiProfileRevisions: ({
      params,
      query,
    }: Input<'listAiProfileRevisions'>) =>
      get().read({
        kind: 'history',
        id: params.id,
        ...(query.beforeRevision && {
          beforeRevision: Number(query.beforeRevision),
        }),
        ...(query.limit && { limit: Number(query.limit) }),
      }),
    createAiCredential: (input: Input<'createAiCredential'>) =>
      mutate(
        'createAiCredential',
        input,
        {
          kind: 'credential',
          id: randomUUID(),
          name: input.body.name,
          stage: true,
        },
        input.body.secret,
      ),
    updateAiCredential: (input: Input<'updateAiCredential'>) =>
      mutate(
        'updateAiCredential',
        input,
        {
          kind: 'credential',
          id: input.params.id,
          name: input.body.name,
          expectedVersion: input.body.expectedVersion,
          stage: input.body.secret !== undefined,
        },
        input.body.secret,
      ),
    createAiEndpoint: (input: Input<'createAiEndpoint'>) =>
      mutate('createAiEndpoint', input, {
        kind: 'endpoint',
        id: randomUUID(),
        value: input.body,
      }),
    updateAiEndpoint: (input: Input<'updateAiEndpoint'>) => {
      const { expectedVersion, embeddingConfirmation, ...value } = input.body;
      return mutate(
        'updateAiEndpoint',
        input,
        { kind: 'endpoint', id: input.params.id, expectedVersion, value },
        undefined,
        embeddingConfirmation,
      );
    },
    testAiEndpoint: (input: Input<'testAiEndpoint'>) =>
      mutate('testAiEndpoint', input, { kind: 'test', id: input.params.id }),
    createAiProfile: (input: Input<'createAiProfile'>) =>
      mutate('createAiProfile', input, {
        kind: 'profile',
        id: randomUUID(),
        value: input.body,
      }),
    updateAiProfile: (input: Input<'updateAiProfile'>) => {
      const { expectedRevisionId, embeddingConfirmation, ...value } =
        input.body;
      return mutate(
        'updateAiProfile',
        input,
        { kind: 'profile', id: input.params.id, expectedRevisionId, value },
        undefined,
        embeddingConfirmation,
      );
    },
    updateAiRoute: (input: Input<'updateAiRoute'>) => {
      const { profileId, expectedVersion, embeddingConfirmation } = input.body;
      return mutate(
        'updateAiRoute',
        input,
        { kind: 'route', task: input.params.task, profileId, expectedVersion },
        undefined,
        embeddingConfirmation,
      );
    },
  };
}
