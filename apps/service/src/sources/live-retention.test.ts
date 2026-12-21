import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import {
  ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  readSlackSource,
  registerSourceChanges,
  slackEventReceipts,
  sourceMessageBodies,
  sourceMessages,
  sourceReactionOrder,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  SlackIntake,
  SlackSession,
  slackTime,
  type LiveEvent,
} from '@accomplice/source-slack';

const retention = 30 * 86_400_000;
const minute = 60_000;

function retentionFixture() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const at = Date.now();
  const folder = mkdtempSync(join(tmpdir(), 'slack-expiry-'));
  const file = join(folder, 'fixture.sqlite');
  const sourceId = randomUUID();
  let binding = 'test-original-pair';
  let wallOffset = 0;
  const runtime: { close(): Promise<void> }[] = [];
  const identity = {
    appId: 'APP',
    workspaceId: 'TTEAM',
    workspaceName: 'Fixture',
    workspaceDomain: 'fixture',
    slackUserId: 'UUSER',
    slackUserDisplayName: null,
    grantedScopes: [],
  };

  function open() {
    const db = new ApplicationDatabase(file, () => Date.now());
    db.migrate();
    registerSourceChanges(db);
    const jobs = new Jobs(db, {
      clock: {
        now: () => Date.now(),
        timer(delay, callback) {
          const timer = setTimeout(callback, delay);
          return () => clearTimeout(timer);
        },
      },
    });
    jobs.defineDestination('slack.users.conversations', {
      ratePerSecond: 100,
      maxInFlight: 1,
      burst: 1,
    });
    const properties = new Properties(db, jobs);
    const records = new CommonRecords(db, properties, jobs);
    properties.seal();
    const session = new SlackSession(
      db,
      () => 'user-slot',
      async () => ({ kind: 'retry' }),
      () => Date.now() + wallOffset,
    );
    const intake = new SlackIntake(
      session,
      jobs,
      records,
      () => binding,
      () => Date.now() - at,
    );
    const place = { sourceId, identifier: 'CFIXTURE' };
    db.transaction((tx) => {
      if (!readSlackSource(tx.db)) {
        writeSlackConnection(tx, sourceId, identity, at, false);
        writeSourceHealth(tx, sourceId, initialHealth(at), at);
        intake.changed(tx, readSlackSource(tx.db)!, 'connected');
        records.access(
          tx,
          {
            place,
            viewer: identity.slackUserId,
            visible: true,
            sourceVersion: { kind: 'snapshot', sequence: 1 },
          },
          at,
        );
      } else intake.boot(tx);
    });
    function attach() {
      const current = intake.execute({ kind: 'open', sourceId, binding });
      if (current.kind !== 'opened')
        throw new Error('Synthetic socket did not open');
      return (event: LiveEvent) =>
        intake.execute({
          kind: 'event',
          sourceId,
          binding,
          connection: current.connection,
          event,
        }).kind;
    }
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      const stopped = jobs.stop();
      await vi.advanceTimersByTimeAsync(10);
      await stopped;
      db.close();
    };
    runtime.push({ close });
    return {
      db,
      attach,
      close,
      start: () => jobs.start(),
      receipts: () => db.read((d) => d.select().from(slackEventReceipts).all()),
      repair: () => {
        binding = 'test-repaired-pair';
        db.transaction((tx) =>
          intake.changed(tx, readSlackSource(tx.db)!, 'connected'),
        );
      },
      tx: (work: (tx: DatabaseTransaction) => void) => db.transaction(work),
    };
  }
  return {
    at,
    sourceId,
    open,
    offset: (delta: number) => {
      wallOffset = delta;
    },
    close: async () => {
      try {
        for (const item of runtime.reverse()) await item.close();
      } finally {
        vi.useRealTimers();
        rmSync(folder, { recursive: true, force: true });
      }
    },
  };
}

const account = (id: string, at: number): LiveEvent => ({
  kind: 'account',
  eventId: id,
  time: at,
  revision: slackTime(at),
  member: { id: 'UDEMO', real_name: 'Synthetic' },
});

test('receipt expiry recurs in bounded batches, survives real reopen/repair and preserves ordering evidence', async () => {
  const f = retentionFixture();
  try {
    const first = f.open();
    const event = first.attach();
    for (let i = 0; i < 100; i++)
      expect(event(account('Ev' + i, f.at))).toBe('ack');
    expect(
      event({
        kind: 'message',
        eventId: 'EvStoredBody',
        time: f.at,
        revision: slackTime(f.at),
        place: 'CFIXTURE',
        message: {
          ts: slackTime(f.at - 2000),
          text: 'Stored through receipt expiry',
        },
      }),
    ).toBe('ack');
    const bodySnapshot = (db: ApplicationDatabase) =>
      db.readCommitted((d) => ({
        original: d.select().from(sourceMessages).get(),
        normalized: d.select().from(sourceMessageBodies).get(),
      }));
    const before = bodySnapshot(first.db);
    expect(before).toMatchObject({
      original: { text: 'Stored through receipt expiry', deleted: false },
      normalized: { markdown: 'Stored through receipt expiry' },
    });
    const removal: LiveEvent = {
      kind: 'reaction',
      eventId: 'EvRemoval',
      time: f.at,
      revision: slackTime(f.at),
      place: 'CFIXTURE',
      target: slackTime(f.at - 1000),
      user: 'UDEMO',
      reaction: 'eyes',
      present: false,
    };
    expect(event(removal)).toBe('ack');
    const future = account('EvFuture', f.at + 5 * minute - 1);
    expect(event(future)).toBe('ack');
    expect(
      first.receipts().find((x) => x.eventId === future.eventId)?.expiresAt,
    ).toBe(future.time + retention);
    first.tx((tx) => {
      first.db.changeLog.prune(tx, f.at + minute, 10_000);
    });
    expect(first.receipts()).toHaveLength(103);
    await first.close();

    vi.setSystemTime(f.at + retention - 2 * minute);
    const second = f.open();
    second.repair();
    expect(second.attach()(removal)).toBe('duplicate');
    second.start();
    await vi.advanceTimersByTimeAsync(2 * minute - 1);
    expect(second.receipts()).toHaveLength(103);
    await vi.advanceTimersByTimeAsync(1);
    expect(second.receipts()).toHaveLength(3);
    expect(second.receipts().some((x) => x.eventId === future.eventId)).toBe(
      true,
    );
    await second.close();

    const third = f.open();
    third.start();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(third.receipts().map((x) => x.eventId)).toEqual([future.eventId]);
    expect(bodySnapshot(third.db)).toEqual(before);
    expect(
      third.db.read((d) => d.select().from(sourceReactionOrder).all()),
    ).toEqual([
      expect.objectContaining({
        identifier: 'CFIXTURE/' + removal.target,
        revision: removal.revision,
        present: false,
      }),
    ]);
    const deliver = third.attach();
    const head = third.db.changeLog.head();
    expect(deliver(removal)).toBe('ignored');
    expect(
      deliver({
        kind: 'revoked',
        eventId: 'EvExpiredRevoke',
        user: true,
        revision: removal.revision,
        time: f.at,
      }),
    ).toBe('ignored');
    expect(third.db.changeLog.head()).toBe(head);
    expect(
      third.db.read((d) => readSlackSource(d)?.health.accessIssue),
    ).toBeNull();
  } finally {
    await f.close();
  }
}, 15_000);

test('an implausible wall jump cannot make a not-yet-expired receipt eligible for pruning', async () => {
  const f = retentionFixture();
  try {
    const initial = f.open();
    const entry = account('EvClock', f.at);
    expect(initial.attach()(entry)).toBe('ack');
    await initial.close();
    vi.setSystemTime(f.at + retention - 3 * minute);
    const resumed = f.open();
    resumed.start();
    await vi.advanceTimersByTimeAsync(minute);
    f.offset(2 * 86_400_000);
    // The second maintenance call has a wall time past expiry, but elapsed
    // monotonic time proves the forward jump did not actually happen.
    await vi.advanceTimersByTimeAsync(minute);
    expect(resumed.receipts()).toEqual([
      expect.objectContaining({ eventId: entry.eventId }),
    ]);
    f.offset(0);
    await resumed.close();
    const restored = f.open();
    expect(restored.attach()(entry)).toBe('duplicate');
    restored.start();
    await vi.advanceTimersByTimeAsync(2 * minute);
    expect(
      restored.db.read((d) =>
        d
          .select()
          .from(slackEventReceipts)
          .where(eq(slackEventReceipts.eventId, entry.eventId))
          .get(),
      ),
    ).toBeUndefined();
  } finally {
    await f.close();
  }
}, 15_000);
