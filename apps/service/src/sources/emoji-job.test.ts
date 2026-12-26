import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { Jobs, noDomainGuards, type WorkerClock } from '@accomplice/jobs';
import { ApplicationDatabase, readViewReadFence } from '@accomplice/store';
import {
  initialHealth,
  readSlackSource,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
  writeObservedSlackScopes,
} from '@accomplice/sources';
import {
  SlackEmojiJob,
  SlackSession,
  checkEmojiImage,
  type SlackReadTransport,
} from '@accomplice/source-slack';

const day = 86_400_000;
const asset = 'https://emoji.slack-edge.com/made-up/shipit.gif';
const gif = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
  'base64',
);
class Clock implements WorkerClock {
  ms = 100_000;
  #events = new Map<symbol, { at: number; run: () => void }>();
  now = () => this.ms;
  timer(delay: number, run: () => void) {
    const key = Symbol();
    this.#events.set(key, { at: this.ms + delay, run });
    return () => {
      this.#events.delete(key);
    };
  }
  async to(time = this.ms) {
    for (let i = 0; i < 20_000; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const next = [...this.#events.entries()].sort(
        (a, b) => a[1].at - b[1].at,
      )[0];
      if (next && next[1].at <= time) {
        this.#events.delete(next[0]);
        this.ms = Math.max(this.ms, next[1].at);
        next[1].run();
      } else if (this.ms < time) this.ms = time;
      else return;
    }
    throw new Error('Emoji worker never yielded');
  }
}
function harness(read: SlackReadTransport) {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  registerSourceChanges(db);
  const clock = new Clock(),
    id = randomUUID();
  db.transaction((tx) => {
    writeSlackConnection(
      tx,
      id,
      {
        workspaceId: 'TTEST',
        workspaceName: 'Test',
        workspaceDomain: 'fixture',
        slackUserId: 'USELF',
        slackUserDisplayName: null,
        appId: 'ATEST',
        grantedScopes: ['emoji:read'],
      },
      clock.now(),
      false,
    );
    writeSourceHealth(tx, id, initialHealth(clock.now()), clock.now());
  });
  const pictures = vi.fn<
    typeof import('@accomplice/source-slack').downloadEmoji
  >(async () => ({
    kind: 'picture',
    image: checkEmojiImage(gif)!,
    validators: { etag: '"invented"', modified: null },
  }));
  const intakeOrder: string[] = [];
  const start = () => {
    const jobs = new Jobs(db, {
      clock,
      syntheticInternalTypes: ['fixture.intake'],
    });
    jobs.defineJobType({
      type: 'fixture.intake',
      payload: z.strictObject({ name: z.string() }),
      keyFor: ({ name }) => 'fixture.intake:' + name,
      priorityClass: 'live',
      debounceMs: 0,
      maxWaitMs: 0,
      retry: { kind: 'never' },
      onLeaseExpired: 'dead',
      handler: (ctx, { name }) => {
        ctx.commitIfCurrent(noDomainGuards, () => {
          intakeOrder.push(name);
        });
      },
    });
    jobs.defineDestination('slack.emoji.list', {
      ratePerSecond: 0.25,
      burst: 1,
      maxInFlight: 1,
    });
    const session = new SlackSession(
      db,
      () => 'private-test-slot',
      read,
      clock.now,
    );
    const emoji = new SlackEmojiJob(session, jobs, pictures);
    jobs.start();
    return {
      intake: (name: string) =>
        db.transaction((tx) =>
          jobs.enqueue(tx, {
            type: 'fixture.intake',
            key: 'fixture.intake:' + name,
            payload: { name },
          }),
        ),
      trigger: (kind: Parameters<typeof emoji.configure>[1]) =>
        db.transaction((tx) => emoji.configure(tx, kind)),
      async stop() {
        const stopped = jobs.stop();
        await clock.to();
        await stopped;
      },
    };
  };
  return { db, start, pictures, clock, intakeOrder };
}

test('a finished failure is durable: startup, minute checks, Recheck, reconnect and daily are distinct triggers', async () => {
  const list = vi.fn<SlackReadTransport>(async () => ({ kind: 'retry' }));
  const { db, start, clock } = harness(list);
  let worker = start();
  try {
    const started = clock.now();
    await clock.to();
    expect(list).toHaveBeenCalledTimes(1);
    await clock.to(started + 4 * 60_000);
    expect(list).toHaveBeenCalledTimes(1);
    await worker.stop();
    worker = start();
    await clock.to();
    expect(list).toHaveBeenCalledTimes(1);
    await clock.to(started + day);
    expect(list).toHaveBeenCalledTimes(2);
    await clock.to(clock.now() + 5_000);
    worker.trigger('recheck');
    worker.trigger('recheck');
    await clock.to();
    expect(list).toHaveBeenCalledTimes(3);
    await clock.to(clock.now() + 5_000);
    worker.trigger('reconnect');
    await clock.to();
    expect(list).toHaveBeenCalledTimes(4);
  } finally {
    await worker.stop();
    db.close();
  }
});

test('first-list rate limit is finished, a blocked ordinary trigger survives, and private alias downloads are shared', async () => {
  const list = vi
    .fn<SlackReadTransport>()
    .mockResolvedValueOnce({ kind: 'rate-limited', retryAt: null })
    .mockResolvedValue({
      kind: 'page',
      page: {
        method: 'emoji.list',
        names: { shipit: asset, shipped: 'alias:shipit' },
      },
    });
  const { db, start, clock, pictures } = harness(list);
  db.transaction(({ db }) =>
    db.run(sql`INSERT INTO source_emoji (id,shortcode,workspace_id)
    VALUES ('a','shipit','TTEST'), ('b','shipped','TTEST'), ('c','shipit','TOTHER')`),
  );
  let worker = start();
  try {
    const initial = clock.now();
    await clock.to(initial + 60_001);
    expect(list).toHaveBeenCalledTimes(1);
    expect(pictures).not.toHaveBeenCalled();
    list.mockResolvedValueOnce({
      kind: 'rate-limited',
      retryAt: clock.now() + 60_000,
    });
    worker.trigger('recheck');
    await clock.to();
    expect(list).toHaveBeenCalledTimes(2);
    await clock.to(clock.now() + 10_000);
    worker.trigger('reconnect');
    const fence = db.readCommitted(readViewReadFence);
    await worker.stop();
    worker = start();
    await clock.to(initial + 120_000);
    expect(list).toHaveBeenCalledTimes(2);
    await clock.to(initial + 120_001);
    expect(list).toHaveBeenCalledTimes(3);
    expect(pictures).toHaveBeenCalledTimes(1);
    expect(db.readCommitted(readViewReadFence)).toEqual(fence);
    const bytes = db.readCommitted((read) =>
      read.get<{ original: Buffer }>(
        sql`SELECT original FROM slack_emoji_picture`,
      ),
    );
    expect(bytes?.original).toEqual(gif);
    // An unchanged grant refresh does not download the same verified address.
    await clock.to(clock.now() + 5000);
    worker.trigger('recheck');
    await clock.to();
    expect(pictures).toHaveBeenCalledTimes(1);
  } finally {
    await worker.stop();
    db.close();
  }
});

test('recovers an interrupted list once, but does not repeat an interrupted recovery', async () => {
  const list = vi.fn<SlackReadTransport>(async () => ({ kind: 'retry' }));
  const { db, start, clock } = harness(list);
  let worker = start();
  try {
    await clock.to();
    await worker.stop();
    db.transaction(({ db }) =>
      db.run(sql`UPDATE slack_emoji_refresh SET last_finished=NULL,
      started=${clock.now()}, recovered=0`),
    );
    worker = start();
    await clock.to();
    expect(list).toHaveBeenCalledTimes(2);
    await worker.stop();
    db.transaction(({ db }) =>
      db.run(sql`UPDATE slack_emoji_refresh SET last_finished=NULL,
      started=${clock.now()}, recovered=1`),
    );
    worker = start();
    await clock.to();
    expect(list).toHaveBeenCalledTimes(2);
    await worker.stop();
    worker = start();
    await clock.to(clock.now() + day - 1);
    expect(list).toHaveBeenCalledTimes(2);
    await clock.to(clock.now() + 1);
    expect(list).toHaveBeenCalledTimes(3);
  } finally {
    await worker.stop();
    db.close();
  }
});

test('optional missing_scope clears the grant without altering Slack health or retrying until verified again', async () => {
  const list = vi.fn<SlackReadTransport>(async () => ({
    kind: 'optional-unavailable',
  }));
  const { db, start, clock } = harness(list);
  const health = db.readCommitted(readSlackSource)?.health;
  const worker = start();
  try {
    await clock.to();
    expect(db.readCommitted(readSlackSource)?.identity.grantedScopes).toEqual(
      [],
    );
    expect(db.readCommitted(readSlackSource)?.health).toEqual(health);
    worker.trigger('recheck');
    await clock.to(clock.now() + day);
    expect(list).toHaveBeenCalledTimes(1);
    db.transaction((tx) =>
      writeObservedSlackScopes(tx, readSlackSource(tx.db)!, ['emoji:read']),
    );
    worker.trigger('verified');
    await clock.to();
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    await worker.stop();
    db.close();
  }
});

test('a 20,000-name catalog replaces atomically while live-class intake runs, and terminal failure keeps the map', async () => {
  const listing =
    Promise.withResolvers<Awaited<ReturnType<SlackReadTransport>>>();
  const list = vi
    .fn<SlackReadTransport>(() => listing.promise)
    .mockResolvedValueOnce({
      kind: 'page',
      page: { method: 'emoji.list', names: { shipit: asset } },
    });
  const { db, start, clock, intakeOrder } = harness(list);
  const worker = start();
  try {
    await clock.to();
    const count = () =>
      db.readCommitted(
        (r) =>
          r.get<{ count: number }>(
            sql`SELECT count(*) AS count FROM slack_emoji_catalog`,
          )!.count,
      );
    expect(count()).toBe(1);
    const names = Object.fromEntries(
      Array.from({ length: 20_000 }, (_, i) => [
        'sample-' + i,
        'https://emoji.slack-edge.com/made-up/' + 'x'.repeat(358) + '/' + i,
      ]),
    );
    const serialized = Buffer.byteLength(
      JSON.stringify({ ok: true, emoji: names }),
    );
    expect(serialized).toBeLessThanOrEqual(8 * 1024 * 1024);
    await clock.to(clock.now() + 5_000);
    worker.trigger('recheck');
    await clock.to();
    const seen = new Set<number>([count()]);
    worker.intake('while-list-in-flight');
    await clock.to();
    expect(intakeOrder).toEqual(['while-list-in-flight']);
    listing.resolve({ kind: 'page', page: { method: 'emoji.list', names } });
    worker.intake('while-list-preparing');
    for (let i = 0; i < 2_000 && count() !== 20_000; i++) {
      await clock.to();
      seen.add(count());
    }
    expect(count()).toBe(20_000);
    expect(intakeOrder).toEqual([
      'while-list-in-flight',
      'while-list-preparing',
    ]);
    expect([...seen].every((value) => value === 1 || value === 20_000)).toBe(
      true,
    );

    list.mockResolvedValue({ kind: 'retry' });
    await clock.to(clock.now() + 5_000);
    worker.trigger('recheck');
    await clock.to();
    expect(count()).toBe(20_000);
    expect(list).toHaveBeenCalledTimes(3);
  } finally {
    await worker.stop();
    db.close();
  }
});
