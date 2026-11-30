import { expect, test, vi } from 'vitest';
import { ApplicationDatabase } from '@accomplice/store';
import { Jobs, type WorkerClock } from '@accomplice/jobs';
import {
  initialHealth,
  projectHealth,
  readSlackSource,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { destination, registerPacing } from './pacing.js';
import { retryAfter, type SlackReadTransport } from './read.js';
import { SlackSession, type Call } from './session.js';

const latest = '125.000000';
const history = {
  method: 'conversations.history',
  channel: 'C1',
  oldest: '100.000000',
  latest,
  cursor: '',
} as const;
const discovery = {
  method: 'users.conversations',
  user: 'U1',
  cursor: '',
} as const;
const direct: Call = (_key, run) =>
  Promise.resolve(run(new AbortController().signal));

test('admission floors survive session recreation, are method scoped and allocate observations only for dispatched reads', async () => {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  registerSourceChanges(db);
  let at = 10000;
  db.transaction((tx) => {
    writeSlackConnection(
      tx,
      'src',
      {
        workspaceId: 'T1',
        workspaceName: 'Test',
        workspaceDomain: 'test',
        slackUserId: 'U1',
        slackUserDisplayName: null,
        appId: 'A1',
        grantedScopes: [],
      },
      at,
      false,
    );
    writeSourceHealth(tx, 'src', initialHealth(at), at);
  });
  const transport = vi
    .fn<SlackReadTransport>()
    .mockResolvedValueOnce({ kind: 'rate-limited', retryAt: at + 30_000 })
    .mockResolvedValueOnce({
      kind: 'page',
      page: {
        method: 'users.conversations',
        rows: [],
        cursor: '',
        limited: false,
      },
    })
    .mockResolvedValueOnce({ kind: 'rate-limited', retryAt: null });
  const createSession = () =>
    new SlackSession(
      db,
      () => 'slot',
      transport,
      () => at,
    );
  const before = createSession();
  const binding = db.readCommitted((r) => before.binding(r))!;
  expect(await before.read(direct, binding, history, () => true)).toEqual({
    kind: 'wait',
    until: 40000,
  });
  at = 11_000;
  const after = createSession();
  expect(await after.read(direct, binding, history, () => true)).toEqual({
    kind: 'wait',
    until: 40000,
  });
  expect(
    await after.read(direct, binding, discovery, () => true),
  ).toMatchObject({ kind: 'observed', sequence: 2 });
  expect(transport).toHaveBeenCalledTimes(2);
  const current = () =>
    db.readCommitted((r) => projectHealth(readSlackSource(r)!.health, at));
  expect(current().rateLimitDelay?.retryAt).toBe(40000);
  at = 40001;
  expect(current().rateLimitDelay).toBeNull();
  expect(await after.read(direct, binding, history, () => true)).toEqual({
    kind: 'wait',
    until: 44001,
  });
  expect(retryAfter('22', at)).toBe(62001);
  expect(retryAfter('-1', at)).toBeNull();
  expect(retryAfter('1.2', at)).toBeNull();
  db.close();
});

test('a destination bucket refills independently for each method', async () => {
  let time = 0;
  let next = 0;
  const scheduled = new Map<number, { at: number; run: () => void }>();
  const clock: WorkerClock = {
    now: () => time,
    timer(ms, run) {
      const id = ++next;
      scheduled.set(id, { at: time + ms, run });
      return () => {
        scheduled.delete(id);
      };
    },
  };
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  const jobs = new Jobs(db, { clock });
  registerPacing(jobs);
  const signal = new AbortController().signal;
  const starts: string[] = [];
  const call = (method: 'conversations.history' | 'conversations.replies') =>
    jobs.callDestination(destination(method), signal, () => {
      starts.push(method);
    });
  await call('conversations.history');
  const second = call('conversations.history');
  await call('conversations.replies');
  expect(starts).toEqual(['conversations.history', 'conversations.replies']);
  expect([...scheduled.values()].map((timer) => timer.at)).toEqual([1500]);
  time = 1500;
  for (const [id, timer] of scheduled)
    if (timer.at <= time) {
      scheduled.delete(id);
      timer.run();
    }
  await second;
  expect(starts).toEqual([
    'conversations.history',
    'conversations.replies',
    'conversations.history',
  ]);
  db.close();
});
