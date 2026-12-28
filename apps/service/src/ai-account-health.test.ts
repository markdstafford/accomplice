import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { connectionById, connectionModels, type Recipe } from '@accomplice/ai';
import { modelInputWait } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { openSend } from './ai-send-ledger.js';
import {
  aiService,
  everyStep,
  expectNothingOpen,
  haiku,
  sendBarrier,
  type AiService,
} from './ai-service.test-support.js';

let service: AiService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});

/** One Claude account for every check. */
async function account(path?: string) {
  const s = (service = aiService({ ...(path && { path }) }));
  const id = await s.signIn('seat');
  await s.configure({ main: await s.profile(id, haiku!), enabled: true });
  s.jobs.start();
  await s.turn();
  return { s, id };
}
const checks = (s: AiService) => s.sent.map(({ check }) => check);
const gone = { kind: 'unavailable' } as const;
const lost = { kind: 'ambiguous' } as const;
const complete = { kind: 'complete', text: '{"ok":true}' } as const;
const wrong = { kind: 'identity-or-billing', handedOff: true } as const;

test('an account that is out of reach when the service starts keeps its choices', async () => {
  const { s, id } = await account();
  const configuration = () => s.writer.read({ kind: 'configuration' }).body;
  const before = configuration();
  s.db.transaction((tx) => {
    const connection = connectionById(tx.db, id)!;
    openSend(tx, {
      id: 'interrupted',
      connectionId: id,
      binding: connection.activeBinding!,
      generation: connection.generation,
      basis: 'interrupted',
      input: 'interrupted',
      recipe: 'properties',
    });
  });
  s.shows(id, gone);
  // The start of the service closes the lost send and looks at the account.
  s.db.transaction((tx) => s.dispatch.runtime.settleUnowned(tx));
  s.ask('properties', 'one');
  await s.turn(5000);
  expect(s.looks).toContain(id);
  expect(s.sent).toEqual([]);
  expect(s.connection(id)).toMatchObject({
    state: 'active',
    reason: 'not-responding',
    nextCheckAtMs: expect.any(Number),
  });
  s.matches(id, 'seat');
  await s.turn(60_000);
  expect(checks(s)).toEqual(['one']);
  expect(configuration()).toEqual(before);
});

test('a look that cannot be saved is repeated ever more slowly', async () => {
  const { s, id } = await account();
  s.shows(id, gone);
  s.ask('properties', 'one');
  await s.turn();
  s.disk.full = true;
  s.looks.length = 0;
  await s.turn(15_000);
  expect(s.looks).toHaveLength(1);
  await s.turn(15_000);
  expect(s.looks).toHaveLength(2);
  // 15 s, 30 s, 1 min, 2 min and 4 min, then every 5 min.
  await s.turn(3_600_000);
  expect(s.looks.length).toBeGreaterThan(12);
  expect(s.looks.length).toBeLessThan(18);
  s.disk.full = false;
  s.matches(id, 'seat');
  await s.turn(300_000);
  expect(checks(s)).toEqual(['one']);
  expect(s.connection(id)).toMatchObject({ reason: null, nextCheckAtMs: null });
});

test('a used-up allowance is waited out, and one check tries the account first', async () => {
  const { s, id } = await account();
  s.answers.claude = () => ({ kind: 'quota' });
  s.ask('properties', 'one');
  await s.turn();
  expect(s.connection(id)).toMatchObject({
    reason: 'allowance-reached',
    review: null,
  });
  for (const check of ['two', 'three']) s.ask('properties', check);
  await s.turn();
  expect(checks(s)).toEqual(['one']);

  const answer = Promise.withResolvers<void>();
  s.answers.claude = async () => {
    await answer.promise;
    return complete;
  };
  await s.turn(60_000);
  expect(s.sent).toHaveLength(2);
  expect(s.published).toEqual([]);
  answer.resolve();
  await s.turn();
  expect(s.published.sort()).toEqual(['one', 'three', 'two']);
  expect(s.sent).toHaveLength(4);
  expect(s.connection(id)).toMatchObject({ reason: null });
  // The answer that was refused cost nothing against the question.
  expect(s.usage().map(({ outcome }) => outcome)).toEqual([
    'failed',
    'success',
    'success',
    'success',
  ]);
});

test('already released retries share one recovery trial and stop behind its refusal', async () => {
  const { s, id } = await account();
  s.answers.claude = () => ({ kind: 'quota' });
  s.ask('properties', 'first');
  await s.turn();
  for (const key of ['second', 'third', 'fourth']) s.ask('properties', key);
  await s.turn();
  expect(s.sent).toHaveLength(1);
  const releases = s.retries().filter(({ state }) => state === 'waiting');
  expect(releases).toHaveLength(4);

  // Model releases accumulated before the pause. Reaching the session's
  // trial state must not let their carriers race through the permit together.
  s.db.transaction((tx) => {
    tx.db.run(sql`UPDATE ai_check_retry SET state = 'released', batch = 1
      WHERE destination = ${id} AND state = 'waiting'`);
    for (const { logicalKey } of releases)
      s.jobs.unblock(tx, modelInputWait(logicalKey));
    s.dispatch.runtime.observed(tx, {
      id,
      generation: connectionById(tx.db, id)!.generation,
      value: { kind: 'matching', value: s.account('seat') },
    });
  });

  const reply = Promise.withResolvers<{ kind: 'quota' }>();
  s.answers.claude = () => reply.promise;
  try {
    await s.turn(5_000);
    expect(s.sent).toHaveLength(2);
    expect(
      s.ledger().filter(({ status }) => status === 'possible'),
    ).toHaveLength(1);
  } finally {
    reply.resolve({ kind: 'quota' });
  }
  await s.turn();
  expect(s.sent).toHaveLength(2);
  expectNothingOpen(s);
  expect(s.connection(id)).toMatchObject({ reason: 'allowance-reached' });
});

const [hour, day] = [3_600_000, 24 * 3_600_000];
test('a used-up allowance waits until Claude says that it ends', async () => {
  const { s, id } = await account();
  const resetsAtMs = Date.now() + 5 * hour;
  s.answers.claude = () => ({ kind: 'quota', resetsAtMs });
  s.ask('properties', 'one');
  await s.turn();
  expect(s.connection(id)).toMatchObject({
    reason: 'allowance-reached',
    nextCheckAtMs: resetsAtMs,
  });
  s.looks.length = 0;
  await s.turn(4 * hour);
  expect(s.looks).toEqual([]);
  expect(s.sent).toHaveLength(1);

  // Try now asks at once. The same refusal waits for the same time.
  await s.act(id, 'recheck');
  await s.turn();
  expect(s.sent).toHaveLength(2);
  expect(s.connection(id)).toMatchObject({
    reason: 'allowance-reached',
    nextCheckAtMs: resetsAtMs,
  });

  // A refusal after that time, without a new one, waits the usual delay.
  await s.turn(resetsAtMs - Date.now() + 1000);
  expect(s.sent).toHaveLength(3);
  const { reason, nextCheckAtMs } = s.connection(id);
  expect(reason).toBe('allowance-reached');
  expect(nextCheckAtMs).toBeGreaterThan(Date.now());
  expect(nextCheckAtMs! - Date.now()).toBeLessThanOrEqual(300_000);
  s.answers.claude = () => complete;
  await s.turn(300_000);
  expect(s.published).toEqual(['one']);
  expect(s.connection(id)).toMatchObject({ reason: null });
});

test.each([
  ['passed', -1000],
  ['is more than a week away', 8 * day + hour],
])('an end time that %s is ignored', async (_, ahead) => {
  const { s, id } = await account();
  s.answers.claude = () => ({
    kind: 'quota',
    resetsAtMs: Date.now() + ahead,
  });
  s.ask('properties', 'one');
  await s.turn();
  const { reason, nextCheckAtMs } = s.connection(id);
  expect(reason).toBe('allowance-reached');
  expect(nextCheckAtMs! - Date.now()).toBeLessThanOrEqual(15_000);
});

const unreadable = { kind: 'complete', text: 'no' } as const;

test('a check that owes a second try keeps it through a used-up allowance', async () => {
  const { s, id } = await account();
  const limit = Promise.withResolvers<{ kind: 'quota' }>();
  const answer = Promise.withResolvers<typeof unreadable>();
  s.answers.claude = (_to, check) =>
    check === 'limit' ? limit.promise : answer.promise;
  s.ask('properties', 'limit');
  s.ask('properties', 'one');
  await s.turn();
  limit.resolve({ kind: 'quota' });
  await s.turn(0);
  answer.resolve(unreadable);
  await s.turn(0);
  expect(s.connection(id)).toMatchObject({ reason: 'allowance-reached' });
  s.answers.claude = (_to, check) => (check === 'one' ? unreadable : complete);
  await s.turn(3_600_000);
  // The second try is used once. After that the question waits for a day.
  expect(checks(s).filter((check) => check === 'one')).toHaveLength(2);
  expect(s.published).toEqual(['limit']);
  s.answers.claude = () => complete;
  await s.turn(24 * 3_600_000);
  expect(s.published).toEqual(['limit', 'one']);
});

test('a second try that meets a new outage does not keep its place', async () => {
  const { s, id } = await account();
  s.answers.claude = () => lost;
  for (const check of ['one', 'two']) s.ask('properties', check);
  await s.turn();
  expect(s.connection(id)).toMatchObject({ reason: 'not-responding' });
  const answers = new Map(
    ['one', 'two'].map((check) => [
      check,
      Promise.withResolvers<typeof unreadable | { kind: 'quota' }>(),
    ]),
  );
  s.answers.claude = (_to, check) => answers.get(check)?.promise ?? complete;
  s.sent.length = 0;
  s.ask('properties', 'fresh');
  s.matches(id, 'seat');
  await s.act(id, 'recheck');
  await s.turn(60_000);
  expect(checks(s).sort()).toEqual(['fresh', 'one', 'two']);
  answers.get('one')!.resolve({ kind: 'quota' });
  await s.turn(0);
  answers.get('two')!.resolve(unreadable);
  await s.turn(0);
  s.answers.claude = () => complete;
  for (const check of ['three', 'four', 'five']) s.ask('properties', check);
  await s.turn(3_600_000);
  expect(s.published.sort()).toEqual(
    ['fresh', 'one', 'two', 'three', 'four', 'five'].sort(),
  );
  expect(s.retries()).toEqual([]);
});

test('a different account sends nothing until the first one is back', async () => {
  const { s, id } = await account();
  s.matches(id, 'somebody-else');
  s.ask('properties', 'one');
  await s.turn(60_000);
  expect(s.connection(id)).toMatchObject({ reason: 'account-changed' });
  await s.act(id, 'recheck');
  await s.turn(3_600_000);
  expect(s.sent).toEqual([]);
  s.matches(id, 'seat');
  await s.act(id, 'recheck');
  await s.turn();
  expect(checks(s)).toEqual(['one']);
  expect(s.published).toEqual(['one']);
});

test('an answer that could not be saved is asked for again without a restart', async () => {
  const { s, id } = await account();
  s.db.transaction((tx) =>
    tx.db
      .run(sql`CREATE TEMP TRIGGER fail_settlement BEFORE UPDATE ON main.ai_usage
      WHEN OLD.outcome = 'started'
      BEGIN SELECT RAISE(ABORT, 'synthetic isolated write failure'); END`),
  );
  const job = s.ask('properties', 'one');
  await s.turn(25);
  const gates = () => s.writer.read({ kind: 'storage-gates' }).body;
  expect(checks(s)).toEqual(['one']);
  expect(s.state(job)).toBe('blocked');
  expect(gates()).toEqual([id]);
  expect(s.retries()).toMatchObject([{ state: 'sending' }]);

  s.db.transaction((tx) => tx.db.run(sql`DROP TRIGGER fail_settlement`));
  await s.turn(1000);
  expect(gates()).toEqual([]);
  expect(s.retries()).toMatchObject([
    { reason: 'storage', phase: 1, state: 'waiting' },
  ]);
  expect(s.published).toEqual([]);
  // The account is looked at first. Then the question goes out once more.
  await s.turn(60_000);
  expect(checks(s)).toEqual(['one', 'one']);
  expect(s.published).toEqual(['one']);
  expect(s.retries()).toEqual([]);
  expectNothingOpen(s);
});

test('one check that gets no answer does not stop the account, and two do', async () => {
  const { s, id } = await account();
  s.answers.claude = () => lost;
  s.ask('properties', 'one');
  await s.turn(5000);
  // Its prompt retry is lost as well, and it is still one check.
  expect(checks(s)).toEqual(['one', 'one']);
  expect(s.connection(id)).toMatchObject({ reason: null });
  s.ask('properties', 'two');
  await s.turn();
  expect(s.connection(id)).toMatchObject({ reason: 'not-responding' });
});

test('after an outage, a new check goes before the ones that met it', async () => {
  const { s, id } = await account();
  s.answers.claude = () => lost;
  s.ask('properties', 'slow');
  s.ask('properties', 'also-slow');
  await s.turn();
  expect(s.connection(id)).toMatchObject({ reason: 'not-responding' });
  s.shows(id, gone);
  s.ask('properties', 'fresh');
  await s.turn();
  s.sent.length = 0;

  const answer = Promise.withResolvers<void>();
  s.answers.claude = async () => {
    await answer.promise;
    return complete;
  };
  s.matches(id, 'seat');
  await s.act(id, 'recheck');
  await s.turn();
  expect(checks(s)).toEqual(['fresh']);
  answer.resolve();
  await s.turn(60_000);
  expect(checks(s).sort()).toEqual(['also-slow', 'fresh', 'slow']);
  expect(s.published).toHaveLength(3);
});

test('a send from the wrong account waits for the owner, not for a look', async () => {
  const { s, id } = await account();
  s.answers.claude = () => wrong;
  s.ask('properties', 'one');
  await s.turn();
  const { review, version } = s.connection(id);
  expect(s.connection(id)).toMatchObject({
    reason: 'review-required',
    review: { ready: false },
  });
  expect(s.ledger()).toMatchObject([{ status: 'held' }]);
  s.answers.claude = () => complete;
  const end = (call: string, expectedVersion: number) =>
    s.edit({ kind: 'review-hold', id, call, expectedVersion });

  // The account has not been looked at since.
  expect((await end(review!.call, version)).status).toBe(409);
  await s.act(id, 'recheck');
  await s.turn(24 * 3_600_000);
  expect(s.connection(id)).toMatchObject({
    reason: 'review-required',
    review: { ready: true },
  });
  expect(s.sent).toHaveLength(1);

  // Another send, or a page that has gone stale, ends nothing.
  const current = s.connection(id).version;
  expect((await end('another-call', current)).status).toBe(409);
  expect((await end(review!.call, current + 1)).status).toBe(409);
  expect(s.ledger()).toMatchObject([{ status: 'held' }]);
  expect((await end(review!.call, current)).status).toBe(200);
  await s.turn(5000);
  expect(checks(s)).toEqual(['one', 'one']);
  expect(s.published).toEqual(['one']);
});

/** Ask these checks and hold every answer. Later calls succeed. */
async function inFlight(s: AiService, ...asked: string[]) {
  const waiting = new Map(
    asked.map((check) => [check, Promise.withResolvers<typeof wrong>()]),
  );
  s.answers.claude = (_to, check) => waiting.get(check)?.promise ?? complete;
  for (const check of asked) s.ask('properties', check);
  await s.turn();
  expect(checks(s).sort()).toEqual([...asked].sort());
  return async (check: string) => {
    waiting.get(check)!.resolve(wrong);
    waiting.delete(check);
    await s.turn(0);
  };
}
/** A send may wait only for a review that the owner can see. */
const held = (s: AiService) =>
  s.ledger().filter(({ status }) => status === 'held').length;
async function endReview(s: AiService, id: string) {
  const { review, version } = s.connection(id);
  expect(review).toMatchObject({ ready: true });
  await s.change({
    kind: 'review-hold',
    id,
    call: review!.call,
    expectedVersion: version,
  });
  expect(s.connection(id)).toMatchObject({ reason: null, review: null });
  expect(held(s)).toBe(0);
}

test('signing in again to the same account does not lose a late review', async () => {
  const { s, id } = await account();
  const answer = await inFlight(s, 'one');
  await s.browse(await s.open(id), 'seat');
  await answer('one');
  expect(s.connection(id)).toMatchObject({
    reason: 'review-required',
    review: { ready: false },
  });
  expect(held(s)).toBe(1);
  await s.act(id, 'recheck');
  await endReview(s, id);
  await s.turn(5000);
  expect(s.published).toEqual(['one']);
});

test('a late review counts after another check found the account signed out', async () => {
  const { s, id } = await account();
  const answer = await inFlight(s, 'one');
  s.folders.delete(s.login(id));
  s.ask('properties', 'two');
  await s.turn();
  expect(s.connection(id)).toMatchObject({ reason: 'sign-in-required' });
  await s.browse(await s.open(id), 'seat');
  await answer('one');
  expect(s.connection(id)).toMatchObject({ reason: 'review-required' });
  await s.act(id, 'recheck');
  await endReview(s, id);
  await s.turn(5000);
  expect(s.published.sort()).toEqual(['one', 'two']);
});

test('a late review of an account that was replaced or disconnected holds nothing', async () => {
  const { s, id } = await account();
  const answer = await inFlight(s, 'one', 'two');
  await s.browse(await s.open(id), 'other');
  await s.decide(id, 'confirm-account');
  await answer('one');
  expect(s.connection(id)).toMatchObject({ reason: null, review: null });
  expect(s.ledger()[0]).toMatchObject({ status: 'settled' });
  await s.turn(5000);
  expect(s.published).toEqual(['one']);
  await s.act(id, 'disconnect');
  await answer('two');
  expect(held(s)).toBe(0);
});

test('one review covers two calls that come back before it is ended', async () => {
  const { s, id } = await account();
  const answer = await inFlight(s, 'one', 'two');
  await answer('one');
  await answer('two');
  expect(held(s)).toBe(2);
  await s.act(id, 'recheck');
  await endReview(s, id);
  await s.turn(5000);
  expect(s.published.sort()).toEqual(['one', 'two']);
});

test('a call that comes back after a review was ended needs its own', async () => {
  const { s, id } = await account();
  const answer = await inFlight(s, 'one', 'two');
  await answer('one');
  const first = s.connection(id).review!.call;
  await s.act(id, 'recheck');
  await endReview(s, id);
  await answer('two');
  expect(s.connection(id)).toMatchObject({ reason: 'review-required' });
  expect(s.connection(id).review!.call).not.toBe(first);
  await s.act(id, 'recheck');
  await endReview(s, id);
  await s.turn(5000);
  expect(s.published.sort()).toEqual(['one', 'two']);
});

test('a start frees a send that is held without a review', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'accomplice-held-'));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'test.db');
  const { s, id } = await account(path);
  const answer = await inFlight(s, 'one');
  await answer('one');
  s.db.transaction((tx) =>
    tx.db.run(sql`UPDATE ai_connections SET pause = NULL WHERE id = ${id}`),
  );
  await s.turn(60_000);
  expect(held(s)).toBe(1);
  expect(s.published).toEqual([]);
  const login = s.login(id);
  await s.close();
  const next = (service = aiService({ path }));
  next.folders.add(login);
  next.matches(id, 'seat');
  next.jobs.start();
  await next.turn(60_000);
  expect(held(next)).toBe(0);
  expect(next.published).toEqual(['one']);
});

test('a question that comes back while its send is under review is asked once that ends', async () => {
  const { s, id } = await account();
  const answer = await inFlight(s, 'one');
  await answer('one');
  // Another account takes the step. The question changes, then changes back.
  const other = await moveTo(s, 'other');
  s.ask('properties', 'one', 1);
  await s.turn(5000);
  expect(s.published).toEqual(['one']);
  s.ask('properties', 'one');
  await s.turn(60_000);
  expect(s.sent.map(({ to }) => to)).toEqual([id, other]);
  await s.act(id, 'recheck');
  await endReview(s, id);
  await s.turn(5000);
  expect(s.sent.map(({ to }) => to)).toEqual([id, other, other]);
  expect(s.published).toEqual(['one', 'one']);
});

/** A second account takes every step. */
async function moveTo(s: AiService, name: string) {
  const other = await s.signIn(name);
  await s.configure({ main: await s.profile(other, haiku!) });
  return other;
}

test('a start asks again after a send that its next account never saw', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'accomplice-moved-'));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const path = join(folder, 'test.db');
  const { s, id } = await account(path);
  s.answers.claude = () => lost;
  s.ask('properties', 'one');
  await s.turn(0);
  const other = await moveTo(s, 'other');
  await s.turn(5000);
  // The process ends with an earlier request for this still at the provider.
  const [row] = s.retries();
  expect(row).toMatchObject({ destination: other, state: 'waiting' });
  s.db.transaction((tx) => {
    const connection = connectionById(tx.db, id)!;
    openSend(tx, {
      id: 'interrupted',
      connectionId: id,
      binding: connection.activeBinding!,
      generation: connection.generation,
      basis: row!.basis,
      input: row!.input,
      recipe: 'properties',
    });
  });
  s.db.transaction((tx) => s.dispatch.runtime.retries.wake(tx, other));
  await s.turn();
  const login = s.login(other);
  await s.close();
  const next = (service = aiService({ path }));
  next.folders.add(login);
  next.matches(other, 'other');
  next.jobs.start();
  await next.turn(2 * 3_600_000);
  expectNothingOpen(next);
  expect(next.published).toEqual(['one']);
});

test('a permit that its lost attempt never used does not keep the question waiting', async () => {
  const barrier = sendBarrier();
  const s = (service = aiService({ adapters: barrier.hold }));
  const id = await s.addKey();
  await s.configure({ main: await s.profile(id, 'api-model'), enabled: true });
  s.jobs.start();
  await s.turn();
  // Its producer asks again when its saved time comes.
  s.dispatch.runtime.retries.rebindProducer = (tx, { jobKey }) =>
    s.jobs.enqueue(tx, {
      type: 'fixture.check',
      key: jobKey,
      payload: { recipe: 'properties', check: 'one', extra: 0 },
    });
  barrier.close();
  s.ask('properties', 'one');
  await s.turn();
  await barrier.arrived();
  // The process stalls past the lease of the last attempt this work has.
  s.db.transaction((tx) =>
    tx.db.run(sql`UPDATE jobs SET attempts = 3 WHERE state = 'running'`),
  );
  vi.setSystemTime(Date.now() + 600_000);
  await s.turn(10_000);
  expect(s.retries()).toMatchObject([{ state: 'waiting' }]);
  barrier.open();
  await s.turn(3_600_000);
  expectNothingOpen(s);
  expect(s.published).toEqual(['one']);
});

test('models that resolve to one name are saved once', async () => {
  const s = (service = aiService());
  const id = await s.signIn('seat', [haiku!, haiku!]);
  expect(
    s.db.read((r) => connectionModels(r, id)).map(({ modelId }) => modelId),
  ).toEqual([haiku]);
});

test('no step sends while AI is off, and each sends once it is on', async () => {
  const { s } = await account();
  await s.configure({ enabled: false });
  for (const step of everyStep) s.ask(step as Recipe, step);
  await s.turn(24 * 3_600_000);
  expect(s.sent).toEqual([]);
  expect(s.probes).toEqual([]);
  await s.configure({ enabled: true });
  await s.turn(5000);
  expect(checks(s).sort()).toEqual([...everyStep].sort());
});
