import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { PassThrough, Readable } from 'node:stream';
import { expect, test, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { Jobs, noDomainGuards, type WorkerClock } from '@accomplice/jobs';
import {
  ApplicationDatabase,
  readViewReadFence,
  trackPreviewContentChanges,
} from '@accomplice/store';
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
  downloadEmoji,
  type SlackReadTransport,
} from '@accomplice/source-slack';
import { logSlackHistory } from './history-log.js';

const minute = 60_000;
const day = 86_400_000;
const asset = 'https://emoji.slack-edge.com/made-up/shipit.gif';
const otherAsset = 'https://a.slack-edge.com/made-up/other.gif';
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
  async to(time = this.ms, settled: () => boolean = () => true) {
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
      else if (settled()) return;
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
  const log = { info: vi.fn(), debug: vi.fn() };
  const refusals = () =>
    log.info.mock.calls
      .map(([fields]) => fields)
      .filter((fields) => fields.code === 'emoji-picture-refused');
  const demand = (name: string, place?: string) =>
    db.transaction(({ db }) => {
      db.run(sql`INSERT INTO source_emoji (id, shortcode, workspace_id, source_id, place_identifier)
        VALUES (${name}, ${name}, ${place ? null : 'TTEST'}, ${place ? id : null}, ${place ?? null})`);
    });
  const saved = () =>
    db.readCommitted((db) =>
      db.all<{
        asset: string;
        original: Buffer | null;
        outcome: string;
        version: number | null;
      }>(
        sql`SELECT asset_key AS asset, original, outcome, version FROM slack_emoji_picture ORDER BY asset_key`,
      ),
    );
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
      (event) => logSlackHistory(log, event),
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
      async stop(interrupt = false) {
        const stopped = jobs.stop();
        await clock.to(clock.now() + (interrupt ? jobs.tuning.drainMs : 0));
        await stopped;
      },
    };
  };
  return {
    db,
    id,
    start,
    pictures,
    clock,
    intakeOrder,
    demand,
    saved,
    refusals,
  };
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

function catalog(
  names: Record<string, string>,
): Awaited<ReturnType<SlackReadTransport>> {
  return { kind: 'page', page: { method: 'emoji.list', names } };
}

test('a DM-only anchor gains demand when home proof arrives; append discovery finds a new name without another list', async () => {
  const list = vi
    .fn<SlackReadTransport>()
    .mockResolvedValue(catalog({ shipit: asset, later: otherAsset }));
  const { db, id, start, clock, demand, pictures, saved } = harness(list);
  trackPreviewContentChanges(db, [], () => []);
  db.transaction(({ db }) => {
    db.run(sql`INSERT INTO source_places (id, source_id, identifier, source_version, material_version, type, dm_peer)
      VALUES ('dm', ${id}, 'DTEST', '{}', 1, 'dm', 'UPEER')`);
    db.run(sql`INSERT INTO source_place_access (source_id, place, viewer, visible, source_version)
      VALUES (${id}, 'DTEST', 'USELF', 1, '{}')`);
    db.run(sql`INSERT INTO source_accounts (id, source_id, identifier, source_version, material_version, kind, home_workspace)
      VALUES ('self', ${id}, 'USELF', '{}', 1, 'human', 'TTEST'),
             ('peer', ${id}, 'UPEER', '{}', 1, 'human', NULL)`);
  });
  demand('shipit', 'DTEST');
  const worker = start();
  try {
    const started = clock.now();
    await clock.to();
    expect(pictures).not.toHaveBeenCalled();
    db.transaction(({ db }) =>
      db.run(
        sql`UPDATE source_accounts SET home_workspace='TTEST' WHERE id='peer'`,
      ),
    );
    await clock.to(started + minute - 1);
    expect(pictures).not.toHaveBeenCalled();
    await clock.to(started + minute);
    expect(saved()).toMatchObject([
      { asset, original: gif, outcome: 'picture' },
    ]);

    demand('later', 'DTEST');
    await clock.to(started + 2 * minute - 1);
    expect(pictures).toHaveBeenCalledTimes(1);
    await clock.to(started + 2 * minute);
    expect(pictures.mock.calls.map(([address]) => address)).toEqual([
      asset,
      otherAsset,
    ]);
    expect(saved()).toHaveLength(2);
    expect(list).toHaveBeenCalledOnce();
  } finally {
    await worker.stop();
    db.close();
  }
});

test('a failed address waits for daily retry through minutes, Recheck and restart; daily revalidation sends saved validators', async () => {
  const list = vi
    .fn<SlackReadTransport>()
    .mockResolvedValue(catalog({ shipit: asset }));
  const { db, start, clock, demand, pictures, saved, refusals } = harness(list);
  demand('shipit');
  pictures.mockResolvedValueOnce({ kind: 'retry' });
  let worker = start();
  try {
    const started = clock.now();
    await clock.to();
    expect(saved()).toEqual([
      { asset, original: null, outcome: 'retry', version: null },
    ]);
    await clock.to(started + 4 * minute);
    worker.trigger('recheck');
    await clock.to();
    expect(list).toHaveBeenCalledTimes(2);
    await worker.stop();
    worker = start();
    await clock.to(started + day - 1);
    expect(pictures).toHaveBeenCalledOnce();

    await clock.to(started + day);
    expect(list).toHaveBeenCalledTimes(3);
    expect(pictures).toHaveBeenCalledTimes(2);
    const [verified] = saved();
    expect(verified).toEqual({
      asset,
      original: gif,
      outcome: 'picture',
      version: 1,
    });
    pictures.mockResolvedValueOnce({ kind: 'unchanged' });
    await clock.to(started + 2 * day - 1);
    expect(pictures).toHaveBeenCalledTimes(2);
    await clock.to(started + 2 * day);
    expect(list).toHaveBeenCalledTimes(4);
    expect(pictures).toHaveBeenCalledTimes(3);
    expect(pictures).toHaveBeenLastCalledWith(
      asset,
      expect.objectContaining({ etag: '"invented"' }),
      expect.any(AbortSignal),
      clock.now,
    );
    expect(saved()).toEqual([{ ...verified, outcome: 'unchanged' }]);
    expect(refusals()).toEqual([]);
  } finally {
    await worker.stop();
    db.close();
  }
});

test('recovers a retained old refusal on the normal daily pass without conditional headers', async () => {
  const list = vi
    .fn<SlackReadTransport>()
    .mockResolvedValue(catalog({ _x_: asset }));
  const { db, id, start, clock, demand, pictures, saved, refusals } =
    harness(list);
  const frame = Buffer.from(gif.subarray(19, -1));
  frame[3] = 4; // Keep both colors opaque so alternating frames visibly differ.
  frame[4] = 10;
  const white = Buffer.from(frame);
  white[20] = 0x4c; // Clear, white pixel, end (the first frame has a black pixel).
  const still = Buffer.concat([gif.subarray(0, 19), frame, gif.subarray(-1)]);
  const animation = Buffer.concat([
    gif.subarray(0, 19),
    ...Array.from({ length: 134 }, (_, i) => (i % 2 ? white : frame)),
    gif.subarray(-1),
  ]);
  const send = vi.fn<NonNullable<Parameters<typeof downloadEmoji>[4]>>(
    async () =>
      streamReply(Readable.from([animation]), 200, { etag: '"checked"' }),
  );
  pictures.mockImplementation((address, validators, signal, now) =>
    downloadEmoji(address, validators, signal, now, send),
  );
  const worker = start();
  try {
    const started = clock.now();
    const due = started + day;
    await clock.to(); // Establish the retained binding and catalog without demand.
    db.transaction(({ db }) =>
      db.run(sql`
        INSERT INTO slack_emoji_picture
          (source_id, asset_key, outcome, try_again_after, etag, modified, version, original, still)
        VALUES (${id}, ${asset}, 'unavailable', ${due}, NULL, NULL, NULL, NULL, NULL)`),
    );
    demand('_x_');
    expect(saved()).toEqual([
      { asset, outcome: 'unavailable', version: null, original: null },
    ]);
    await clock.to(started + 4 * minute);
    // Resume one discovery interval before the deadline so the worker's
    // next minute wake lands on the ordinary daily boundary.
    clock.ms = due - minute;
    await clock.to(due - 1);
    expect(send).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledOnce();
    expect(refusals()).toEqual([]);

    const fence = db.readCommitted(readViewReadFence);
    await clock.to(due, () => saved()[0]?.version === 1);
    expect(list).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledExactlyOnceWith(
      asset,
      { 'accept-encoding': 'identity' },
      expect.any(AbortSignal),
    );
    expect(saved()).toEqual([
      { asset, outcome: 'picture', version: 1, original: animation },
    ]);
    expect(
      db.readCommitted((db) =>
        db.get(
          sql`SELECT still, etag, try_again_after AS due FROM slack_emoji_picture`,
        ),
      ),
    ).toEqual({ still, etag: '"checked"', due: due + day });
    expect(db.readCommitted(readViewReadFence)).toEqual(fence);
    expect(refusals()).toEqual([]);
  } finally {
    await worker.stop();
    db.close();
  }
});

test('logs one fixed rule for a committed refusal per daily pass, not per matching anchor', async () => {
  const list = vi
    .fn<SlackReadTransport>()
    .mockResolvedValue(catalog({ shipit: asset, alias: 'alias:shipit' }));
  const { db, start, clock, demand, pictures, saved, refusals } = harness(list);
  demand('shipit');
  demand('alias');
  pictures.mockImplementation((address, validators, signal, now) =>
    downloadEmoji(address, validators, signal, now, async () =>
      streamReply(Readable.from([Buffer.from('GIF89a')]), 200, {
        etag: '"private-fixture"',
      }),
    ),
  );
  const worker = start();
  const line = {
    stage: 'slack-emoji',
    code: 'emoji-picture-refused',
    rule: 'gif-invalid',
  };
  try {
    const started = clock.now();
    await clock.to(started, () => saved()[0]?.outcome === 'unavailable');
    expect(saved()).toEqual([
      { asset, outcome: 'unavailable', version: null, original: null },
    ]);
    expect(refusals()).toEqual([line]);
    await clock.to(started + 4 * minute);
    clock.ms = started + day - minute;
    await clock.to(started + day - 1);
    expect(pictures).toHaveBeenCalledOnce();
    expect(refusals()).toEqual([line]);
    await clock.to(started + day, () => refusals().length === 2);
    expect(pictures).toHaveBeenCalledTimes(2);
    expect(refusals()).toEqual([line, line]);
  } finally {
    await worker.stop();
    db.close();
  }
});

test('does not log a refusal discarded after losing access', async () => {
  const list = vi
    .fn<SlackReadTransport>()
    .mockResolvedValue(catalog({ shipit: asset }));
  const { db, start, clock, demand, pictures, saved, refusals } = harness(list);
  const response =
    Promise.withResolvers<Awaited<ReturnType<typeof downloadEmoji>>>();
  demand('shipit');
  pictures.mockImplementationOnce(() => response.promise);
  const worker = start();
  try {
    await clock.to(clock.now(), () => pictures.mock.calls.length === 1);
    db.transaction((tx) =>
      writeObservedSlackScopes(tx, readSlackSource(tx.db)!, []),
    );
    response.resolve({ kind: 'unavailable', rule: 'gif-invalid' });
    await clock.to();
    expect(saved()).toEqual([]);
    expect(refusals()).toEqual([]);
  } finally {
    response.resolve({ kind: 'retry' });
    await worker.stop(true);
    db.close();
  }
});

test('a picture HTTP 429 persists the shared floor across restart and blocks Recheck and another address', async () => {
  const list = vi
    .fn<SlackReadTransport>()
    .mockResolvedValue(catalog({ shipit: asset, other: otherAsset }));
  const { db, start, clock, demand, pictures, saved, refusals } = harness(list);
  demand('shipit');
  demand('other');
  pictures.mockImplementationOnce((address, validators, signal, now) =>
    downloadEmoji(address, validators, signal, now, async () =>
      streamReply(Readable.from([]), 429, { 'retry-after': '90' }),
    ),
  );
  let worker = start();
  try {
    const started = clock.now();
    await clock.to();
    expect(saved()).toEqual([
      { asset, original: null, outcome: 'limited', version: null },
    ]);
    await clock.to(started + minute);
    worker.trigger('recheck');
    await clock.to();
    await worker.stop();
    worker = start();
    await clock.to(started + 90_000 - 1);
    expect(list).toHaveBeenCalledOnce();
    expect(pictures).toHaveBeenCalledOnce();

    await clock.to(started + 90_000);
    expect(list).toHaveBeenCalledTimes(2);
    expect(pictures.mock.calls.map(([address]) => address)).toEqual([
      asset,
      otherAsset,
    ]);
    expect(saved()).toMatchObject([
      { asset: otherAsset, original: gif, outcome: 'picture' },
      { asset, original: null, outcome: 'limited' },
    ]);
    expect(refusals()).toEqual([]);
  } finally {
    await worker.stop();
    db.close();
  }
});

test.each([0, 1])(
  'stops at or before 64 MiB and reconsiders on the daily pass (extra bytes: %s)',
  async (extra) => {
    const capacity = 64 * 1024 * 1024;
    const unit = 128 * 1024;
    const list = vi.fn<SlackReadTransport>();
    const { db, id, start, clock, demand, pictures } = harness(list);
    const occupied = capacity - gif.length + extra;
    const names = Object.fromEntries(
      Array.from({ length: capacity / unit }, (_, i) => [
        'cached-' + i,
        'https://emoji.slack-edge.com/made-up/cached/' + i,
      ]),
    );
    list.mockResolvedValue(
      catalog({ ...names, shipit: asset, other: otherAsset }),
    );
    // Seed persisted size accounting (both variants) without allocating 64 MiB.
    db.transaction(({ db }) => {
      for (const [i, address] of Object.values(names).entries()) {
        const bytes = Math.min(unit, occupied - i * unit);
        db.run(sql`INSERT INTO slack_emoji_picture
        (source_id, asset_key, original_size, still_size, outcome, try_again_after)
        VALUES (${id}, ${address}, ${bytes - 1}, 1, 'picture', 0)`);
      }
    });
    demand('shipit');
    demand('other');
    const meter = () =>
      db.readCommitted((db) => ({
        used: db.get<{ n: number | null }>(
          sql`SELECT sum(original_size + still_size) AS n FROM slack_emoji_picture`,
        )!.n,
        stop: db.get<{ stopped: number }>(
          sql`SELECT capacity_stop AS stopped FROM slack_emoji_refresh`,
        )!.stopped,
      }));
    const worker = start();
    try {
      const started = clock.now();
      await clock.to(started, () => meter().stop === 1);
      expect(pictures.mock.calls.map(([address]) => address)).toEqual([asset]);
      expect(meter()).toEqual({ used: extra ? occupied : capacity, stop: 1 });
      await clock.to(started + 4 * minute);
      expect(pictures).toHaveBeenCalledOnce();

      // Catalog cleanup frees space; downloads still wait for the daily pass.
      list.mockResolvedValue(catalog({ shipit: asset, other: otherAsset }));
      worker.trigger('recheck');
      await clock.to();
      expect(meter()).toEqual({ used: extra ? null : gif.length, stop: 1 });
      expect(pictures).toHaveBeenCalledOnce();
      await clock.to(started + day + 1_000);
      expect(meter()).toEqual({ used: 2 * gif.length, stop: 0 });
      expect(pictures.mock.calls.map(([address]) => address)).toEqual([
        asset,
        asset,
        otherAsset,
      ]);
    } finally {
      await worker.stop();
      db.close();
    }
  },
);

test('a committed list removes a name and supersedes a changed target before the replacement bytes arrive', async () => {
  const list = vi.fn<SlackReadTransport>().mockResolvedValue(
    catalog({
      removed: asset,
      shipit: asset,
      keeper: asset,
    }),
  );
  const { db, start, clock, demand, pictures } = harness(list);
  demand('removed');
  demand('shipit');
  demand('keeper');
  const replacement =
    Promise.withResolvers<Awaited<ReturnType<typeof downloadEmoji>>>();
  const active = () =>
    db.readCommitted((db) =>
      db.all<{ name: string; asset: string; version: number | null }>(sql`
        SELECT c.shortcode AS name, c.asset_key AS asset, p.version FROM slack_emoji_catalog c
        LEFT JOIN slack_emoji_picture p ON p.source_id=c.source_id AND p.asset_key=c.asset_key
        ORDER BY c.shortcode`),
    );
  const worker = start();
  try {
    await clock.to();
    expect(active()).toEqual(
      ['keeper', 'removed', 'shipit'].map((name) => ({
        name,
        asset,
        version: 1,
      })),
    );
    list.mockResolvedValue(catalog({ shipit: otherAsset, keeper: asset }));
    pictures.mockImplementationOnce(() => replacement.promise);
    await clock.to(clock.now() + 5_000);
    worker.trigger('recheck');
    await clock.to();
    expect(pictures.mock.calls.map(([address]) => address)).toEqual([
      asset,
      otherAsset,
    ]);
    expect(active()).toEqual([
      { name: 'keeper', asset, version: 1 },
      { name: 'shipit', asset: otherAsset, version: null },
    ]);
    replacement.resolve({
      kind: 'picture',
      image: checkEmojiImage(gif)!,
      validators: { etag: null, modified: null },
    });
    await clock.to();
    expect(active()).toEqual([
      { name: 'keeper', asset, version: 1 },
      { name: 'shipit', asset: otherAsset, version: 2 },
    ]);
  } finally {
    replacement.resolve({ kind: 'retry' });
    await worker.stop(true);
    db.close();
  }
});

function streamReply(
  stream: Readable,
  statusCode = 200,
  headers: IncomingMessage['headers'] = {},
  complete = true,
) {
  return Object.assign(stream, {
    statusCode,
    headers,
    complete,
  }) as unknown as IncomingMessage;
}

test('restart after an interrupted picture stream starts from byte zero without publishing partial bytes', async () => {
  const list = vi
    .fn<SlackReadTransport>()
    .mockResolvedValue(catalog({ shipit: asset }));
  const { db, start, clock, demand, pictures, saved } = harness(list);
  demand('shipit');
  const partial = new PassThrough();
  partial.write(gif.subarray(0, 16));
  const send = vi
    .fn<NonNullable<Parameters<typeof downloadEmoji>[4]>>()
    .mockResolvedValueOnce(streamReply(partial, 200, {}, false))
    .mockImplementation(async () =>
      streamReply(Readable.from([gif.subarray(0, 16), gif.subarray(16)])),
    );
  pictures.mockImplementation((address, validators, signal, now) =>
    downloadEmoji(address, validators, signal, now, send),
  );
  let worker = start();
  try {
    await clock.to();
    expect(send).toHaveBeenCalledOnce();
    expect(partial.readableLength).toBe(0);
    expect(saved()).toEqual([]);
    await worker.stop(true);
    expect(partial.destroyed).toBe(true);
    expect(saved()).toEqual([]);

    worker = start();
    await clock.to(clock.now() + 2_000);
    expect(list).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith(
      asset,
      { 'accept-encoding': 'identity' },
      expect.any(AbortSignal),
    );
    expect(saved()).toEqual([
      { asset, original: gif, outcome: 'picture', version: 1 },
    ]);
  } finally {
    await worker.stop(true);
    db.close();
  }
});
