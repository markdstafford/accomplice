import { afterEach, expect, test, vi } from 'vitest';
import { connectionById } from '@accomplice/ai';
import type { Ready } from './ai-adapters.js';
import { openSend } from './ai-send-ledger.js';
import type { ClaudeCompletion } from './claude-runtime.js';
import {
  aiService,
  expectNothingOpen,
  haiku,
  sendBarrier,
  sonnet,
  type AiService,
} from './ai-service.test-support.js';

let service: AiService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

/** Two Claude accounts and one API key, each doing a different check. */
async function three(options?: Parameters<typeof aiService>[0]) {
  const s = (service = aiService(options));
  const a = await s.signIn('a');
  const b = await s.signIn('b');
  const key = await s.addKey();
  const main = await s.profile(a, haiku!);
  await s.configure({
    main,
    enabled: true,
    checks: {
      'outcome-evidence': await s.profile(b, sonnet!),
      'topic-assignment': await s.profile(key, 'api-model'),
    },
  });
  s.jobs.start();
  await s.turn();
  return { s, a, b, key, main };
}
const steps = {
  a: 'properties',
  b: 'outcome-evidence',
  key: 'topic-assignment',
} as const;

test('two subscriptions and an API key each send their own checks', async () => {
  const { s, a, b, key } = await three();
  for (const step of Object.values(steps)) s.ask(step, step);
  await s.turn();
  expect(s.sent.map(({ to }) => to).sort()).toEqual([a, b, key].sort());
  expect(s.published.sort()).toEqual(Object.values(steps).sort());
  expect(s.ledger().map(({ status, handoff }) => [status, handoff])).toEqual(
    Array(3).fill(['settled', 'confirmed']),
  );
});

/** Ask one new question of each connection, and say who sent. */
async function askAll({ s }: { s: AiService }, name: string) {
  s.sent.length = 0;
  for (const [key, step] of Object.entries(steps))
    s.ask(step, name + '-' + key);
  await s.turn(5000);
  return s.sent.map(({ to }) => to).sort();
}
const gone = { kind: 'unavailable' } as const;
const signedOut = { kind: 'incompatible', reason: 'sign-in-required' } as const;

test('stopping any one connection leaves the other two sending', async () => {
  const all = await three();
  const { s, a, b, key } = all;
  // Signed out: only its owner can start it again.
  s.shows(a, signedOut);
  expect(await askAll(all, 'first')).toEqual([b, key].sort());
  expect(s.connection(a)).toMatchObject({ reason: 'sign-in-required' });
  s.matches(a, 'a');
  s.sent.length = 0;
  expect((await s.act(a, 'recheck')).status).toBe(200);
  await s.turn(5000);
  expect(s.sent).toEqual([{ to: a, check: 'first-a' }]);

  // Out of reach: it is looked at again, and comes back by itself.
  s.shows(b, gone);
  expect(await askAll(all, 'second')).toEqual([a, key].sort());
  s.matches(b, 'b');
  s.sent.length = 0;
  await s.turn(60_000);
  expect(s.sent).toEqual([{ to: b, check: 'second-b' }]);

  // An API outage pauses that provider alone.
  const { api } = s.answers;
  s.answers.api = () => new Response('{}', { status: 503 });
  await askAll(all, 'third');
  expect(await askAll(all, 'fourth')).toEqual([a, b].sort());
  s.answers.api = api;
  s.sent.length = 0;
  await s.turn(3_600_000);
  expect(s.sent.map(({ check }) => check).sort()).toEqual([
    'fourth-key',
    'third-key',
  ]);

  // Its check follows the main model from now on.
  expect((await s.act(b, 'disconnect')).status).toBe(200);
  expect(await askAll(all, 'last')).toEqual([a, a, key].sort());
});

/** A send whose caller died, as a crash leaves it. */
const orphan = (s: AiService, connectionId: string) =>
  s.db.transaction((tx) => {
    const connection = connectionById(tx.db, connectionId)!;
    openSend(tx, {
      id: 'orphan-' + connectionId,
      connectionId,
      binding: connection.activeBinding!,
      generation: connection.generation,
      basis: 'orphan',
      input: 'orphan-' + connectionId,
      recipe: 'properties',
    });
  });

test.each(['a', 'key'] as const)(
  'a send without an owner blocks only its own connection (%s)',
  async (which) => {
    const all = await three();
    const { s } = all;
    const id = all[which];
    const recovery = vi
      .spyOn(s.dispatch.runtime, 'settleUnowned')
      .mockImplementation(() => {});
    orphan(s, id);
    const others = [all.a, all.b, all.key].filter((other) => other !== id);
    expect(await askAll(all, 'during')).toEqual(others.sort());
    expect(s.published).not.toContain('during-' + which);
    recovery.mockRestore();
    s.sent.length = 0;
    // The next question finds the lost send and closes it.
    s.ask(steps[which], 'next');
    await s.turn(60_000);
    expect(s.sent.map(({ to }) => to)).toEqual([id, id]);
    expect(s.published).toContain('during-' + which);
    expect(s.ledger()[0]).toMatchObject({
      to: id,
      status: 'settled',
      handoff: 'indeterminate',
    });
  },
);

test('disconnecting settles its own open sends and no others', async () => {
  const { s, a, b } = await three();
  const answer = Promise.withResolvers<void>();
  s.answers.claude = async () => {
    await answer.promise;
    return { kind: 'complete', text: '{"ok":true}', tokens: { input: 5 } };
  };
  s.ask(steps.a, 'one');
  s.ask(steps.b, 'two');
  await s.turn();
  expect(s.ledger().map(({ status }) => status)).toEqual([
    'possible',
    'possible',
  ]);
  expect((await s.act(a, 'disconnect')).status).toBe(200);
  const open = Object.fromEntries(s.ledger().map((c) => [c.to, c.status]));
  expect(open).toEqual({ [a]: 'settled', [b]: 'possible' });
  // The late answer is still paid for, but it is not used.
  answer.resolve();
  await s.turn();
  expect(s.published).toEqual(['two']);
  expect(s.usage()).toEqual([
    { outcome: 'success', input: 5 },
    { outcome: 'success', input: 5 },
  ]);
});

test('an answer to a call that left before Off is still used', async () => {
  const { s, a, main } = await three();
  const answer = Promise.withResolvers<ClaudeCompletion>();
  s.answers.claude = () => answer.promise;
  s.ask('properties', 'one');
  await s.turn();
  await s.configure({ enabled: false });
  answer.resolve({ kind: 'complete', text: '{"ok":true}' });
  await s.turn();
  expect(s.published).toEqual(['one']);
  expect(main).toBeTruthy();
  expect(s.sent).toEqual([{ to: a, check: 'one' }]);
});

test.each([
  ['the model', (t: Three) => t.s.profile(t.a, sonnet!)],
  ['the account', undefined],
] as const)(
  'an answer is paid for and dropped once %s has changed',
  async (_, choose) => {
    const all = await three();
    const { s, a } = all;
    const answer = Promise.withResolvers<ClaudeCompletion>();
    s.answers.claude = () => answer.promise;
    s.ask('properties', 'one');
    await s.turn();
    if (choose) await s.configure({ main: await choose(all) });
    else {
      s.matches(a, 'somebody-else');
      await s.act(a, 'recheck');
    }
    answer.resolve({
      kind: 'complete',
      text: '{"ok":true}',
      tokens: { input: 5 },
    });
    s.answers.claude = () => ({ kind: 'complete', text: '{"ok":true}' });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.published).toEqual([]);
    expect(s.usage()[0]).toEqual({ outcome: 'success', input: 5 });
    await s.turn();
    // The new model answers the question again. A changed account does not.
    expect(s.sent).toHaveLength(choose ? 2 : 1);
    expect(s.published).toEqual(choose ? ['one'] : []);
  },
);

type Three = Awaited<ReturnType<typeof three>>;
const edits = {
  'AI is turned off': ({ s }: Three) => s.configure({ enabled: false }),
  'the model changes': async ({ s, a, key }: Three, which: 'a' | 'key') =>
    s.configure({
      checks: {
        [steps[which]]:
          which === 'a'
            ? await s.profile(a, sonnet!)
            : await s.profile(key, 'other-model'),
      },
    }),
  'it is disconnected': (t: Three, which: 'a' | 'key') =>
    t.s.act(t[which], 'disconnect'),
};
test.each(
  (['a', 'key'] as const).flatMap((which) =>
    (Object.keys(edits) as (keyof typeof edits)[]).map(
      (name) =>
        [which === 'a' ? 'a subscription' : 'an API key', name, which] as const,
    ),
  ),
)(
  'a permitted send over %s does not leave after %s',
  async (_, name, which) => {
    const barrier = sendBarrier();
    const all = await three({ adapters: barrier.hold });
    const { s } = all;
    barrier.close();
    s.ask(steps[which], 'held');
    await s.turn();
    await barrier.arrived();
    // The permit is saved, and the request has not left.
    expect(s.ledger()).toMatchObject([{ to: all[which], status: 'possible' }]);
    expect(s.sent).toEqual([]);
    await edits[name](all, which);
    barrier.open();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.ledger()[0]).toMatchObject({
      to: all[which],
      status: 'settled',
      handoff: 'not-sent',
    });
    await s.turn(5000);
    // Only a new choice may send it, and only once. Without its provider, the
    // check follows the main model.
    const to =
      name === 'the model changes'
        ? all[which]
        : which === 'key' && name === 'it is disconnected'
          ? all.a
          : undefined;
    expect(s.sent).toEqual(to ? [{ to, check: 'held' }] : []);
    expect(s.published).toEqual(to ? ['held'] : []);
    if (name === 'AI is turned off') {
      await s.configure({ enabled: true });
      await s.turn(5000);
      expect(s.sent).toEqual([{ to: all[which], check: 'held' }]);
      expect(s.published).toEqual(['held']);
    }
    expectNothingOpen(s);
  },
);

/** Fails the next API answer, so that its provider is tested next. */
const failures = {
  'a test of a paused provider': () => new Response('{}', { status: 503 }),
  'a test after a timeout': (): Response => {
    throw new DOMException('synthetic', 'TimeoutError');
  },
};
test.each(
  (Object.keys(failures) as (keyof typeof failures)[]).flatMap((test) =>
    (['its turn', 'the key', 'the send'] as const).map(
      (stage) => [test, stage] as const,
    ),
  ),
)(
  '%s does not go out when Off arrives as it waits for %s',
  async (name, at) => {
    const barrier = sendBarrier(at === 'the key' ? 'prepare' : 'send');
    const { s, a, key } = await three({ adapters: barrier.hold });
    const { api } = s.answers;
    let fail: (() => Response) | undefined = failures[name];
    s.answers.api = async (check, call) => {
      const response = fail;
      fail = undefined;
      if (!response) return api(check, call);
      // The answer comes once the provider is as busy as this test needs.
      await busy;
      return response();
    };
    const turn = Promise.withResolvers<void>();
    let busy: Promise<unknown> = Promise.resolve();
    s.ask(steps.key, 'one');
    if (at === 'its turn') {
      const start = Promise.withResolvers<void>();
      busy = start.promise;
      await s.turn();
      const signal = new AbortController().signal;
      for (let i = 0; i < 2; i++)
        void s.jobs.callDestination('ai:' + key, signal, () => turn.promise);
      start.resolve();
      await s.turn(20_000);
    } else {
      await s.turn(0);
      barrier.close();
      await s.turn(20_000);
      await barrier.arrived();
    }
    expect(s.sent).toHaveLength(1);
    await s.configure({ enabled: false });
    turn.resolve();
    barrier.open();
    await s.turn(24 * 3_600_000);
    expect(s.probes).toEqual([]);
    expect(s.sent).toHaveLength(1);
    // What the owner asks for sends no prompt, and still works.
    for (const id of [a, key])
      expect((await s.act(id, 'recheck')).status).toBe(200);
    expect(s.probes).toEqual([]);

    await s.configure({ enabled: true });
    await s.turn(60_000);
    expect(s.probes).toHaveLength(1);
    expect(s.sent).toHaveLength(2);
    expect(s.published).toEqual(['one']);
    expectNothingOpen(s);
  },
);

test('confirming the same account again leaves every choice working', async () => {
  const all = await three();
  const { s, a } = all;
  const before = s.connection(a);
  expect((await s.act(a, 'recheck')).status).toBe(200);
  expect(s.connection(a)).toMatchObject({ id: before.id, reason: null });
  expect(await askAll(all, 'after')).toHaveLength(3);
});

test('the same account cannot be connected twice', async () => {
  const { s, a } = await three();
  const id = await s.add('second');
  const attempt = await s.open(id);
  await s.browse(attempt, 'a');
  expect(s.connection(id)).toMatchObject({
    state: 'setup',
    account: null,
    signIn: { attempt, state: 'already-connected', account: null },
  });
  expect(s.folders).not.toContain(attempt);
  expect(s.connection(a)).toMatchObject({ state: 'active', reason: null });
});

test('one missing model stops only the checks that use it', async () => {
  const { s, a, b } = await three();
  await s.configure({ checks: { properties: await s.profile(a, sonnet!) } });
  s.matches(a, 'a', [haiku!]);
  const missing = s.ask('properties', 'missing');
  await s.turn();
  expect(s.state(missing)).toBe('blocked');
  // This step still follows the main model on the same connection.
  s.ask('ask-generation', 'kept');
  s.ask('outcome-evidence', 'other');
  await s.turn();
  expect(s.sent.map(({ to, check }) => [to, check]).sort()).toEqual(
    [
      [a, 'kept'],
      [b, 'other'],
    ].sort(),
  );
  expect(s.connection(a)).toMatchObject({ state: 'active', reason: null });
});

test('an API request has no size limit of ours, and a comparable limit stops it unsent', async () => {
  let limit: Ready['limit'];
  const { s, a, key } = await three({
    adapters: (adapters) => ({
      ...adapters,
      api: {
        async prepare(...args) {
          const ready = await adapters.api!.prepare(...args);
          return 'status' in ready || !limit ? ready : { ...ready, limit };
        },
      },
    }),
  });
  s.ask(steps.key, 'large', 300_000);
  await s.turn();
  expect(s.sent).toEqual([{ to: key, check: 'large' }]);
  // Tokens and bytes are not compared.
  limit = { value: 1000, unit: 'tokens' };
  s.ask(steps.key, 'tokens', 300_000);
  await s.turn();
  expect(s.sent).toHaveLength(2);
  limit = { value: 1000, unit: 'bytes' };
  s.ask(steps.key, 'limited', 300_000);
  // A Claude session has a limit of its own.
  s.ask(steps.a, 'claude', 300_000);
  await s.turn();
  expect(s.sent).toHaveLength(2);
  expect(s.ledger()).toHaveLength(2);
  expect(
    s
      .retries()
      .map(({ destination, state, reason }) => [destination, state, reason])
      .sort(),
  ).toEqual([a, key].map((id) => [id, 'stopped', 'input-too-long']).sort());
  // The connections still take questions that fit.
  s.ask(steps.a, 'small');
  await s.turn();
  expect(s.sent.at(-1)).toEqual({ to: a, check: 'small' });
});

test('a new kind of connection needs no change to the sender', async () => {
  const kind = 'made-up-provider';
  let sends = 0;
  const { s } = await three({
    adapters: (adapters) => ({
      ...adapters,
      // No program version, model list, answer cap or exact size.
      [kind]: {
        logins: {
          signIn: async () => true,
          list: async () => [],
          forget: async () => true,
        },
        inspect: async () => ({
          kind: 'matching',
          value: { identity: 'made-up', label: 'Made up', models: null },
        }),
        prepare: async () => ({
          size: { value: 1, unit: 'tokens', exact: false },
          keyPresent: true,
          close() {},
          async send(permit) {
            if (!permit.use()) return { status: 'unavailable' };
            sends++;
            return {
              status: 'response',
              finishedAtMs: Date.now(),
              body: '{"ok":true}',
              tokens: {
                input: null,
                output: null,
                cacheRead: null,
                cacheWrite: null,
              },
              delivery: { handoff: 'confirmed' },
            };
          },
        }),
      },
    }),
  });
  const id = await s.signIn('made-up', [], kind);
  const { version } = s.connection(id);
  await s.change({
    kind: 'typed-models',
    id,
    expectedVersion: version,
    models: ['made-up-model'],
  });
  await s.configure({
    checks: { 'grouping-pair': await s.profile(id, 'made-up-model') },
  });
  s.ask('grouping-pair', 'new');
  await s.turn();
  expect(sends).toBe(1);
  expect(s.published).toEqual(['new']);
});
