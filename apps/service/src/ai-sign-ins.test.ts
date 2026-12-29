import { afterEach, expect, test } from 'vitest';
import { connectionById } from '@accomplice/ai';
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

/** One signed-in account that supplies the main model. */
async function account(options?: Parameters<typeof aiService>[0]) {
  const s = (service = aiService(options));
  const id = await s.signIn('first');
  await s.configure({ main: await s.profile(id, haiku!), enabled: true });
  s.jobs.start();
  await s.turn();
  return { s, id, before: s.login(id) };
}
const configuration = (s: AiService) =>
  s.writer.read({ kind: 'configuration' }).body;
const complete = { kind: 'complete', text: '{"ok":true}' } as const;

test('a first sign-in connects without another question', async () => {
  const s = (service = aiService());
  const id = await s.add('first');
  // Checking a connection cannot sign in to it.
  expect(await s.act(id, 'recheck')).toMatchObject({ status: 422 });
  const attempt = await s.open(id);
  expect(s.connection(id)).toMatchObject({
    state: 'setup',
    signIn: { attempt, state: 'waiting', expiresAtMs: Date.now() + 300_000 },
  });
  expect(s.looks).toEqual([]);
  await s.browse(attempt, 'first');
  expect(s.connection(id)).toMatchObject({
    state: 'active',
    account: 'first account',
    signIn: null,
  });
  expect([...s.folders]).toEqual([attempt]);
  // The private account identity stays private.
  expect(JSON.stringify(s.connection(id))).not.toContain('identity');
});

test('two accounts sign in and send at once from folders of their own', async () => {
  const s = (service = aiService());
  const [a, b] = [await s.add('a'), await s.add('b')];
  const [first, second] = [await s.open(a), await s.open(b)];
  await s.browse(second, 'b');
  expect(s.connection(a)).toMatchObject({ signIn: { state: 'waiting' } });
  await s.browse(first, 'a');
  await s.configure({
    main: await s.profile(a, haiku!),
    enabled: true,
    checks: { 'outcome-evidence': await s.profile(b, sonnet!) },
  });
  s.jobs.start();
  const release = Promise.withResolvers<void>();
  s.answers.claude = async () => {
    await release.promise;
    return complete;
  };
  s.ask('properties', 'one');
  s.ask('outcome-evidence', 'two');
  await s.turn();
  expect(s.sent.map(({ to }) => to).sort()).toEqual([a, b]);
  expect(s.sentAs.sort()).toEqual([first, second].sort());
  release.resolve();
  await s.turn();
  expect(s.published.sort()).toEqual(['one', 'two']);

  // Disconnecting one signs it out and touches nothing of the other.
  await s.act(a, 'disconnect');
  await s.turn(0);
  expect(s.signOut.asked).toEqual([first]);
  expect([...s.folders]).toEqual([second]);
  expect(s.login(b)).toBe(second);
});

test('signing in again to the same account keeps every choice', async () => {
  const { s, id, before } = await account();
  const saved = configuration(s);
  const attempt = await s.open(id);
  s.ask('properties', 'meanwhile');
  await s.turn();
  expect(s.published).toEqual(['meanwhile']);
  await s.browse(attempt, 'first');
  expect(s.connection(id)).toMatchObject({ state: 'active', signIn: null });
  expect(s.login(id)).toBe(attempt);
  expect(configuration(s)).toEqual(saved);
  expect(s.signOut.asked).toEqual([before]);
  s.ask('properties', 'after');
  await s.turn();
  expect(s.published).toEqual(['meanwhile', 'after']);
});

test('another account waits until the owner confirms it', async () => {
  const { s, id, before } = await account();
  const attempt = await s.open(id);
  await s.browse(attempt, 'other');
  expect(s.connection(id)).toMatchObject({
    account: 'first account',
    signIn: { attempt, state: 'confirm', account: 'other account' },
  });
  s.ask('properties', 'one');
  await s.turn();
  expect(s.published).toEqual(['one']);
  expect(s.login(id)).toBe(before);
  expect([...s.folders].sort()).toEqual([before, attempt].sort());

  expect(await s.decide(id, 'confirm-account', 'an-earlier-one')).toMatchObject(
    {
      status: 409,
    },
  );
  expect((await s.decide(id, 'confirm-account')).status).toBe(200);
  await s.turn();
  expect(s.connection(id)).toMatchObject({
    account: 'other account',
    signIn: null,
  });
  expect([...s.folders]).toEqual([attempt]);
  s.ask('properties', 'two');
  await s.turn();
  expect(s.published).toEqual(['one', 'two']);
  expect(await s.decide(id, 'confirm-account', attempt)).toMatchObject({
    status: 409,
  });
});

test.each(['first', 'other'])(
  'a permit from the old sign-in cannot be used after %s signs in',
  async (name) => {
    const barrier = sendBarrier();
    const { s, id } = await account({ adapters: barrier.hold });
    const attempt = await s.open(id);
    if (name === 'other') await s.browse(attempt, name);
    barrier.close();
    s.ask('properties', 'held');
    await s.turn();
    await barrier.arrived();
    if (name === 'other') await s.decide(id, 'confirm-account');
    else await s.browse(attempt, name);
    barrier.open();
    await s.turn(60_000);
    expect(s.sentAs).toEqual([attempt]);
    expect(s.published).toEqual(['held']);
    expectNothingOpen(s);
  },
);

test('an answer to a call from the old account settles its usage and nothing else', async () => {
  const { s, id } = await account();
  await s.browse(await s.open(id), 'other');
  const answer = Promise.withResolvers<void>();
  s.answers.claude = async () => {
    await answer.promise;
    return { ...complete, tokens: { input: 7 } };
  };
  s.ask('properties', 'one');
  await s.turn();
  expect(s.sent).toHaveLength(1);
  await s.decide(id, 'confirm-account');
  answer.resolve();
  await s.turn(0);
  expect(s.published).toEqual([]);
  expect(s.usage()).toMatchObject([{ input: 7 }]);
  expect(s.connection(id)).toMatchObject({ reason: null });
  expectNothingOpen(s);
});

test('of two sign-ins to one account, only the first connects', async () => {
  const s = (service = aiService());
  const [a, b] = [await s.add('a'), await s.add('b')];
  const [first, second] = [await s.open(a), await s.open(b)];
  await Promise.all([s.browse(first, 'same'), s.browse(second, 'same')]);
  await s.turn(0);
  expect(s.connection(a)).toMatchObject({ state: 'active', signIn: null });
  expect(s.connection(b)).toMatchObject({
    state: 'setup',
    signIn: { state: 'already-connected' },
  });
  expect([...s.folders]).toEqual([first]);
});

test('an account that was connected elsewhere meanwhile cannot be confirmed', async () => {
  const { s, id, before } = await account();
  await s.browse(await s.open(id), 'wanted');
  await s.signIn('wanted');
  expect(await s.decide(id, 'confirm-account')).toMatchObject({
    status: 409,
    body: { error: { code: 'ai_account_connected' } },
  });
  expect(s.login(id)).toBe(before);
  expect((await s.decide(id, 'cancel-sign-in')).status).toBe(200);
  expect(s.connection(id)).toMatchObject({ signIn: null, reason: null });
});

test.each([
  ['cancelled', null],
  ['refused in the browser', { state: 'failed', reason: null }],
  ['too late', { state: 'timed-out', reason: null }],
  ['unpaid', { state: 'failed', reason: 'account-unverified' }],
  ['declined at the question', null],
] as const)(
  'a sign-in that is %s leaves the old one as it was',
  async (how, ended) => {
    const { s, id, before } = await account();
    const attempt = await s.open(id);
    // One attempt at a time.
    await expect(s.open(id)).rejects.toThrow('ai_edit_conflict');
    if (how === 'too late') {
      await s.turn(299_000);
      expect(s.connection(id)).toMatchObject({ signIn: { state: 'waiting' } });
      await s.turn(1000);
    } else if (how === 'refused in the browser') {
      s.browsers.get(attempt)!(false);
      await s.turn(0);
    } else if (how === 'unpaid') {
      await s.browse(attempt, 'free', undefined, {
        kind: 'incompatible',
        reason: 'account-unverified',
      });
    } else {
      if (how === 'declined at the question') await s.browse(attempt, 'other');
      await s.decide(id, 'cancel-sign-in');
      await s.turn(0);
    }
    expect(s.browsers.size).toBe(0);
    const { signIn } = s.connection(id);
    if (ended) expect(signIn).toMatchObject(ended);
    else expect(signIn).toBeNull();
    expect([...s.folders]).toEqual([before]);
    expect(s.login(id)).toBe(before);
    s.ask('properties', 'one');
    await s.turn();
    expect(s.published).toEqual(['one']);
    await expect(s.open(id)).resolves.toBeTruthy();
  },
);

test.each([
  ['version-unsupported', false],
  // Settings that the Mac's owner does not control, or an extra plugin.
  ['isolation-unverified', false],
  ['isolation-unverified', true],
] as const)('a sign-in stopped by %s says so', async (reason, signedIn) => {
  const { s, id, before } = await account();
  const attempt = await s.open(id);
  // The sign-in ends at once, and the look afterwards says why.
  s.shown.set(attempt, { kind: 'incompatible', reason });
  s.browsers.get(attempt)!(signedIn);
  await s.turn(0);
  expect(s.connection(id).signIn).toMatchObject({
    state: 'failed',
    reason,
  });
  expect(s.reports).toEqual([['claude_sign_in_failed', attempt, reason]]);
  // The old account still works, and only the sign-in needs the version.
  expect(s.connection(id)).toMatchObject({
    reason: null,
    ...(reason === 'version-unsupported' && { requiredVersion: '2.1.328' }),
  });
  expect(s.login(id)).toBe(before);
});

test.each(['waiting', 'confirm'] as const)(
  'a stop while a sign-in is at %s ends it, and a restart forgets it',
  async (state) => {
    const { s, id, before } = await account();
    const attempt = await s.open(id);
    if (state === 'confirm') await s.browse(attempt, 'other');
    await s.http.close();
    expect(s.browsers.size).toBe(0);
    expect(s.folders.has(attempt)).toBe(state === 'confirm');
    // What a crash would have left.
    s.folders.add(attempt);
    s.restart();
    await s.turn(0);
    expect(s.connection(id)).toMatchObject({
      state: 'active',
      reason: null,
      signIn: { attempt, state: 'failed', account: null },
    });
    expect([...s.folders]).toEqual([before]);
    expect(await s.decide(id, 'confirm-account')).toMatchObject({
      status: 409,
    });
    s.ask('properties', 'one');
    await s.turn();
    expect(s.published).toEqual(['one']);
  },
);

test('a sign-out that fails is tried again, ever more slowly', async () => {
  const { s, id, before } = await account();
  s.signOut.works = false;
  await s.act(id, 'disconnect');
  await s.turn(0);
  expect(s.signOut.asked).toEqual([before]);
  expect(s.reports).toEqual([['claude_sign_out_will_retry', before]]);
  await s.turn(3_600_000);
  expect(s.signOut.asked.length).toBeGreaterThan(10);
  expect(s.signOut.asked.length).toBeLessThan(20);
  expect(s.reports).toHaveLength(1);
  s.signOut.works = true;
  await s.turn(300_000);
  expect(s.folders.size).toBe(0);
});

test('a result that cannot be saved does not open the browser again', async () => {
  const { s, id } = await account();
  const attempt = await s.open(id);
  s.disk.full = true;
  await s.browse(attempt, 'first');
  await s.turn(60_000);
  expect(s.browsers.size).toBe(0);
  expect(s.connection(id)).toMatchObject({ signIn: { state: 'waiting' } });
  s.disk.full = false;
  await s.turn(30_000);
  expect(s.login(id)).toBe(attempt);
});

test('signing in again does not end a review', async () => {
  const { s, id } = await account();
  s.answers.claude = () => ({ kind: 'identity-or-billing', handedOff: true });
  s.ask('properties', 'one');
  await s.turn();
  const { review } = s.connection(id);
  expect(review).toEqual({ call: expect.any(String), ready: false });
  await s.browse(await s.open(id), 'first');
  expect(s.connection(id)).toMatchObject({
    reason: 'review-required',
    review: { call: review!.call, ready: true },
  });
  s.answers.claude = () => complete;
  s.ask('properties', 'two');
  await s.turn(3_600_000);
  expect(s.published).toEqual([]);
  await s.change({
    kind: 'review-hold',
    id,
    expectedVersion: s.connection(id).version,
    call: review!.call,
  });
  await s.turn(3_600_000);
  expect(s.published).toContain('two');
});

test('an API provider has no sign-in, and a first sign-in is not repeated', async () => {
  const { s, id } = await account();
  const key = await s.addKey();
  const start = (target: string, kind: 'start-sign-in' | 'sign-in-again') =>
    s.edit({
      kind,
      id: target,
      expectedVersion: s.connection(target).version,
      attempt: 'any',
    });
  for (const reply of [
    await start(key, 'sign-in-again'),
    await start(id, 'start-sign-in'),
  ])
    expect(reply).toMatchObject({ status: 422 });
  expect(s.db.read((r) => connectionById(r, id))!.signIn).toBeNull();
  expect(s.browsers.size).toBe(0);
});
