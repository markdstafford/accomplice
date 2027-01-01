import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { Jobs } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import {
  normalizePropertyDefinition,
  type ItemRef,
} from '@accomplice/properties';
import { ApplicationDatabase, readLogHead } from '@accomplice/store';
import { conversationCatalog } from './catalog.js';
import { groupId } from './grouping.js';
import { known, pending } from './membership.js';
import {
  groupedPlacements,
  readViewHandoff,
  readViewLag,
  savedDefinition,
  savedView,
  ViewProjectionWriter,
  viewMembers,
  viewChange,
  viewGroupsChanged,
  viewIds,
  viewOwner,
  viewSettled,
  viewsBuilt,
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

test('views stay built while applying an item change, but not while rebuilding', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  const jobs = new Jobs(db, { clock });
  const writer = new ViewProjectionWriter(db, jobs, {
    catalog,
    publicationPosition: () => 0,
    refs: () => [first],
    read: () => ({
      visible: () => true,
      read: (ref: ItemRef) => ({
        ref,
        suppressed: false,
        choice: null,
        value: () => pending(),
      }),
    }),
  });
  const state = () =>
    db.read((db) => [viewSettled(db, viewOwner), viewsBuilt(db, viewOwner)]);
  jobs.start();
  try {
    await vi.advanceTimersByTimeAsync(100);
    expect(state()).toEqual([true, true]);
    db.transaction((tx) => writer.changed(tx, first.itemId, false, false));
    expect(state()).toEqual([false, true]);
    const lag = db.read(readViewLag);
    expect(lag.behind.map(({ view }) => view)).toEqual([...viewIds].sort());
    for (const { ready, input, applied } of lag.behind)
      expect([ready, input - applied]).toEqual([true, 1]);
    expect(lag.dirtyItems).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(state()).toEqual([true, true]);
    db.transaction((tx) => writer.sourceChanged(tx));
    expect(state()).toEqual([false, false]);
    const rebuilding = db.read(readViewLag);
    expect(rebuilding.behind.every(({ ready }) => !ready)).toBe(true);
    expect(rebuilding.recent[0]).toEqual({ kind: 'views.fenced', count: 1 });
    await vi.advanceTimersByTimeAsync(100);
    expect(state()).toEqual([true, true]);
    expect(db.read(readViewLag)).toMatchObject({ behind: [], dirtyItems: 0 });
  } finally {
    await stop(jobs);
    db.close();
    vi.useRealTimers();
  }
});

test('qualifies only committed terminal invalidations and their own reconciliation', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  const jobs = new Jobs(db, { clock });
  let publication = 0;
  const position = () => publication;
  const writer = new ViewProjectionWriter(db, jobs, {
    catalog,
    publicationPosition: position,
    refs: () => [first],
    read: () => ({
      visible: () => true,
      read: (ref: ItemRef) => ({
        ref,
        suppressed: false,
        choice: null,
        value: () => pending(),
      }),
    }),
  });
  const handoff = () => db.readCommitted((db) => readViewHandoff(db, position));
  const settle = async () => {
    await vi.advanceTimersByTimeAsync(100);
    expect(db.read((db) => viewSettled(db, viewOwner))).toBe(true);
  };
  const publish = () =>
    db.transaction((tx) => {
      writer.beforePrefixPublication(tx);
      writer.changed(tx, first.itemId, false, false);
    });
  jobs.start();
  try {
    await settle();
    const before = db.read(readLogHead);
    expect(() =>
      db.transaction((tx) => {
        writer.beforePrefixPublication(tx);
        writer.changed(tx, first.itemId, false, false);
        throw new Error('aborted publication');
      }),
    ).toThrow('aborted publication');
    expect(db.read(readLogHead)).toEqual(before);
    expect(handoff()).toBeUndefined();
    db.transaction((tx) => writer.beforePrefixPublication(tx));
    expect(handoff()).toBeUndefined();
    db.transaction((tx) => writer.changed(tx, first.itemId, false, false));
    publish();
    expect(handoff()).toBeUndefined();
    await settle();
    publish();
    const mark = handoff();
    expect(mark?.state).toBe('pending');
    const head = db.read(readLogHead).head;
    db.transaction(({ db }) =>
      db.run(
        sql`INSERT INTO config_records VALUES ('ui', 'timeZone', '"UTC"', 1, 0)`,
      ),
    );
    expect(db.read(readLogHead).head).toBe(head);
    expect(handoff()).toBeUndefined();
    await settle();
    expect(handoff()).toBeUndefined();
    publish();
    expect(handoff()?.state).toBe('pending');
    publication++;
    expect(handoff()).toBeUndefined();
    await settle();
    publish();
    db.transaction((tx) => writer.beforePrefixPublication(tx));
    expect(handoff()).toBeUndefined();
    await settle();
    publish();
    const current = handoff()!;
    expect(current.state).toBe('pending');
    expect(current.publication).not.toBe(mark?.publication);
    await settle();
    expect(handoff()).toEqual({ ...current, state: 'settled' });
    db.transaction((tx) => writer.sourceChanged(tx));
    expect(handoff()).toBeUndefined();
  } finally {
    await stop(jobs);
    db.close();
    vi.useRealTimers();
  }
});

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
  const activity = new Map([['third', 100]]);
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
            return known(lastActivity + (activity.get(ref.itemId) ?? 0));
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
    const readDefinition = (view = id) =>
      db.read((db) => savedDefinition(savedView(db, view, viewOwner)!));
    expect(readDefinition('local-todo').previewFold).toBe(2);
    expect(readDefinition('local-catch-up').previewFold).toBe(1);
    expect(readDefinition().previewFold).toBe(1);
    db.transaction(({ db }) => {
      db.run(
        sql`UPDATE views SET definition_json = json_remove(definition_json, '$.previewFold') WHERE id = ${id}`,
      );
    });
    expect(patches({ pinned: false }).kind).toBe('saved');
    expect(readDefinition()).not.toHaveProperty('previewFold');
    const beforeFold = db.changeLog.head();
    expect(
      patches({ pinnedPreviewProperties: ['title', 'state'], previewFold: 2 })
        .kind,
    ).toBe('saved');
    expect(db.changeLog.readAfter(beforeFold, 100)).toEqual([
      expect.objectContaining({
        kind: viewChange,
        data: expect.objectContaining({ event: 'settings', view: id }),
      }),
    ]);
    expect(patches({ pinnedPreviewProperties: ['state', 'title'] }).kind).toBe(
      'saved',
    );
    expect(readDefinition().previewFold).toBe(2);
    const beforeInvalid = db.changeLog.head();
    const confirmed = readDefinition();
    for (const bad of [
      { previewFold: -1 },
      { previewFold: 1.5 },
      { previewFold: 3 },
      { pinnedPreviewProperties: ['state'] },
    ])
      expect(patches(bad).kind).toBe('invalid');
    expect(readDefinition()).toEqual(confirmed);
    expect(db.changeLog.head()).toBe(beforeInvalid);
    expect(
      patches({ pinnedPreviewProperties: ['state'], previewFold: 0 }).kind,
    ).toBe('saved');
    expect(readDefinition().previewFold).toBe(0);
    expect(db.read((db) => viewSettled(db, viewOwner))).toBe(true);
    expect(groups()).toEqual(initial);
    const beforeMove = db.changeLog.head();
    db.transaction((tx) => {
      activity.set('second', 50);
      writer.changed(tx, 'second', false, false);
    });
    await settle();
    expect(items()).toEqual(['second', 'first']);
    expect(groups()[1]?.items).toEqual([second, first]);
    const moveEvents = db.changeLog.readAfter(beforeMove, 100);
    expect(moveEvents.filter(({ kind }) => kind === viewGroupsChanged)).toEqual(
      [],
    );
    expect(
      moveEvents
        .filter(
          ({ kind, data }) =>
            kind === viewChange && data.view === id && data.event === 'move',
        )
        .map(({ subjectId }) => subjectId),
    ).toEqual(['second']);
    db.transaction((tx) => {
      activity.delete('second');
      writer.changed(tx, 'second', false, false);
    });
    await settle();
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

test.each([100, 1000])(
  'a four-ref reconcile matches a full rebuild while probing only sort neighbors (%i rows)',
  async (size) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const db = new ApplicationDatabase(':memory:');
    db.migrate();
    const jobs = new Jobs(db, { clock });
    const rows = Array.from({ length: size + 1 }, (_, index) => ({
      ref: { itemKind: 'conversation', itemId: 'row-' + index },
      visible: index < size,
      suppressed: false,
      activity: index,
      unread: index % 2 === 1,
    }));
    const byId = new Map(rows.map((row) => [row.ref.itemId, row]));
    const refs = vi.fn(() => rows.map(({ ref }) => ref));
    const read = vi.fn((ref: ItemRef) => {
      const row = byId.get(ref.itemId)!;
      return {
        ref,
        suppressed: row.suppressed,
        choice: null,
        value: (name: string) => {
          if (name === 'lastActivityAt') return known(row.activity);
          if (name === 'hasActivitySinceOpened') return known(row.unread);
          if (name === 'attention') return known('watch');
          return pending();
        },
      };
    });
    const writer = new ViewProjectionWriter(db, jobs, {
      catalog,
      refs,
      read: () => ({
        read,
        visible: ({ itemId }) => byId.get(itemId)!.visible,
      }),
    });
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(100);
      expect(db.read((db) => viewSettled(db, viewOwner))).toBe(true);
    };
    const placements = () =>
      db.read((db) => viewIds.map((id) => viewMembers(db, id)));
    const entering = rows[size]!;
    const leaving = rows[size / 2]!;
    const movingUp = rows[1]!;
    const movingDown = rows[size - 2]!;
    jobs.start();
    try {
      await settle();
      refs.mockClear();
      read.mockClear();
      db.transaction((tx) => {
        entering.visible = true;
        entering.unread = true;
        leaving.suppressed = true;
        movingUp.activity = movingDown.activity = size / 2;
        movingUp.unread = false;
        movingDown.unread = true;
        for (const { ref } of [entering, leaving, movingDown, movingUp])
          writer.changed(tx, ref.itemId, false, false);
      });
      await settle();
      expect(refs).not.toHaveBeenCalled();
      // Four dirty reads plus at most one binary search per admitted ref per
      // view. Moving refs that were already inserted may also be probed.
      expect(read.mock.calls.length).toBeLessThanOrEqual(
        4 + 3 * viewIds.length * Math.ceil(Math.log2(size + 1)),
      );
      const ordinary = placements();
      const all = ordinary[viewIds.indexOf('local-all')]!;
      expect(all).toHaveLength(size);
      expect(all[0]).toMatchObject({ ...entering.ref, unread: true });
      expect(all).not.toContainEqual(expect.objectContaining(leaving.ref));
      const moved = all.findIndex(
        ({ itemId }) => itemId === movingUp.ref.itemId,
      );
      expect(all.slice(moved, moved + 2)).toMatchObject([
        { ...movingUp.ref, unread: false },
        { ...movingDown.ref, unread: true },
      ]);

      read.mockClear();
      db.transaction((tx) => writer.sourceChanged(tx));
      await settle();
      expect(placements()).toEqual(ordinary);
      expect(read).toHaveBeenCalledTimes(size + 1);
    } finally {
      await stop(jobs);
      db.close();
      vi.useRealTimers();
    }
  },
);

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
