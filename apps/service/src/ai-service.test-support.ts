import {
  checkSteps,
  claudeKind,
  type Edit,
  type Recipe,
  type SessionAccount,
  type SessionObservation,
} from '@accomplice/ai';
import { Jobs } from '@accomplice/jobs';
import { ApplicationDatabase, SecretMetadata } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { actionIdentity } from './actions.js';
import { apiAdapter, claudeAdapter, type Adapters } from './ai-adapters.js';
import { AiHttp } from './ai-http.js';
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
};

/**
 * The service's AI writer, sender and settings in one process, over fake
 * accounts and a fake API provider. Time is faked, so start it with
 * `vi.useFakeTimers` in force.
 */
export function aiService({
  adapters: wrap = (adapters) => adapters,
}: { adapters?: (adapters: Adapters) => Adapters } = {}) {
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setImmediate'],
  });
  vi.setSystemTime(100_000_000);
  const db = new ApplicationDatabase(':memory:', Date.now);
  db.migrate();
  const jobs = new Jobs(db, {
    syntheticInternalTypes: [type],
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
  const probes: string[] = [];
  const published: string[] = [];
  /** What each sign-in shows, by connection. */
  const accounts = new Map<string, SessionObservation>();
  const looks: string[] = [];
  /** Stands in for a full disk while a look is being saved. */
  const disk = { full: false };
  const answers: {
    claude(
      to: string,
      check: string,
    ): ClaudeCompletion | Promise<ClaudeCompletion>;
    api(check: string): Response | Promise<Response>;
  } = {
    claude: () => complete,
    api: () =>
      Response.json({
        choices: [
          { finish_reason: 'stop', message: { content: '{"ok":true}' } },
        ],
      }),
  };
  const checkOf = (prompt: string) => /Synthetic (\S+)/.exec(prompt)?.[1] ?? '';
  const look = (login: string) =>
    accounts.get(login) ?? { kind: 'unavailable' as const };
  const runtime: ClaudeRuntime = {
    async inspect(login) {
      looks.push(login);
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
          async submit({ prompt }) {
            const check = checkOf(prompt);
            sent.push({ to: login, check });
            return answers.claude(login, check);
          },
        },
      };
    },
  };
  let api = '';
  const fetch = async (input: unknown, init?: RequestInit) => {
    if (String(input).endsWith('/models'))
      return Response.json({
        object: 'list',
        data: [{ id: 'api-model' }, { id: 'other-model' }],
      });
    const body = String(init?.body);
    if (body.includes('Return exactly {\\"ok\\":true}')) {
      probes.push(api);
      return answers.api('probe');
    }
    sent.push({ to: api, check: checkOf(body) });
    return answers.api(checkOf(body));
  };
  const adapters = wrap({
    api: apiAdapter({ readAi: async () => null }, fetch),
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
  const writer = new AiWriter(
    db,
    new SecretMetadata(db),
    jobs,
    () => ({}),
    undefined,
    dispatch.runtime,
  );
  const http: AiHttp = new AiHttp(
    {
      aiRead: async (read) => writer.read(read),
      aiPrepare: async (request) => writer.prepare(request),
      aiCommit: async (commit) => writer.commit(commit),
      aiObserveCredential: async (seen) => writer.observeCredential(seen),
      aiObserveConnection: async (seen) => {
        if (disk.full) throw new Error('synthetic full disk');
        writer.observeConnection(seen);
      },
    },
    {
      readAi: async () => null,
      aiPresence: async () => 'absent',
    } as unknown as ManagedSecrets,
    db,
    adapters,
    permits,
    fetch,
  );
  const ai = new AiJobs(
    db,
    jobs,
    localSender(db, dispatch, adapters, permits),
    dispatch,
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
          db.afterCommit(tx, () => published.push(payload.check)),
        );
      else if (result.kind === 'blocked' || result.kind === 'deferred')
        return result;
    },
  });
  const access = Buffer.alloc(32, 9);
  let edits = 0;
  async function edit(value: Edit) {
    const id = 'edit-' + ++edits;
    return http.mutate(
      actionIdentity(
        id,
        (operations[value.kind] ?? 'changeAiConnection') as never,
        {},
        value,
      ),
      value,
      access,
    );
  }
  async function change<T>(value: Edit) {
    const reply = await edit(value);
    if (reply.status >= 300) throw new Error(JSON.stringify(reply.body));
    return reply.body as T;
  }
  type Saved = {
    id: string;
    endpointId: string | null;
    version: number;
    state: string;
    reason: string | null;
    nextCheckAtMs: number | null;
    review: { call: string; ready: boolean } | null;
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
    http,
    writer,
    permits,
    dispatch,
    sent,
    probes,
    published,
    accounts,
    looks,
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
    /** The sign-in shows this account from now on. */
    matches(id: string, name: string, models?: string[]) {
      accounts.set(id, {
        kind: 'matching',
        value: this.account(name, models),
      });
    },
    /** Add a subscription and look at its sign-in, as the owner does. */
    async signIn(name: string, models?: string[], provider = claudeKind) {
      const id = 'connection-' + name;
      this.matches(id, name, models);
      const { version } = await change<Saved>({
        kind: 'subscription',
        id,
        provider,
        label: name,
      });
      await change({ kind: 'recheck', id, expectedVersion: version });
      return id;
    },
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
      http.close();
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

/** Holds each send after its permit is saved and before it is used. */
export function sendBarrier() {
  let arrived = Promise.withResolvers<void>();
  let release = Promise.withResolvers<void>();
  let closed = false;
  const hold = (adapters: Adapters): Adapters =>
    Object.fromEntries(
      Object.entries(adapters).map(([kind, adapter]) => [
        kind,
        {
          ...adapter,
          async prepare(...args: Parameters<typeof adapter.prepare>) {
            const ready = await adapter.prepare(...args);
            if ('status' in ready) return ready;
            return {
              ...ready,
              async send(permit: Parameters<typeof ready.send>[0]) {
                if (closed) {
                  arrived.resolve();
                  await release.promise;
                }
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
