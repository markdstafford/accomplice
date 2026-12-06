import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { Jobs } from '@accomplice/jobs';
import {
  normalizePropertyDefinition,
  type ItemRef,
} from '@accomplice/properties';
import { ApplicationDatabase, readLogHead } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { conversationCatalog } from './catalog.js';
import { groupId } from './grouping.js';
import { known, pending } from './membership.js';
import {
  groupedPlacements,
  ViewProjectionWriter,
  viewMemberPage,
  viewMembers,
  viewOwner,
  viewSettled,
} from './projection.js';

const clock = {
  now: () => Date.now(),
  timer(delay: number, run: () => void) {
    const timer = setTimeout(run, delay);
    return () => clearTimeout(timer);
  },
};
const base = {
  itemKind: 'conversation',
  origin: 'rule',
  scope: 'shared',
} as const;
const catalog = conversationCatalog((name) => {
  if (name === 'topics')
    return normalizePropertyDefinition({
      ...base,
      name,
      kind: 'reference',
      targetKind: 'topic',
      multiple: true,
    });
  return normalizePropertyDefinition({
    ...base,
    name,
    kind: name === 'startedAt' || name === 'lastActivityAt' ? 'date' : 'text',
  });
});
const first = { itemKind: 'conversation', itemId: 'first' };
const second = { itemKind: 'conversation', itemId: 'second' };
const third = { itemKind: 'conversation', itemId: 'third' };
const topic = (itemId: string) => ({ itemKind: 'topic', itemId });
async function stop(jobs: Jobs) {
  const stopped = jobs.stop();
  await vi.advanceTimersByTimeAsync(
    jobs.tuning.drainMs + jobs.tuning.abortGraceMs + 1,
  );
  await stopped;
}
const lastActivity = Date.parse('2026-03-08T08:00:00Z');

test('the writer settles one item with multiple occurrences, including after a pin, rename, arrival, and decision', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(lastActivity);
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  const jobs = new Jobs(db, { clock });
  const topics = new Map([
    [first.itemId, [topic('launch'), topic('docs')]],
    [second.itemId, [topic('launch')]],
    [third.itemId, [topic('docs')]],
  ]);
  const names = new Map([
    ['launch', 'Launch'],
    ['docs', 'Docs'],
  ]);
  const suppressed = new Set<string>();
  const rows = [first, second];
  const writer = new ViewProjectionWriter(db, jobs, {
    catalog,
    refs: () => rows,
    read: () => ({
      visible: () => true,
      referenceName: ({ itemId }) => names.get(itemId),
      read: (ref: ItemRef) => ({
        ref,
        suppressed: suppressed.has(ref.itemId),
        choice: null,
        value: (name) => {
          if (name === 'topics') return known(topics.get(ref.itemId)!);
          if (name === 'hasActivitySinceOpened') return known(true);
          if (name === 'attention') return known('input');
          if (name === 'lastActivityAt')
            return known(lastActivity + (ref.itemId === 'third' ? 100 : 0));
          return pending();
        },
      }),
    }),
  });
  const id = 'local-all';
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(100);
    expect(db.read((db) => viewSettled(db, viewOwner))).toBe(true);
  };
  const groups = () => db.read((db) => groupedPlacements(db, id));
  const items = (view = id) =>
    db.read((db) => viewMembers(db, view).map(({ itemId }) => itemId));
  const patches = (patch: Parameters<typeof writer.patch>[2]) =>
    db.transaction((tx) => writer.patch(tx, id, patch));
  jobs.start();
  try {
    await settle();
    expect(patches({ group: 'topics' }).kind).toBe('saved');
    await settle();
    expect(items()).toEqual(['first', 'second']);
    expect(groups().map(({ items }) => items)).toEqual([
      [first],
      [first, second],
    ]);
    const initial = groups();
    const beforePin = db.read(readLogHead).head;
    expect(patches({ pinned: true }).kind).toBe('saved');
    expect(db.read((db) => viewSettled(db, viewOwner))).toBe(true);
    expect(db.read(readLogHead).head).toBe(beforePin + 1);
    expect(groups()).toEqual(initial);
    db.transaction((tx) => {
      names.set('docs', 'Z documentation');
      writer.referenceChanged(tx, 'topic');
    });
    await settle();
    expect(groups()).toEqual([initial[1], initial[0]]);
    db.transaction((tx) => {
      rows.push(third);
      writer.changed(tx, 'third', false, false);
    });
    await settle();
    expect(items()).toEqual(['third', 'first', 'second']);
    expect(items('local-todo')).toContain('third');
    db.transaction((tx) => {
      suppressed.add('first');
      writer.changed(tx, 'first', false, true);
    });
    await settle();
    expect(items()).toEqual(['third', 'second']);
    expect(groups().map(({ items }) => items)).toEqual([[second], [third]]);
  } finally {
    await stop(jobs);
    db.close();
    vi.useRealTimers();
  }
});

test('a small dirty batch moves only changed placements when ranks have room, and can rebalance a dense upgrade', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  const claims: string[] = [];
  const jobs = new Jobs(db, {
    clock,
    log: (event) => {
      if (event.event === 'claim' && event.key?.startsWith('views.reconcile:'))
        claims.push(event.key);
    },
  });
  const rows = Array.from({ length: 80 }, (_, index) => ({
    itemKind: 'conversation',
    itemId: 'r-' + index,
  }));
  const times = new Map(
    rows.map(({ itemId }, index) => [itemId, 1000 + index]),
  );
  const read = vi.fn((ref: ItemRef) => ({
    ref,
    suppressed: false,
    choice: null,
    value: (name: string) =>
      name === 'lastActivityAt'
        ? known(times.get(ref.itemId)!)
        : name === 'attention'
          ? known('input')
          : pending(),
  }));
  const writer = new ViewProjectionWriter(db, jobs, {
    catalog,
    refs: () => rows,
    read: () => ({ visible: () => true, read }),
  });
  jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(100);
    expect(db.read((db) => viewSettled(db, viewOwner))).toBe(true);
    const installed = db.read((db) => viewMembers(db, 'local-all'));
    claims.length = 0;
    read.mockClear();
    db.transaction((tx) => {
      times.set('r-0', 2000);
      times.set('r-1', 2001);
      writer.changed(tx, 'r-0', false, false);
      writer.changed(tx, 'r-1', false, false);
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(claims).toEqual(['views.reconcile:local:build']);
    expect(db.read((db) => viewSettled(db, viewOwner))).toBe(true);
    expect(
      db.read((db) =>
        viewMembers(db, 'local-all')
          .slice(0, 4)
          .map(({ itemId }) => itemId),
      ),
    ).toEqual(['r-1', 'r-0', 'r-79', 'r-78']);
    expect(
      new Set(read.mock.calls.map(([ref]) => ref.itemId)).size,
    ).toBeLessThan(rows.length / 2);
    const reordered = db.read((db) => viewMembers(db, 'local-all'));
    expect(reordered.slice(2)).toEqual(installed.slice(0, -2));
    expect(
      db.read((db) =>
        viewMemberPage(db, 'local-all', reordered[1]!.ordinal, 2),
      ),
    ).toEqual(reordered.slice(2, 4));

    // Simulate the contiguous ordinals saved by the old writer. An insert
    // before rank zero has no room and must rebalance without a collision.
    db.transaction((tx) => {
      const denseOrder = reordered.map(({ itemId }) => itemId);
      tx.db.run(sql`UPDATE view_membership SET ordinal = ordinal + 10000000
        WHERE view_id = 'local-all'`);
      tx.db.run(sql`UPDATE view_membership SET ordinal = (
        SELECT key FROM json_each(${JSON.stringify(denseOrder)})
        WHERE value = view_membership.item_id
      ) WHERE view_id = 'local-all'`);
      times.set('r-78', 2002);
      writer.changed(tx, 'r-78', false, false);
    });
    await vi.advanceTimersByTimeAsync(100);
    const rebalanced = db.read((db) => viewMembers(db, 'local-all'));
    expect(rebalanced.map(({ itemId }) => itemId)).toEqual([
      'r-78',
      ...reordered
        .filter(({ itemId }) => itemId !== 'r-78')
        .map(({ itemId }) => itemId),
    ]);
    expect(rebalanced[0]!.ordinal).toBeGreaterThan(0);
  } finally {
    await stop(jobs);
    db.close();
    vi.useRealTimers();
  }
});

test('a durable calendar job moves date groups at local midnight and recomputes after an offline day', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const folder = mkdtempSync(join(tmpdir(), 'grouped-views-calendar-'));
  const filename = join(folder, 'calendar.sqlite');
  const start = Date.parse('2026-03-09T06:59:00Z');
  vi.setSystemTime(start);
  let zone = 'America/Los_Angeles';
  function open() {
    const db = new ApplicationDatabase(filename);
    db.migrate();
    const jobs = new Jobs(db, { clock });
    const writer = new ViewProjectionWriter(db, jobs, {
      catalog,
      now: Date.now,
      zone: () => zone,
      refs: () => [first],
      read: () => ({
        visible: () => true,
        read: (ref) => ({
          ref,
          suppressed: false,
          choice: null,
          value: (name) =>
            name === 'lastActivityAt'
              ? known(lastActivity + 3 * 3600_000)
              : pending(),
        }),
      }),
    });
    jobs.start();
    return { db, jobs, writer };
  }
  let running = open();
  const group = () =>
    running.db.read((db) => groupedPlacements(db, 'local-all')[0]?.id);
  const bucket = (id: string) => groupId('lastActivityAt', ['value', id]);
  try {
    await vi.advanceTimersByTimeAsync(100);
    running.db.transaction((tx) =>
      running.writer.patch(tx, 'local-all', { group: 'lastActivityAt' }),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(group()).toBe(bucket('0'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(group()).toBe(bucket('1'));
    // At the same instant Hawaii is still on Sunday. Move the deadline and
    // recompute the projection without touching a row or its activity.
    running.db.transaction((tx) => {
      zone = 'Pacific/Honolulu';
      running.writer.zoneChanged(tx);
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(group()).toBe(bucket('0'));
    await stop(running.jobs);
    running.db.close();
    vi.setSystemTime(Date.parse('2026-03-11T15:00:00Z'));
    running = open();
    await vi.advanceTimersByTimeAsync(100);
    expect(group()).toBe(bucket('3')); // Monday starts the week; Sunday is now Last week.
  } finally {
    await stop(running.jobs);
    running.db.close();
    rmSync(folder, { force: true, recursive: true });
    vi.useRealTimers();
  }
});
