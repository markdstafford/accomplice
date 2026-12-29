import {
  checkSteps,
  claudeKind,
  connectionById,
  connectionsInUse,
  snapshot,
  loginOf,
  recoverAi,
  type Edit,
  type Recipe,
  type SessionAccount,
  type SessionObservation,
} from '@accomplice/ai';
import { Jobs, type JobEvent } from '@accomplice/jobs';
import { ApplicationDatabase, SecretMetadata } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { actionIdentity } from './actions.js';
import { apiAdapter, claudeAdapter, type Adapters } from './ai-adapters.js';
import type { ContractReply } from '@accomplice/contract';
import type { ActionIdentity } from '@accomplice/store';
import { AiHttp } from './ai-http.js';
import type { ReportSignIn } from './ai-sign-ins.js';
import { AiDispatchWriter, AiJobs } from './ai-jobs.js';
import { SendPermits } from './ai-send-permits.js';
import { address, localSender } from './ai-setup.test-support.js';
import { AiWriter, unblockCheck } from './ai-writer.js';
import type { ClaudeCompletion, ClaudeRuntime } from './claude-runtime.js';
import type { ManagedSecrets } from './managed-secrets.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';

export const [haiku, sonnet] = ['claude-haiku-5-5', 'claude-sonnet-5-6'];
const type = 'fixture.check';
const everything = () => true;
const guards = {
  accessIntact: everything,
  notSuperseded: everything,
  inputsUnchanged: everything,
};
const complete: ClaudeCompletion = { kind: 'complete', text: '{"ok":true}' };
const operations: Partial<Record<Edit['kind'], string>> = {
  subscription: 'createAiConnection',
  endpoint: 'createAiEndpoint',
  profile: 'createAiProfile',
  configuration: 'updateAiConfiguration',
  api: 'createAiConnection',
};

/** What a provider sees of one request besides its check. */
type Call = { extra: number; signal?: AbortSignal };
type Outside = {
  now: number;
  folders: string[];
  connectionOf: [string, string][];
  shown: [string, SessionObservation][];
  api: string;
};

/**
 * The service's AI writer, sender and settings in one process, over fake
 * accounts and a fake API provider. Time is faked, so start it with
 * `vi.useFakeTimers` in force. `outside` is what a new process finds as the
 * last one left it: the time, the accounts and the providers.
 */
export function aiService({
  adapters: wrap = (adapters) => adapters,
  path = ':memory:',
  outside,
  random = Math.random,
}: {
  adapters?: (adapters: Adapters) => Adapters;
  path?: string;
  outside?: Outside;
  /** Spreads the retries of the job engine. */
  random?: () => number;
} = {}) {
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setImmediate'],
  });
  vi.setSystemTime(outside?.now ?? 100_000_000);
  const db = new ApplicationDatabase(path, Date.now);
  db.migrate();
  const jobs = new Jobs(db, {
    syntheticInternalTypes: [type],
    random,
    clock: {
      now: Date.now,
      timer(delay, fn) {
        const handle = setTimeout(fn, delay);
        return () => clearTimeout(handle);
      },
    },
  });
  /** Every prompt that left, by connection, with the check that asked. */
  const sent: { to: string; check: string }[] = [];
  /** The private sign-in that each Claude prompt used. */
  const sentAs: string[] = [];
  /** The account that its session was opened with. */
  const sentFrom: string[] = [];
  /** The key that each API prompt was sent with. */
  const sentWith: (string | null)[] = [];
  const probes: string[] = [];
  /** Private sign-ins that exist, and what the owner does in the browser. */
  const folders = new Set(outside?.folders);
  const browsers = new Map<string, (signedIn: boolean) => void>();
  const signOut = { works: true, asked: [] as string[] };
  const connectionOf = new Map(outside?.connectionOf);
  const published: string[] = [];
  /** The last length each published check was asked at. */
  const answered = new Map<string, number>();
  /** What each private sign-in shows. */
  const shown = new Map(outside?.shown);
  const looks: string[] = [];
  /** Stands in for a full disk while a look is being saved. */
  const disk = { full: false };
  const answers: {
    claude(
      to: string,
      check: string,
      call: Call,
    ): ClaudeCompletion | Promise<ClaudeCompletion>;
    api(check: string, call: Call): Response | Promise<Response>;
    /** The provider's list, for whoever holds this key. */
    models(key: string | null): Response;
  } = {
    models: () =>
      Response.json({
        object: 'list',
        data: [{ id: 'api-model' }, { id: 'other-model' }],
      }),
    claude: () => complete,
    api: () =>
      Response.json({
        choices: [
          { finish_reason: 'stop', message: { content: '{"ok":true}' } },
        ],
      }),
  };
  const checkOf = (prompt: string) => /Synthetic (\S+)/.exec(prompt)?.[1] ?? '';
  const callOf = (prompt: string, signal?: AbortSignal | null): Call => ({
    extra: /Synthetic \S+ (x*)/.exec(prompt)?.[1]?.length ?? 0,
    ...(signal && { signal }),
  });
  const signedOut = {
    kind: 'incompatible',
    reason: 'sign-in-required',
  } as const;
  const look = (login: string): SessionObservation =>
    folders.has(login)
      ? (shown.get(login) ?? { kind: 'unavailable' })
      : signedOut;
  const runtime: ClaudeRuntime = {
    async inspect(login) {
      looks.push(connectionOf.get(login)!);
      return look(login);
    },
    async prepare(login, expected) {
      const seen = look(login);
      if (seen.kind !== 'matching') return seen;
      if (!seen.value.models?.includes(expected.model))
        return { kind: 'model-unavailable', value: seen.value };
      return {
        kind: 'matching',
        value: {
          account: seen.value,
          close() {},
          async submit({ prompt }, signal) {
            const check = checkOf(prompt);
            const to = connectionOf.get(login)!;
            sent.push({ to, check });
            sentAs.push(login);
            sentFrom.push(seen.value.label);
            // Like the real one, it stops waiting once nobody wants the answer.
            const stopped = Promise.withResolvers<ClaudeCompletion>();
            signal.addEventListener('abort', () =>
              stopped.resolve({ kind: 'ambiguous' }),
            );
            return Promise.race([
              answers.claude(to, check, callOf(prompt, signal)),
              stopped.promise,
            ]);
          },
        },
      };
    },
    logins: {
      async signIn(login, _expiresAt, signal) {
        folders.add(login);
        connectionOf.set(
          login,
          db.read((r) =>
            connectionsInUse(r).find((c) => c.signIn?.attempt === login),
          )!.id,
        );
        return new Promise((resolve) => {
          const end = (signedIn: boolean) => {
            browsers.delete(login);
            resolve(signedIn);
          };
          browsers.set(login, end);
          signal.addEventListener('abort', () => end(false));
        });
      },
      list: async () => [...folders],
      async forget(login) {
        signOut.asked.push(login);
        return signOut.works && folders.delete(login);
      },
    },
  };
  let api = outside?.api ?? '';
  /** Keys as the owner sent them, by the slot each was staged in. */
  const keys = new Map<string, string>();
  const secrets = new SecretMetadata(db);
  const readAi = async (name: string) => {
    const found = secrets.locate(name);
    return found.kind === 'slot' ? (keys.get(found.key) ?? null) : null;
  };
  const fetch = async (input: unknown, init?: RequestInit) => {
    const key = new Headers(init?.headers).get('authorization');
    if (String(input).endsWith('/models')) return answers.models(key);
    const body = String(init?.body);
    if (body.includes('Return exactly {\\"ok\\":true}')) {
      probes.push(api);
      return answers.api('probe', callOf('', init?.signal));
    }
    sent.push({ to: api, check: checkOf(body) });
    sentWith.push(key);
    return answers.api(checkOf(body), callOf(body, init?.signal));
  };
  const adapters = wrap({
    api: apiAdapter({ readAi }, fetch),
    [claudeKind]: claudeAdapter(runtime),
  });
  const permits = new SendPermits();
  const dispatch = new AiDispatchWriter(
    db,
    jobs,
    unblockCheck(jobs),
    undefined,
    Date.now,
    (tx) => db.afterCommit(tx, () => http.scheduleChecks()),
  );
  const logged: JobEvent[] = [];
  const reports: Parameters<ReportSignIn>[] = [];
  const writer = new AiWriter(
    db,
    secrets,
    jobs,
    () => ({}),
    undefined,
    dispatch.runtime,
  );
  const openHttp = () =>
    new AiHttp(
      {
        aiRead: async (read) => writer.read(read),
        aiPrepare: async (request) => writer.prepare(request),
        aiCommit: async (commit) => writer.commit(commit),
        aiObserveCredential: async (seen) => writer.observeCredential(seen),
        aiFinishSignIn: async (result) => {
          if (disk.full) throw new Error('synthetic full disk');
          writer.finishSignIn(result);
        },
        aiSaveModelList: async (list) => writer.saveModelList(list),
        aiObserveConnection: async (seen) => {
          if (disk.full) throw new Error('synthetic full disk');
          writer.observeConnection(seen);
        },
      },
      {
        readAi,
        aiPresence: async (name: string) =>
          (await readAi(name)) === null ? 'absent' : 'present',
        // The slot takes effect only once the edit that names it is saved.
        async stageAi(
          action: ActionIdentity,
          value: string,
          commit: (slot: string) => Promise<ContractReply>,
        ) {
          const prepared = secrets.prepare(action, true);
          if (prepared.state === 'replay') return prepared.reply;
          if (prepared.state !== 'new') throw new Error('Expected a new key');
          const slot = prepared.slot!;
          keys.set(slot, value);
          return commit(slot);
        },
      } as unknown as ManagedSecrets,
      db,
      adapters,
      permits,
      fetch,
      undefined,
      (...report) => reports.push(report),
    );
  let http = openHttp();
  const ai = new AiJobs(
    db,
    jobs,
    localSender(db, dispatch, adapters, permits),
    dispatch,
    (event) => logged.push(event),
  );
  jobs.defineJobType({
    type,
    payload: z.strictObject({
      recipe: z.string(),
      check: z.string(),
      extra: z.number(),
    }),
    debounceMs: 0,
    maxWaitMs: 0,
    priorityClass: 'normal',
    retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 10 },
    onLeaseExpired: 'reclaim',
    async handler(ctx, payload) {
      const result = await ai.generateStructured(
        ctx,
        payload.recipe as Recipe,
        'Synthetic ' + payload.check + ' ' + 'x'.repeat(payload.extra),
        z.strictObject({ ok: z.literal(true) }),
        guards,
        payload,
      );
      if (result.kind === 'result')
        ctx.commitIfCurrent(guards, (tx) =>
          db.afterCommit(tx, () => {
            published.push(payload.check);
            answered.set(payload.check, payload.extra);
          }),
        );
      else if (result.kind === 'blocked' || result.kind === 'deferred')
        return result;
    },
  });
  const access = Buffer.alloc(32, 9);
  async function edit(value: Edit, secret?: string, id = randomUUID()) {
    return http.mutate(
      actionIdentity(
        id,
        (operations[value.kind] ?? 'changeAiConnection') as never,
        {},
        value,
      ),
      value,
      access,
      secret,
    );
  }
  async function change<T>(value: Edit, secret?: string) {
    const reply = await edit(value, secret);
    if (reply.status >= 300) throw new Error(JSON.stringify(reply.body));
    return reply.body as T;
  }
  type Saved = {
    id: string;
    label: string;
    endpointId: string | null;
    version: number;
    state: string;
    reason: string | null;
    requiredVersion?: string;
    nextCheckAtMs: number | null;
    keyEnding?: string;
    health: {
      disposition: 'owner' | 'retrying';
      checking: boolean;
      usedByEnabledCheck: boolean;
    } | null;
    review: { call: string; ready: boolean } | null;
    account: string | null;
    signIn: {
      attempt: string;
      state: string;
      account: string | null;
      reason: string | null;
    } | null;
  };
  const connections = () =>
    (writer.read({ kind: 'connections' }).body as { items: Saved[] }).items;
  const connection = (id: string) =>
    connections().find((item) => item.id === id)!;
  async function profile(connectionId: string, model: string) {
    const id = randomUUID();
    await change({
      kind: 'profile',
      id,
      value: {
        name: model,
        kind: 'language',
        model,
        target: { kind: 'remote', connectionId },
        settings: {},
      },
    });
    return id;
  }
  return {
    db,
    jobs,
    get http() {
      return http;
    },
    writer,
    /** What a new process does with the same database and folders. */
    restart() {
      db.transaction((tx) => recoverAi(tx, Date.now(), unblockCheck(jobs)(tx)));
      http = openHttp();
      http.start();
    },
    outside: (): Outside => ({
      now: Date.now(),
      folders: [...folders],
      connectionOf: [...connectionOf],
      shown: [...shown],
      api,
    }),
    reports,
    logged,
    permits,
    dispatch,
    sent,
    sentAs,
    sentFrom,
    sentWith,
    probes,
    published,
    answered,
    looks,
    shown,
    folders,
    browsers,
    signOut,
    disk,
    answers,
    edit,
    change,
    connection,
    profile,
    account: (name: string, models = [haiku!, sonnet!]): SessionAccount => ({
      identity: name,
      label: name + ' account',
      models,
    }),
    login: (id: string) => db.read((r) => loginOf(r, connectionById(r, id)!))!,
    /** The account in use shows this from now on. */
    shows(id: string, seen: SessionObservation) {
      shown.set(this.login(id), seen);
    },
    matches(id: string, name: string, models?: string[]) {
      const value = this.account(name, models);
      this.shows(id, { kind: 'matching', value });
    },
    add: (name: string, provider = claudeKind) =>
      change<Saved>({
        kind: 'subscription',
        id: 'connection-' + name,
        provider,
        label: name,
      }).then(({ id }) => id),
    /** Open the browser to sign in. Returns the attempt. */
    async open(id: string) {
      const { state, version } = connection(id);
      const attempt = randomUUID();
      await change({
        kind: state === 'setup' ? 'start-sign-in' : 'sign-in-again',
        id,
        expectedVersion: version,
        attempt,
      });
      return attempt;
    },
    /** Sign in with the browser as this account. */
    async browse(
      attempt: string,
      name: string,
      models?: string[],
      seen?: SessionObservation,
    ) {
      const value = this.account(name, models);
      shown.set(attempt, seen ?? { kind: 'matching', value });
      browsers.get(attempt)?.(true);
      await vi.advanceTimersByTimeAsync(0);
    },
    /** Add a subscription and sign in to it, as the owner does. */
    async signIn(name: string, models?: string[], provider?: string) {
      const id = await this.add(name, provider);
      await this.browse(await this.open(id), name, models);
      return id;
    },
    decide: (
      id: string,
      kind: 'confirm-account' | 'cancel-sign-in',
      attempt = connection(id).signIn!.attempt,
    ) => edit({ kind, id, attempt, expectedVersion: connection(id).version }),
    endpoint: (id: string) =>
      db
        .read((r) => snapshot(r))
        .endpoints.find((e) => e.id === connection(id).endpointId)!,
    async addKey() {
      await change({ kind: 'endpoint', id: 'api', value: address });
      return (api = connections().find((c) => c.endpointId === 'api')!.id);
    },
    configure: (
      value: Omit<
        Extract<Edit, { kind: 'configuration' }>,
        'kind' | 'expectedVersion'
      >,
    ) =>
      change({
        kind: 'configuration',
        expectedVersion: db.read(
          (r) =>
            r.get<{ version: number }>(
              sql`SELECT version FROM ai_language_settings`,
            )!.version,
        ),
        ...value,
      }),
    act: (id: string, kind: 'recheck' | 'disconnect') =>
      edit({ kind, id, expectedVersion: connection(id).version }),
    /** Ask one question. `extra` makes it as many characters longer. */
    ask: (recipe: Recipe, check: string, extra = 0) =>
      db.transaction((tx) =>
        jobs.enqueue(tx, {
          type,
          key: type + ':' + check,
          payload: { recipe, check, extra },
          wakeOnInputChange: true,
        }),
      ),
    usage: () =>
      db.read((r) =>
        r.all<{ outcome: string; input: number | null }>(
          sql`SELECT outcome, input_tokens AS input FROM ai_usage ORDER BY rowid`,
        ),
      ),
    ledger: () =>
      db.read((r) =>
        r.all<{
          to: string;
          status: string;
          handoff: string | null;
          recipe: string;
        }>(sql`SELECT connection_id AS "to", status, handoff, recipe
          FROM ai_subscription_calls ORDER BY rowid`),
      ),
    retries: () => db.read((r) => r.select().from(aiCheckRetry).all()),
    state: (id: number) => db.read((r) => jobs.status(r, id)),
    /** Let everything that is due happen. */
    turn: (ms = 1000) => vi.advanceTimersByTimeAsync(ms),
    async close() {
      void http.close();
      dispatch.runtime.daily.stop();
      const stop = jobs.stop();
      await vi.advanceTimersByTimeAsync(jobs.tuning.drainMs + 1);
      await stop;
      db.close();
      vi.useRealTimers();
    },
  };
}
export type AiService = ReturnType<typeof aiService>;
export const everyStep = Object.keys(checkSteps) as Recipe[];
export const expectNothingOpen = (s: AiService) =>
  expect(s.ledger().filter(({ status }) => status === 'possible')).toEqual([]);

/** Holds each send after its permit is saved, or as it starts to prepare. */
export function sendBarrier(stage: 'send' | 'prepare' = 'send') {
  let arrived = Promise.withResolvers<void>();
  let release = Promise.withResolvers<void>();
  let closed = false;
  const wait = async (reached: typeof stage) => {
    if (!closed || reached !== stage) return;
    arrived.resolve();
    await release.promise;
  };
  const hold = (adapters: Adapters): Adapters =>
    Object.fromEntries(
      Object.entries(adapters).map(([kind, adapter]) => [
        kind,
        {
          ...adapter,
          async prepare(...args: Parameters<typeof adapter.prepare>) {
            await wait('prepare');
            const ready = await adapter.prepare(...args);
            if ('status' in ready) return ready;
            return {
              ...ready,
              async send(permit: Parameters<typeof ready.send>[0]) {
                await wait('send');
                return ready.send(permit);
              },
            };
          },
        },
      ]),
    );
  return {
    hold,
    close() {
      closed = true;
      arrived = Promise.withResolvers();
      release = Promise.withResolvers();
    },
    arrived: () => arrived.promise,
    open() {
      closed = false;
      release.resolve();
    },
  };
}
