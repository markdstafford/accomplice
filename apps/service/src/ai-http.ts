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
  connectionsInUse,
  languageSettingsRow,
  loginOf,
  readConfiguration,
  recipes,
  checkSteps,
  snapshot,
  keyEnding,
  type AiFetch,
  type Credential,
  type Endpoint,
  type Edit,
  type Recipe,
  type SessionObservation,
} from '@accomplice/ai';
import { SignIns, type ReportSignIn } from './ai-sign-ins.js';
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
import type { Adapters } from './ai-adapters.js';
import type { SendPermits } from './ai-send-permits.js';
import type { AiRead } from './ai-writer.js';
import type { Input } from './http-contract.js';
import type { PublicationPermit } from './live/permit.js';
import type { ManagedSecrets } from './managed-secrets.js';
import {
  checksPerConversation,
  usualChecksPerConversation,
} from './ai-daily-limit.js';
import { countWaiting, readIncompleteChecks } from './ai-incomplete-checks.js';
import type { FastifyReply } from 'fastify';

export class AiHttp {
  readonly #cursorKey = randomBytes(32);
  #reconciliation?: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #closed = false;
  #delay = 1_000;
  #checksPerConversation = usualChecksPerConversation;
  #estimatedAt = -Infinity;

  readonly #checks = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #looking = new Set<string>();
  /** Looks whose result could not be saved, by connection, with the next try. */
  readonly #unsaved = new Map<
    string,
    { due: number; delay: number; at: number }
  >();
  /** When each old model list was last read again. */
  readonly #listed = new Map<string, number>();
  readonly #stop = new AbortController();
  readonly #signIns: SignIns;

  /** Resolves once the sign-ins under way have ended. */
  close() {
    this.#closed = true;
    this.#stop.abort();
    clearTimeout(this.#timer);
    for (const timer of this.#checks.values()) clearTimeout(timer);
    return this.#signIns.close();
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
    private readonly adapters: Adapters,
    private readonly permits: SendPermits,
    private readonly fetchPort?: AiFetch,
    private readonly permit?: PublicationPermit,
    report: ReportSignIn = () => {},
  ) {
    this.#signIns = new SignIns(
      db,
      reader,
      adapters,
      (connectionId) => {
        this.permits.withdraw(connectionId);
        this.scheduleChecks();
      },
      report,
    );
  }

  /** Go on from what the database says. */
  start() {
    this.scheduleChecks();
    this.#signIns.follow();
    void this.#estimate();
  }
  /**
   * Look at each signed-in account when its time comes, while AI is on. The
   * time is saved, so a restart or a pause in service keeps it.
   */
  scheduleChecks() {
    for (const timer of this.#checks.values()) clearTimeout(timer);
    this.#checks.clear();
    if (this.#closed) return;
    const waiting = this.reader.readCommitted((db) =>
      languageSettingsRow(db).enabled
        ? connectionsInUse(db).map((connection) => ({
            ...connection,
            login: loginOf(db, connection),
          }))
        : [],
    );
    for (const connection of waiting) {
      const { id, nextCheckAtMs, login } = connection;
      const inspect = this.adapters[connection.kind]?.inspect;
      if (nextCheckAtMs === null || !inspect || !login) continue;
      if (this.#looking.has(id)) continue;
      const unsaved = this.#unsaved.get(id);
      const failed = unsaved?.due === nextCheckAtMs ? unsaved : undefined;
      const timer = setTimeout(
        () => {
          this.#looking.add(id);
          void inspect(login, this.#stop.signal)
            .then((value) => this.observe(connection, value))
            .then(
              () => this.#unsaved.delete(id),
              () => {
                // The saved time has passed and stays so until a save works.
                const delay = Math.min((failed?.delay ?? 7_500) * 2, 300_000);
                const at = Date.now() + delay;
                this.#unsaved.set(id, { due: nextCheckAtMs, delay, at });
              },
            )
            .finally(() => {
              this.#looking.delete(id);
              this.scheduleChecks();
            });
        },
        Math.max(0, (failed?.at ?? nextCheckAtMs) - Date.now()),
      );
      timer.unref();
      this.#checks.set(id, timer);
    }
  }
  async observe(
    { id, generation }: { id: string; generation: number },
    value: SessionObservation,
  ) {
    if (this.#closed) return;
    if (value.kind === 'incompatible') this.permits.withdraw(id);
    await this.db.aiObserveConnection({ id, generation, value });
  }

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
  /** Read old model lists again. A failure leaves the saved list in place. */
  #refreshModels() {
    if (this.#closed) return;
    const now = Date.now();
    const old = this.reader.readCommitted((db) =>
      connectionsInUse(db)
        .filter(
          ({ catalogCheckedAtMs }) =>
            catalogCheckedAtMs !== null && now - catalogCheckedAtMs >= listAge,
        )
        .map((connection) => {
          const { endpoints, credentials } = snapshot(db);
          const endpoint = endpoints.find(
            (e) => e.id === connection.endpointId,
          );
          return {
            ...connection,
            login: loginOf(db, connection),
            endpoint,
            credential: credentials.find(
              (c) => c.id === endpoint?.credentialId,
            ),
          };
        }),
    );
    for (const connection of old) {
      const { id, activeBinding: binding } = connection;
      if (binding === null || (this.#listed.get(id) ?? 0) > now - listRetry)
        continue;
      this.#listed.set(id, now);
      void this.#refreshList(connection, binding).catch(() => {});
    }
  }
  async #refreshList(
    connection: {
      id: string;
      kind: string;
      generation: number;
      login: string | undefined;
      endpoint: Endpoint | undefined;
      credential: Credential | undefined;
    },
    binding: number,
  ) {
    const { id, kind, login, endpoint, credential } = connection;
    if (endpoint) {
      const key = credential
        ? await this.secrets.readAi(credential.secretRef)
        : null;
      const { models } = await checkProvider(
        { endpoint, ...(credential && { credential }) },
        key,
        this.fetchPort,
      );
      if (models && !this.#closed)
        await this.db.aiSaveModelList({ id, binding, models });
    } else if (login) {
      const seen = await this.adapters[kind]?.inspect?.(
        login,
        this.#stop.signal,
      );
      if (seen && seen.kind !== 'unavailable')
        await this.observe(connection, seen);
    }
  }
  async read(query: AiRead) {
    if (query.kind === 'models') this.#refreshModels();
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
      query.kind !== 'connections' &&
      query.kind !== 'endpoints' &&
      query.kind !== 'readiness'
    ) {
      try {
        return await this.permit.run(
          () => ({
            status: 200 as const,
            body: this.reader.readCommitted((db) =>
              readConfiguration(db, query),
            ),
          }),
          undefined,
          'ai-read',
        );
      } catch (error) {
        if (error instanceof ConfigError) return errorReply(error.code);
        throw error;
      }
    }
    const reply = await this.db.aiRead(query);
    if (query.kind !== 'connections' || reply.status !== 200) return reply;
    void this.#estimate();
    const body = reply.body as { dailyLimit: object };
    const { dailyLimit } = body;
    const checksPerConversation = this.#checksPerConversation;
    return {
      ...reply,
      body: { ...body, dailyLimit: { ...dailyLimit, checksPerConversation } },
    };
  }
  /** Reads a week of checks, so once an hour and never for a page. */
  async #estimate() {
    const now = Date.now();
    // A clock that was set back starts over too.
    if (this.#closed || Math.abs(now - this.#estimatedAt) < 3_600_000) return;
    this.#estimatedAt = now;
    const read = () => {
      if (this.#closed) return;
      this.#checksPerConversation = this.reader.readCommitted((db) =>
        checksPerConversation(db, now),
      );
    };
    try {
      await null;
      await (this.permit
        ? this.permit.run(read, undefined, 'ai-check-estimate')
        : read());
    } catch {
      // The last one still serves, and the next hour tries again.
    }
  }
  /** The connections for Settings, with how much work is waiting. */
  async connectionsForSettings() {
    const reply = await this.read({ kind: 'connections' });
    if (reply.status !== 200) return reply;
    const count = () => this.reader.readCommitted(countWaiting);
    let waiting: ReturnType<typeof countWaiting>;
    try {
      waiting = await (this.permit
        ? this.permit.run(count, undefined, 'ai-waiting-count')
        : count());
    } catch {
      // The page says less without the counts, but it still works.
      return reply;
    }
    const { items, ...rest } = reply.body as { items: { id: string }[] };
    return {
      ...reply,
      body: {
        ...rest,
        items: items.map((item) => ({
          ...item,
          waitingChecks: waiting.checks.get(item.id) ?? 0,
        })),
        waitingConversations: waiting.conversations,
        waitingForGrouping: waiting.waitingForGrouping,
      },
    };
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
      return this.permit
        ? await this.permit.run(read, undefined, 'ai-incomplete-checks')
        : read();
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
        ('name' in edit && edit.name.includes(secret)) ||
        (edit.kind === 'api' && edit.value.name.includes(secret)))
    )
      return errorReply('invalid_config');
    const ending = secret === undefined ? undefined : keyEnding(secret);
    const request = {
      action,
      edit: ending ? { ...edit, keyEnding: ending } : edit,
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
      // A key that was not accepted is never saved, so it cannot take the
      // place of one that works. The staged slot is collected as unused.
      if (edit.kind === 'replace-key' || edit.kind === 'api')
        for (const { connection } of results)
          if (connection.status === 'invalid')
            return errorReply(
              connection.auth === 'rejected'
                ? 'ai_key_rejected'
                : 'ai_provider_unanswered',
            );
      const { session } = prepared;
      const observed =
        session &&
        ((await this.adapters[session.kind]?.inspect?.(
          session.login,
          this.#stop.signal,
        )) ?? { kind: 'unavailable' as const });
      try {
        return await this.db.aiCommit({
          request,
          stamp: prepared.stamp,
          slot,
          results,
          ...(observed && { observed }),
        });
      } finally {
        // A request that was allowed before this edit must not leave after it.
        // The edit may have committed even when its reply was lost.
        this.permits.withdraw();
        this.scheduleChecks();
        this.#signIns.follow();
      }
    };
    return secret === undefined
      ? commit(null)
      : this.secrets.stageAi(action, secret, commit);
  }
}

/** A saved model list is read again after a day, when someone looks at it. */
const listAge = 86_400_000;
const listRetry = 900_000;

/** An unknown pair names no step, and the edit is refused. */
const recipeOf = (choice: { check: string; step: string }): Recipe | '' =>
  recipes.find(
    (recipe) =>
      checkSteps[recipe].check === choice.check &&
      checkSteps[recipe].step === choice.step,
  ) ?? '';

function connectionEdit(
  id: string,
  body: Input<'changeAiConnection'>['body'],
): Edit {
  const { expectedVersion } = body;
  switch (body.action) {
    case 'edit-typed-models':
      return {
        kind: 'typed-models',
        id,
        expectedVersion,
        models: body.models,
      };
    case 'review-hold':
      return { kind: body.action, id, expectedVersion, call: body.call };
    case 'start-sign-in':
    case 'sign-in-again':
      return { kind: body.action, id, expectedVersion, attempt: randomUUID() };
    case 'confirm-account':
    case 'cancel-sign-in':
      return { kind: body.action, id, expectedVersion, attempt: body.attempt };
    case 'replace-key':
      return {
        kind: body.action,
        id,
        expectedVersion,
        credentialId: randomUUID(),
        stage: true,
      };
    case 'recheck':
    case 'disconnect':
      return { kind: body.action, id, expectedVersion };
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
      const { dailyCheckLimit } = input.body;
      return mutate('updateAiConfiguration', input, {
        kind: 'configuration',
        expectedVersion,
        ...(mainProfileId !== undefined && { main: mainProfileId }),
        ...(enabled !== undefined && { enabled }),
        ...(dailyCheckLimit !== undefined && { dailyCheckLimit }),
        ...(checks && {
          checks: Object.fromEntries(
            checks.map((choice) => [recipeOf(choice), choice.profileId]),
          ),
        }),
      });
    },
    listAiConnections: ({ query }: Input<'listAiConnections'>) =>
      query.detail
        ? get().connectionsForSettings()
        : get().read({ kind: 'connections' }),
    changeAiConnection: (input: Input<'changeAiConnection'>) =>
      mutate(
        'changeAiConnection',
        input,
        connectionEdit(input.params.id, input.body),
        input.body.action === 'replace-key' ? input.body.secret : undefined,
      ),
    listAiModels: async ({ query }: Input<'listAiModels'>) => {
      const reply = await get().read({
        kind: 'models',
        ...(query.connection && { connection: query.connection }),
        ...(query.after && { after: query.after }),
        ...(query.limit && { limit: Number(query.limit) }),
      });
      // Only a bad cursor is refused.
      return reply.status === 400 ? errorReply('invalid_request') : reply;
    },
    createAiConnection: (input: Input<'createAiConnection'>) => {
      const { body } = input;
      if (body.kind !== 'api')
        return mutate('createAiConnection', input, {
          kind: 'subscription',
          id: randomUUID(),
          provider: body.kind,
          label: body.name ?? 'Claude',
        });
      const { name, protocol, baseAddress, allowInsecureLoopback } = body;
      return mutate(
        'createAiConnection',
        input,
        {
          kind: 'api',
          id: randomUUID(),
          credentialId: randomUUID(),
          stage: body.secret !== undefined,
          value: {
            name,
            protocol,
            baseAddress,
            credentialId: body.credentialId ?? null,
            ...(allowInsecureLoopback !== undefined && {
              allowInsecureLoopback,
            }),
          },
        },
        body.secret,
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
