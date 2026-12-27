import { z } from 'zod';
import {
  aiEmbeddingsProgress,
  type ContractReply,
  validateReply,
  projectAiEmbeddingsStatus,
} from '@accomplice/contract';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  checkProvider,
  ConfigError,
  readConfiguration,
  recipes,
  checkSteps,
  snapshot,
  type AiFetch,
  type Edit,
  type Recipe,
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
  #closed = false;
  #delay = 1_000;

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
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
      query.kind === 'configuration' ||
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
      query.kind !== 'configuration' &&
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
  async mutate(
    action: ActionIdentity,
    edit: Edit,
    access: Buffer,
    secret?: string,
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
      return this.db.aiCommit({
        request,
        stamp: prepared.stamp,
        slot,
        results,
      });
    };
    return secret === undefined
      ? commit(null)
      : this.secrets.stageAi(action, secret, commit);
  }
}

/** An unknown pair names no step, and the edit is refused. */
const recipeOf = (choice: { check: string; step: string }): Recipe | '' =>
  recipes.find(
    (recipe) =>
      checkSteps[recipe].check === choice.check &&
      checkSteps[recipe].step === choice.step,
  ) ?? '';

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
      () => get().mutate(identity, edit, access, secret),
      conflict,
    );
  }
  return {
    getAiConfiguration: () => get().read({ kind: 'configuration' }),
    updateAiConfiguration: (input: Input<'updateAiConfiguration'>) => {
      const { expectedVersion, mainProfileId, enabled, checks } = input.body;
      return mutate('updateAiConfiguration', input, {
        kind: 'configuration',
        expectedVersion,
        ...(mainProfileId !== undefined && { main: mainProfileId }),
        ...(enabled !== undefined && { enabled }),
        ...(checks && {
          checks: Object.fromEntries(
            checks.map((choice) => [recipeOf(choice), choice.profileId]),
          ),
        }),
      });
    },
    listAiConnections: () => get().read({ kind: 'connections' }),
    changeAiConnection: (input: Input<'changeAiConnection'>) => {
      const { id } = input.params;
      const { body } = input;
      const { expectedVersion } = body;
      return mutate(
        'changeAiConnection',
        input,
        body.action === 'disconnect'
          ? { kind: 'disconnect', id, expectedVersion }
          : { kind: 'typed-models', id, expectedVersion, models: body.models },
      );
    },
    listAiCredentials: () => get().read({ kind: 'credentials' }),
    listAiEndpoints: () => get().read({ kind: 'endpoints' }),
    listAiProfiles: () => get().read({ kind: 'profiles' }),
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
      const { expectedVersion, ...value } = input.body;
      return mutate('updateAiEndpoint', input, {
        kind: 'endpoint',
        id: input.params.id,
        expectedVersion,
        value,
      });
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
      const { expectedRevisionId, ...value } = input.body;
      return mutate('updateAiProfile', input, {
        kind: 'profile',
        id: input.params.id,
        expectedRevisionId,
        value,
      });
    },
  };
}
