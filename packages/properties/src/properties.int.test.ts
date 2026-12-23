import {
  ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Jobs, type JobEvent, type WorkerClock } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { afterEach, expect, test, vi } from 'vitest';
import {
  Properties,
  propertyKey,
  type ComputeReadContext,
  type ItemRef,
  type PropertyDefinitionInput,
  type PropertyValue,
} from './index.js';

class Clock implements WorkerClock {
  time = 1000;
  readonly timers = new Set<{ at: number; run: () => void }>();
  now = () => this.time;
  timer(delay: number, run: () => void) {
    const timer = { at: this.time + delay, run };
    this.timers.add(timer);
    return () => {
      this.timers.delete(timer);
    };
  }
  async flush() {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  }
  async to(target = this.time) {
    for (let run = 0; run < 1000; run++) {
      await this.flush();
      const first = [...this.timers].sort((a, b) => a.at - b.at)[0];
      if (first && first.at <= target) {
        this.timers.delete(first);
        this.time = Math.max(first.at, this.time);
        first.run();
      } else if (this.time < target) this.time = target;
      else return;
    }
    throw new Error('Clock failed to settle');
  }
}
function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}
const item = { itemKind: 'test', itemId: 'one' };
const owner = 'fixture:item:one';
const record = 'fixture:record:a';
const alternate = 'fixture:record:b';
const targetA = { itemKind: 'target', itemId: 'a' };
const targetB = { itemKind: 'target', itemId: 'b' };
const targetC = { itemKind: 'target', itemId: 'c' };
const targetRef = ({ itemId }: ItemRef) => `fixture:target:${itemId}`;
const model = {
  provider: 'test-provider',
  model: 'test-model',
  task: 'summarize',
  profileId: 'test-profile',
  profileRevision: 3,
};
const rule = { ruleId: 'test-rule', ruleVersion: 2 };
const never = {
  state: 'pending',
  pendingReason: 'never-computed',
  stale: false,
  provenance: null,
};
const hidden = { ...never, pendingReason: 'withdrawn' };
const fixtures: { clock: Clock; db: ApplicationDatabase; jobs: Jobs }[] = [];
afterEach(async () => {
  for (const { clock, db, jobs } of fixtures.splice(0)) {
    const stopped = jobs.stop();
    try {
      await clock.to(
        clock.time + jobs.tuning.drainMs + jobs.tuning.abortGraceMs + 1,
      );
      await stopped;
    } finally {
      db.close();
    }
  }
});

function fixture() {
  const clock = new Clock();
  const db = new ApplicationDatabase(':memory:', clock.now);
  db.migrate();
  const events: JobEvent[] = [];
  const jobs = new Jobs(db, {
    clock,
    log: (event) => events.push(event),
    random: () => 0,
  });
  fixtures.push({ clock, db, jobs });
  const p = new Properties(db, jobs, { now: clock.now });
  p.registerItemKind('test', ({ itemId }) => `fixture:item:${itemId}`);
  p.registerItemKind('target', targetRef);
  const tx = <T>(
    fn: (
      transaction: DatabaseTransaction,
    ) => T & (Extract<T, PromiseLike<unknown>> extends never ? unknown : never),
  ) => db.transaction(fn);
  const define = (input: PropertyDefinitionInput) => p.defineProperty(input);
  const eventsFor = (name: string) =>
    db.changeLog.readAfter(0, 10_000).filter((row) => row.data.name === name);
  const body = (context: ComputeReadContext, ref: string) =>
    context.readMaterial(
      ref,
      (read) =>
        read.get<{ body: string }>(
          sql`SELECT body FROM fixture_records WHERE ref = ${ref}`,
        )!.body,
    );
  const edit = (ref: string, version: number, text: string) =>
    tx((tx) => {
      tx.db.run(
        sql`INSERT INTO fixture_records (ref, body) VALUES (${ref}, ${text}) ON CONFLICT(ref) DO UPDATE SET body = excluded.body`,
      );
      p.materialChanged(tx, ref, version);
    });
  const allow = (...refs: string[]) =>
    tx((tx) => {
      for (const ref of refs) p.materialChanged(tx, ref, 1);
      p.materialAccessGained(tx, refs);
    });
  const read = (name: string): PropertyValue =>
    tx((tx) => p.readValue(tx, item, name));
  const explain = (name: string): PropertyValue =>
    tx((tx) => p.readComputedValue(tx, item, name));
  const search = (query: string) =>
    tx((tx) => p.searchText(tx, query, { itemKind: 'test' }));
  const enqueue = (name: string, priority?: number, ref = item) =>
    tx((tx) => p.enqueueRefresh(tx, ref, name, priority));
  const state = (name: string) =>
    db.read((db) =>
      db.get<{
        current_version: number;
        content_version: number;
        access_epoch: number;
      }>(sql`SELECT current_version, content_version, access_epoch FROM material_state
    WHERE material_ref = ${propertyKey(item, name)}`),
    );
  const jobRows = (name: string) =>
    db.read((read) =>
      read.all<{
        id: number;
        key: string;
        state: string;
        first_triggered_at: number;
        run_after: number;
        max_wait_until: number;
        priority_class: string;
        base_priority: number;
        last_trigger_seq: number;
      }>(
        sql`SELECT * FROM jobs WHERE type = ${'property.test.' + name} ORDER BY id`,
      ),
    );
  const history = (name: string) =>
    db
      .read((read) =>
        read.all<{ outcome: string }>(
          sql`SELECT a.outcome FROM job_attempts a JOIN jobs j ON a.job_id = j.id
      WHERE j.type = ${'property.test.' + name} ORDER BY a.rowid`,
        ),
      )
      .map(({ outcome }) => outcome);
  const start = () => {
    p.seal();
    jobs.start();
  };
  tx((tx) =>
    tx.db.run(
      sql`CREATE TABLE fixture_records (ref TEXT PRIMARY KEY, body TEXT NOT NULL)`,
    ),
  );
  return {
    p,
    db,
    clock,
    jobs,
    tx,
    edit,
    allow,
    read,
    explain,
    state,
    search,
    define,
    body,
    enqueue,
    events,
    eventsFor,
    jobRows,
    history,
    start,
  };
}

const sharedText = {
  itemKind: 'test',
  name: 'summary',
  kind: 'text',
  origin: 'model',
  scope: 'shared',
} as const;
const personalFlag = {
  itemKind: 'test',
  name: 'judgment',
  kind: 'flag',
  origin: 'rule',
  scope: 'personal',
} as const;
const source = {
  itemKind: 'test',
  name: 'title',
  kind: 'text',
  origin: 'source',
  scope: 'personal',
  correctable: true,
} as const;
const references = {
  itemKind: 'test',
  name: 'selection',
  kind: 'reference',
  targetKind: 'target',
  multiple: true,
  origin: 'rule',
  scope: 'personal',
  correctable: true,
} as const;

test('repeated material lookups in one scope see current versions and permissions', () => {
  const h = fixture();
  h.allow(owner, record);
  h.tx((tx) => {
    expect(h.p.captureMaterial(tx, owner).observedVersion).toBe(1);
    h.p.materialChanged(tx, owner, 2);
    expect(h.p.captureMaterial(tx, owner).observedVersion).toBe(2);
    expect(h.p.captureMaterial(tx, record).observedVersion).toBe(1);
    h.p.materialAccessLost(tx, [owner]);
    expect(() => h.p.captureMaterial(tx, owner)).toThrow(
      'Property access denied',
    );
    expect(h.p.captureMaterial(tx, record).observedVersion).toBe(1);
  });
});

test('effective values, computed explanations, and search share a read-only snapshot', () => {
  const h = fixture();
  h.define(source);
  h.allow(owner, record);
  h.tx((tx) => {
    h.p.writeSourceValue(
      tx,
      item,
      'title',
      { state: 'set', value: 'original' },
      { sourceId: 'fixture', recordRef: record, lastReportedAt: 1 },
      [h.p.captureMaterial(tx, record)],
    );
    h.p.setUserValue(tx, item, 'title', { state: 'set', value: 'correction' });
  });

  h.db.readCommitted((read) => {
    expect(h.p.readValue(read, item, 'title')).toMatchObject({
      state: 'set',
      value: 'correction',
      provenance: { origin: 'user' },
    });
    expect(h.p.readComputedValue(read, item, 'title')).toMatchObject({
      state: 'set',
      value: 'original',
      provenance: { origin: 'source' },
    });
    expect(
      h.p
        .readValues(read, 'test', [item.itemId, 'not-found'], 'title', true)
        .get(item.itemId),
    ).toEqual({
      computed: h.p.readComputedValue(read, item, 'title'),
      effective: h.p.readValue(read, item, 'title'),
    });
    expect(h.p.searchText(read, 'correction', { itemKind: 'test' })).toEqual([
      item,
    ]);
    expect(h.p.searchText(read, 'original', { itemKind: 'test' })).toEqual([]);
  });

  h.tx((tx) => h.p.materialAccessLost(tx, [owner]));
  h.db.read((read) => {
    expect(h.p.readValue(read, item, 'title')).toEqual(hidden);
    expect(h.p.readComputedValue(read, item, 'title')).toEqual(hidden);
    expect(
      h.p
        .readValues(read, 'test', [item.itemId], 'title', true)
        .get(item.itemId),
    ).toEqual({ computed: hidden, effective: hidden });
    expect(h.p.searchText(read, 'correction', { itemKind: 'test' })).toEqual(
      [],
    );
  });
});

test.each(['loss', 'edit', 'gain'] as const)(
  'material %s tolerates a removed definition and cleans up its dependency rows',
  async (transition) => {
    const dir = mkdtempSync(join(tmpdir(), 'accomplice-removed-property-'));
    const filename = join(dir, 'properties.sqlite');
    const obsolete = propertyKey(item, 'title');
    const compose = (db: ApplicationDatabase, withObsolete: boolean) => {
      const clock = new Clock();
      const jobs = new Jobs(db, { clock });
      const p = new Properties(db, jobs, { now: clock.now });
      p.registerItemKind('test', ({ itemId }) => `fixture:item:${itemId}`);
      if (withObsolete) p.defineProperty(source);
      p.defineProperty({ ...source, name: 'surviving' });
      p.defineProperty(personalFlag);
      p.registerComputer({
        itemKind: item.itemKind,
        name: 'judgment',
        compute(ref, _signal, ctx) {
          return {
            state: 'set',
            value:
              withObsolete && ctx.readProperty(ref, 'title').state === 'set',
            provenance: rule,
          };
        },
      });
      p.seal();
      return { p, jobs, clock };
    };
    try {
      const original = new ApplicationDatabase(filename);
      try {
        original.migrate();
        const { p, jobs, clock } = compose(original, true);
        original.transaction((tx) => {
          p.materialChanged(tx, owner, 1);
          p.materialChanged(tx, record, 1);
          p.materialAccessGained(tx, [owner, record]);
          for (const name of ['title', 'surviving'])
            p.writeSourceValue(
              tx,
              item,
              name,
              { state: 'set', value: name },
              { sourceId: 'fixture', recordRef: record, lastReportedAt: 1 },
              [p.captureMaterial(tx, record)],
            );
          p.setUserValue(
            tx,
            item,
            'title',
            { state: 'set', value: 'choice' },
            'authored note',
          );
          if (transition === 'loss') p.enqueueRefresh(tx, item, 'judgment');
          if (transition === 'gain') p.materialAccessLost(tx, [record]);
        });
        if (transition === 'loss') {
          jobs.start();
          await clock.to();
          const stopped = jobs.stop();
          await clock.to();
          await stopped;
          // This consumer read the independent correction, so only the obsolete
          // property's access epoch links the consumer to loss of the base's input.
          const judgment = original.transaction((tx) =>
            p.readValue(tx, item, 'judgment'),
          );
          expect(judgment).toMatchObject({ state: 'set', value: true });
          expect(
            judgment.provenance?.support.some(
              (edge) => edge.materialRef === record,
            ),
          ).toBe(false);
        }
      } finally {
        original.close();
      }

      const restarted = new ApplicationDatabase(filename);
      try {
        const { p } = compose(restarted, false);
        const head = restarted.changeLog.head();
        restarted.transaction((tx) => {
          if (transition === 'loss') p.materialAccessLost(tx, [record]);
          else if (transition === 'edit') p.materialChanged(tx, record, 2);
          else p.materialAccessGained(tx, [record]);
        });
        restarted.transaction((tx) => {
          expect(
            tx.db.get(sql`SELECT accessible, access_epoch, current_version
            FROM material_state WHERE material_ref = ${record}`),
          ).toEqual({
            accessible: transition === 'loss' ? 0 : 1,
            access_epoch: transition === 'edit' ? 0 : 1,
            current_version: transition === 'edit' ? 2 : 1,
          });
          expect(
            tx.db.all(
              sql`SELECT role FROM supporting_material WHERE property_ref = ${obsolete}`,
            ),
          ).toEqual([]);
          expect(
            tx.db.all(
              sql`SELECT rowid FROM property_text_fts WHERE property_ref = ${obsolete}`,
            ),
          ).toEqual([]);
          expect(
            tx.db
              .get(sql`SELECT state, pending_reason, value_json, user_value_json, user_set_at, user_note
            FROM property_values_personal WHERE property_name = 'title'`),
          ).toEqual({
            state: 'pending',
            pending_reason: 'withdrawn',
            value_json: null,
            user_value_json: '"choice"',
            user_set_at: 1000,
            user_note: 'authored note',
          });
          expect(p.readValue(tx, item, 'surviving')).toMatchObject(
            transition === 'edit' ? { state: 'set', stale: true } : hidden,
          );
          expect(p.searchText(tx, 'surviving', { itemKind: 'test' })).toEqual(
            transition === 'edit' ? [item] : [],
          );
          if (transition === 'loss') {
            expect(p.readValue(tx, item, 'judgment')).toEqual(hidden);
            expect(
              tx.db.all(sql`SELECT state FROM jobs
              WHERE type = 'property.test.judgment' ORDER BY id`),
            ).toEqual([{ state: 'done' }, { state: 'pending' }]);
          }
        });
        if (transition === 'loss')
          expect(
            restarted.changeLog
              .readAfter(head, 10)
              .map(({ data, withdrawal }) => [data.name, withdrawal])
              .sort(),
          ).toEqual([
            ['judgment', true],
            ['surviving', true],
          ]);
      } finally {
        restarted.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test('source and authored writes preserve separate evidence and distinguish empty from never computed', () => {
  const h = fixture();
  h.define(source);
  h.define({
    itemKind: 'test',
    name: 'hidden',
    kind: 'flag',
    origin: 'user',
    scope: 'personal',
  });
  expect(h.read('title')).toEqual(hidden);
  h.allow(owner, record);
  expect(h.read('title')).toEqual(never);
  let captured = h.tx((tx) => h.p.captureMaterial(tx, record));
  const details = {
    sourceId: 'fixture',
    recordRef: record,
    lastReportedAt: h.clock.time,
  };
  const empty = { state: 'empty' } as const;
  const publish = (text: string) =>
    h.tx((tx) =>
      h.p.writeSourceValue(
        tx,
        item,
        'title',
        { state: 'set', value: text },
        details,
        [captured],
      ),
    );
  h.tx((tx) =>
    h.p.writeSourceValue(tx, item, 'title', empty, details, [captured]),
  );
  expect(h.read('title')).toMatchObject({
    state: 'empty',
    stale: false,
    provenance: { origin: 'source', details },
  });
  expect(
    h.tx((tx) =>
      tx.db.get(
        sql`SELECT value_json FROM property_values_personal WHERE property_name = 'title'`,
      ),
    ),
  ).toEqual({ value_json: null });
  h.tx((tx) =>
    h.p.setUserValue(
      tx,
      item,
      'title',
      { state: 'set', value: 'authored' },
      'private note',
    ),
  );
  expect(h.read('title')).toMatchObject({
    value: 'authored',
    stale: false,
    provenance: { origin: 'user', details: { note: 'private note' } },
  });
  expect(h.explain('title')).toMatchObject({
    state: 'empty',
    stale: false,
    provenance: { origin: 'source' },
  });
  const visible = h.state('title')!;
  h.edit(record, 2, 'edited');
  expect(h.state('title')).toMatchObject({
    content_version: visible.content_version,
    current_version: visible.current_version + 1,
  });
  expect(h.explain('title')).toMatchObject({ state: 'empty', stale: true });
  expect(() => publish('stale input')).toThrow('Property access denied');
  captured = h.tx((tx) => h.p.captureMaterial(tx, record));
  publish('different base');
  expect(h.state('title')?.content_version).toBe(visible.content_version);
  expect(h.search('different')).toEqual([]);
  expect(h.search('authored')).toEqual([item]);
  h.tx((tx) => h.p.clearUserValue(tx, item, 'title'));
  expect(h.read('title')).toMatchObject({
    state: 'set',
    value: 'different base',
    stale: false,
  });
  expect(h.search('different')).toEqual([item]);
  expect(h.explain('title').provenance?.support).toEqual(
    expect.arrayContaining([
      {
        materialRef: record,
        observedVersion: 2,
        accessEpoch: 0,
        contentVersion: null,
        role: 'direct',
      },
      {
        materialRef: owner,
        observedVersion: 1,
        accessEpoch: 0,
        contentVersion: null,
        role: 'direct',
      },
    ]),
  );
  const changeLog = h.eventsFor('title');
  expect(changeLog).toHaveLength(5);
  expect(
    changeLog.every(
      (event) =>
        JSON.stringify(event.data) === '{"name":"title"}' && !event.withdrawal,
    ),
  ).toBe(true);
  expect(
    h.tx((tx) =>
      tx.db.all(sql`SELECT DISTINCT value_version FROM property_provenance`),
    ),
  ).toEqual([{ value_version: 5 }]);
  expect(() =>
    h.tx((tx) =>
      h.p.setUserValue(tx, item, 'hidden', { state: 'set', value: 'false' }),
    ),
  ).toThrow('Invalid property value');
  expect(() =>
    h.tx((tx) =>
      h.p.writeSourceValue(tx, item, 'hidden', empty, details, [captured]),
    ),
  ).toThrow('Expected a source property');
  h.tx((tx) =>
    h.p.setUserValue(tx, item, 'hidden', { state: 'set', value: false }),
  );
  expect(h.read('hidden')).toMatchObject({ state: 'set', value: false });
  h.tx((tx) => h.p.clearUserValue(tx, item, 'hidden'));
  expect(h.read('hidden')).toMatchObject({ state: 'empty' });
  const size = h.db.changeLog.head();
  h.tx((tx) => h.p.clearUserValue(tx, item, 'hidden'));
  h.tx((tx) => h.p.materialChanged(tx, record, 1));
  h.tx((tx) => h.p.materialChanged(tx, record, 2));
  expect(h.db.changeLog.head()).toBe(size);
});

test('a failed synchronous reaction rolls back the value, index, log and queued work', () => {
  const h = fixture();
  h.define({ ...source, origin: 'user', correctable: false });
  h.define(personalFlag);
  h.p.registerComputer({
    itemKind: 'test',
    name: 'judgment',
    compute: () => ({ state: 'set', value: false, provenance: rule }),
  });
  h.p.onValueChanged('test', 'title', (tx) => {
    expect(h.p.readValue(tx, item, 'title')).toMatchObject({
      value: 'transactional',
    });
    h.p.enqueueRefresh(tx, item, 'judgment');
    // A reaction cannot write properties, even the other slot.
    h.p.setUserValue(tx, item, 'title', { state: 'empty' });
  });
  h.allow(owner);
  expect(() =>
    h.tx((tx) =>
      h.p.setUserValue(tx, item, 'title', {
        state: 'set',
        value: 'transactional',
      }),
    ),
  ).toThrow('Property change handlers may not write properties');
  expect(h.read('title')).toEqual(never);
  expect(h.state('title')).toBeUndefined();
  expect(h.db.changeLog.head()).toBe(0);
  expect(h.search('transactional')).toEqual([]);
  expect(h.jobRows('judgment')).toEqual([]);
  expect(
    h.tx((tx) => tx.db.all(sql`SELECT * FROM property_provenance`)),
  ).toEqual([]);
  expect(
    h.tx((tx) => tx.db.all(sql`SELECT * FROM supporting_material`)),
  ).toEqual([]);
  expect(() =>
    h.tx((tx) => {
      try {
        h.p.setUserValue(tx, item, 'title', {
          state: 'set',
          value: 'transactional',
        });
      } catch {
        /* Catching the failure cannot commit partial effects. */
      }
    }),
  ).toThrow('Database transaction must roll back');
  expect(h.jobRows('judgment')).toEqual([]);
  expect(h.state('title')).toBeUndefined();
});

test('ten edits coalesce and repeated edits stop postponing at maximum wait', async () => {
  const h = fixture();
  h.define(sharedText);
  h.p.registerComputer({
    itemKind: 'test',
    name: 'summary',
    priority: 4,
    compute: (_item, _signal, ctx) => ({
      state: 'set',
      value: h.body(ctx, record),
      provenance: model,
    }),
  });
  h.allow(owner, record);
  h.edit(record, 1, 'initial');
  h.enqueue('summary');
  h.start();
  await h.clock.to(2999);
  expect(h.read('summary')).toEqual(never);
  await h.clock.to(3000);
  expect(h.read('summary')).toMatchObject({
    value: 'initial',
    stale: false,
    provenance: { origin: 'model', details: model, computedAt: 3000 },
  });
  const initial = h.state('summary')!;
  for (let i = 0; i < 10; i++) {
    await h.clock.to(3100 + i * 100);
    h.edit(record, 2 + i, `edit${i}`);
  }
  expect(h.state('summary')).toMatchObject({
    current_version: initial.current_version + 1,
    content_version: initial.content_version,
  });
  expect(h.read('summary')).toMatchObject({ value: 'initial', stale: true });
  expect(h.search('initial')).toEqual([item]);
  expect(
    h.jobRows('summary').filter((entry) => entry.state === 'pending'),
  ).toEqual([
    expect.objectContaining({
      first_triggered_at: 3100,
      run_after: 6000,
      max_wait_until: 18100,
      priority_class: 'user-visible',
      base_priority: 4,
    }),
  ]);
  await h.clock.to(5999);
  expect(h.history('summary')).toEqual(['committed-current']);
  await h.clock.to(6000);
  expect(h.read('summary')).toMatchObject({ value: 'edit9', stale: false });
  expect(h.history('summary')).toEqual([
    'committed-current',
    'committed-current',
  ]);
  for (let i = 0; i < 15; i++) {
    await h.clock.to(7000 + i * 1000);
    h.edit(record, 12 + i, `stream${i}`);
  }
  const job = h.jobRows('summary').at(-1);
  expect(job).toMatchObject({
    state: 'pending',
    run_after: 22000,
    max_wait_until: 22000,
  });
  await h.clock.to(21999);
  expect(h.history('summary')).toHaveLength(2);
  await h.clock.to(22000);
  expect(h.read('summary')).toMatchObject({ value: 'stream14', stale: false });
  expect(h.eventsFor('summary')).toHaveLength(5);
  expect(
    h.events.filter(
      (e) => e.type === 'property.test.summary' && e.event === 'claim',
    ),
  ).toHaveLength(3);
});

test('rules have fixed scheduling classes and boosts order peers without changing class', async () => {
  const h = fixture();
  h.define(personalFlag);
  h.define({ ...personalFlag, name: 'live' });
  h.define(sharedText);
  const run = () => ({ state: 'set', value: true, provenance: rule }) as const;
  expect(() =>
    h.p.registerComputer({
      itemKind: 'test',
      name: 'summary',
      priorityClass: 'live',
      compute: run,
    }),
  ).toThrow('property computer');
  expect(() =>
    h.p.registerComputer({
      itemKind: 'test',
      name: 'judgment',
      priority: 10,
      compute: run,
    }),
  ).toThrow('property computer');
  h.p.registerComputer({
    itemKind: 'test',
    name: 'judgment',
    priority: 3,
    compute: run,
  });
  h.p.registerComputer({
    itemKind: 'test',
    name: 'live',
    priorityClass: 'live',
    compute: run,
  });
  expect(() =>
    h.p.registerComputer({ itemKind: 'test', name: 'live', compute: run }),
  ).toThrow('property computer');
  const another = { ...item, itemId: 'two' };
  h.allow(owner, 'fixture:item:two');
  h.enqueue('judgment');
  h.enqueue('judgment', 1);
  h.enqueue('judgment', 9, another);
  h.enqueue('live');
  expect(() => h.enqueue('judgment', 10)).toThrow('priority');
  expect(h.jobRows('judgment')).toMatchObject([
    {
      base_priority: 3,
      priority_class: 'user-visible',
      run_after: h.clock.time,
      max_wait_until: h.clock.time,
    },
    {
      base_priority: 9,
      priority_class: 'user-visible',
      run_after: h.clock.time,
      max_wait_until: h.clock.time,
    },
  ]);
  expect(h.jobRows('live')).toMatchObject([
    {
      priority_class: 'live',
      run_after: h.clock.time,
      max_wait_until: h.clock.time,
    },
  ]);
  h.start();
  await h.clock.to();
  const claims = h.events
    .filter((event) => event.event === 'claim')
    .map(({ key }) => key);
  expect(claims).toContain('property:test:one:live');
  expect(claims.filter((key) => key?.endsWith(':judgment'))).toEqual([
    'property:test:two:judgment',
    'property:test:one:judgment',
  ]);
});

test('in-flight input edits publish stale with exactly one durable successor; older sequences cannot overwrite', async () => {
  const h = fixture();
  h.define(sharedText);
  let blocked: ReturnType<typeof barrier> | undefined = barrier();
  let seen: ComputeReadContext | undefined;
  h.p.registerComputer({
    itemKind: 'test',
    name: 'summary',
    async compute(_item, _signal, ctx) {
      const text = h.body(ctx, record);
      seen = ctx;
      await blocked?.wait;
      return { state: 'set', value: text, provenance: model };
    },
  });
  h.allow(owner, record);
  h.edit(record, 1, 'earlier');
  h.enqueue('summary');
  h.start();
  await h.clock.to(3000);
  expect(h.jobRows('summary')).toMatchObject([{ state: 'running' }]);
  h.edit(record, 2, 'later');
  // No committed read set yet. The worker's stale-publication path alone creates the successor.
  expect(h.jobRows('summary')).toHaveLength(1);
  blocked!.release();
  blocked = undefined;
  await h.clock.to();
  expect(h.history('summary')).toEqual(['committed-stale']);
  expect(h.read('summary')).toMatchObject({ value: 'earlier', stale: true });
  expect(h.search('earlier')).toEqual([item]);
  expect(h.jobRows('summary')).toMatchObject([
    { state: 'done' },
    { state: 'pending' },
  ]);
  expect(() => seen!.readProperty(item, 'summary')).toThrow('closed');
  await h.clock.to(5000);
  expect(h.read('summary')).toMatchObject({ value: 'later', stale: false });

  h.enqueue('summary');
  h.tx((tx) =>
    tx.db.run(
      sql`UPDATE property_values_shared SET computation_seq = 1000000 WHERE property_name = 'summary'`,
    ),
  );
  const version = h.state('summary');
  await h.clock.to(7000);
  expect(h.history('summary')).toEqual([
    'committed-stale',
    'committed-current',
    'rejected-superseded',
  ]);
  expect(h.state('summary')).toEqual(version);
  expect(h.eventsFor('summary')).toHaveLength(2);
});

test('one-hop freshness uses content versions for both stored dependents and in-flight reads', async () => {
  const h = fixture();
  h.define(sharedText);
  h.define(personalFlag);
  let paused: ReturnType<typeof barrier> | undefined;
  h.p.registerComputer({
    itemKind: 'test',
    name: 'summary',
    compute(_item, _signal, ctx) {
      h.body(ctx, record);
      return { state: 'set', value: 'same payload', provenance: model };
    },
  });
  h.p.registerComputer({
    itemKind: 'test',
    name: 'judgment',
    async compute(itemRef, _signal, ctx) {
      const input = ctx.readProperty(itemRef, 'summary');
      expect(Object.keys(input).sort()).toEqual(['state', 'value']);
      await paused?.wait;
      return { state: 'set', value: input.state === 'set', provenance: rule };
    },
  });
  h.allow(owner, record);
  h.edit(record, 1, 'earlier');
  h.enqueue('summary');
  h.start();
  await h.clock.to(3000);
  h.enqueue('judgment');
  await h.clock.to();
  const modelClock = h.state('summary')!;
  const ruleClock = h.state('judgment');
  paused = barrier();
  h.enqueue('judgment');
  await h.clock.to();
  h.edit(record, 2, 'middle');
  expect(h.state('judgment')).toEqual(ruleClock);
  expect(h.state('summary')).toMatchObject({
    current_version: modelClock.current_version + 1,
    content_version: modelClock.content_version,
  });
  expect(h.read('judgment')).toMatchObject({ value: true, stale: false });
  expect(h.jobRows('judgment').map(({ state }) => state)).toEqual([
    'done',
    'running',
  ]);
  paused.release();
  await h.clock.to();
  expect(h.history('judgment')).toEqual([
    'committed-current',
    'committed-current',
  ]);
  expect(h.jobRows('judgment').map(({ state }) => state)).toEqual([
    'done',
    'done',
  ]);

  paused = barrier();
  h.enqueue('judgment');
  await h.clock.to();
  // The regeneration publishes the same payload but a new consumed version.
  await h.clock.to(5000);
  expect(h.state('summary')?.content_version).toBe(
    modelClock.content_version + 1,
  );
  expect(h.read('judgment')).toMatchObject({ value: true, stale: true });
  expect(h.jobRows('judgment').map(({ state }) => state)).toEqual([
    'done',
    'done',
    'running',
    'pending',
  ]);
  paused.release();
  paused = undefined;
  await h.clock.flush();
  expect(h.history('judgment')).toEqual([
    'committed-current',
    'committed-current',
    'committed-stale',
  ]);
  expect(
    h.jobRows('judgment').filter(({ state }) => state === 'pending'),
  ).toHaveLength(1);
  await h.clock.to();
  expect(h.history('judgment').at(-1)).toBe('committed-current');
  expect(h.read('judgment')).toMatchObject({ value: true, stale: false });
  expect(h.explain('judgment').provenance?.support).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        role: 'direct',
        materialRef: propertyKey(item, 'summary'),
        contentVersion: modelClock.content_version + 1,
      }),
      expect.objectContaining({
        role: 'inherited-access',
        materialRef: record,
        observedVersion: 2,
      }),
    ]),
  );
});

test('one loss withdraws a shared model and personal fan-in, fences revoke/gain and recomputes from current material', async () => {
  const h = fixture();
  h.define(sharedText);
  h.define(personalFlag);
  let paused: ReturnType<typeof barrier> | undefined;
  let material = record;
  h.p.registerComputer({
    itemKind: 'test',
    name: 'summary',
    async compute(_item, _signal, ctx) {
      const text = h.body(ctx, material);
      await paused?.wait;
      return { state: 'set', value: text, provenance: model };
    },
  });
  h.p.registerComputer({
    itemKind: 'test',
    name: 'judgment',
    compute(itemRef, _signal, ctx) {
      const input = ctx.readProperty(itemRef, 'summary');
      h.body(ctx, material); // Second route to the same revoked material.
      return { state: 'set', value: input.state === 'set', provenance: rule };
    },
  });
  h.allow(owner, record, alternate);
  h.edit(record, 1, 'disappearing phrase');
  h.edit(alternate, 1, 'allowed replacement');
  h.enqueue('summary');
  h.start();
  await h.clock.to(3000);
  h.enqueue('judgment');
  await h.clock.to();
  expect(h.search('"disappearing phrase"')).toEqual([item]);
  const head = h.db.changeLog.head();
  const base = h.state('summary')!;
  const dependent = h.state('judgment')!;
  paused = barrier();
  h.enqueue('summary');
  await h.clock.to(5000);
  expect(h.jobRows('summary').at(-1)?.state).toBe('running');
  const sequence = h.tx((tx) =>
    tx.db.get(
      sql`SELECT computation_seq FROM property_values_shared WHERE property_name = 'summary'`,
    ),
  );
  const projection = h.tx((tx) =>
    tx.db.get<{
      rowid: number;
      text: string;
      scope: string;
      property_ref: string;
      value_version: number;
      kind: string;
    }>(sql`SELECT rowid, * FROM property_text_fts`)!,
  )!;
  h.tx((tx) => {
    h.p.materialAccessLost(tx, [record, record]);
    expect(h.p.readValue(tx, item, 'summary')).toEqual(hidden);
    expect(h.p.readValue(tx, item, 'judgment')).toEqual(hidden);
    expect(h.p.readComputedValue(tx, item, 'summary')).toEqual(hidden);
    expect(tx.db.all(sql`SELECT * FROM property_text_fts`)).toEqual([]);
    expect(
      tx.db.all(sql`SELECT details, computed_at FROM property_provenance`),
    ).toEqual([
      { details: null, computed_at: null },
      { details: null, computed_at: null },
    ]);
    expect(
      tx.db.all(sql`SELECT DISTINCT role FROM supporting_material`),
    ).toEqual([{ role: 'withdrawn-hint' }]);
  });
  expect(
    h.db.changeLog
      .readAfter(head, 10)
      .map(({ data, withdrawal }) => [data.name, withdrawal])
      .sort(),
  ).toEqual([
    ['judgment', true],
    ['summary', true],
  ]);
  expect(h.state('summary')).toMatchObject({
    current_version: base.current_version + 1,
    access_epoch: base.access_epoch + 1,
  });
  expect(h.state('judgment')).toMatchObject({
    current_version: dependent.current_version + 1,
    access_epoch: dependent.access_epoch + 1,
  });
  expect(
    h.tx((tx) =>
      tx.db.get(
        sql`SELECT computation_seq FROM property_values_shared WHERE property_name = 'summary'`,
      ),
    ),
  ).toEqual(sequence);
  expect(
    h.jobRows('summary').filter(({ state }) => state === 'pending'),
  ).toHaveLength(1);
  expect(
    h.jobRows('judgment').filter(({ state }) => state === 'pending'),
  ).toHaveLength(1);
  h.tx((tx) =>
    tx.db
      .run(sql`INSERT INTO property_text_fts(rowid, text, scope, property_ref, value_version, kind)
    VALUES (${projection.rowid}, ${projection.text}, ${projection.scope}, ${projection.property_ref}, ${projection.value_version}, ${projection.kind})`),
  );
  expect(h.search('disappearing')).toEqual([]);
  expect(h.search('   ')).toEqual([]);
  expect(() => h.search('"unclosed')).toThrow('Invalid property search query');
  h.tx((tx) => h.p.materialAccessGained(tx, [record]));
  expect(h.read('summary')).toEqual(hidden);
  expect(h.read('judgment')).toEqual(hidden);
  expect(h.search('disappearing')).toEqual([]);
  material = alternate;
  paused.release();
  paused = undefined;
  await h.clock.to();
  expect(h.history('summary').at(-1)).toBe('rejected-access');
  expect(h.history('judgment').at(-1)).toBe('rejected-access');
  expect(h.db.changeLog.head()).toBe(head + 2);
  expect(
    h.jobRows('summary').filter(({ state }) => state === 'pending'),
  ).toHaveLength(1);
  await h.clock.to(7000);
  expect(h.read('summary')).toMatchObject({
    value: 'allowed replacement',
    stale: false,
  });
  expect(h.search('replacement')).toEqual([item]);
  expect(h.search('disappearing')).toEqual([]);
  expect(
    h
      .read('summary')
      .provenance?.support.some(({ materialRef }) => materialRef === record),
  ).toBe(false);
  expect(h.history('summary').at(-1)).toBe('committed-current');
  // The replacement wakes direct consumers still waiting on a withdrawn input.
  expect(h.read('judgment')).toMatchObject({ state: 'set', value: true });
});

test('withdrawal follows the exact consumed lineage after the upstream property is replaced', async () => {
  const h = fixture();
  h.define(sharedText);
  h.define(personalFlag);
  let input = record;
  h.p.registerComputer({
    itemKind: 'test',
    name: 'summary',
    compute: (_item, _signal, ctx) => ({
      state: 'set',
      value: h.body(ctx, input),
      provenance: model,
    }),
  });
  h.p.registerComputer({
    itemKind: 'test',
    name: 'judgment',
    async compute(itemRef, _signal, ctx) {
      const upstream = ctx.readProperty(itemRef, 'summary');
      if (upstream.state === 'set' && upstream.value === 'replacement')
        throw new Error('Delay refresh fixture');
      return {
        state: 'set',
        value: upstream.state === 'set',
        provenance: rule,
      };
    },
  });
  h.allow(owner, record, alternate);
  h.edit(record, 1, 'old lineage');
  h.edit(alternate, 1, 'replacement');
  h.enqueue('summary');
  h.start();
  await h.clock.to(3000);
  h.enqueue('judgment');
  await h.clock.to();
  input = alternate;
  h.enqueue('summary');
  await h.clock.to(5000);
  expect(h.read('summary')).toMatchObject({
    value: 'replacement',
    stale: false,
  });
  expect(h.read('judgment')).toMatchObject({ value: true, stale: true });
  const previous = h.state('summary');
  h.tx((tx) => h.p.materialAccessLost(tx, [record]));
  expect(h.read('summary')).toMatchObject({ value: 'replacement' });
  expect(h.state('summary')).toEqual(previous);
  expect(h.read('judgment')).toEqual(hidden);
  expect(h.eventsFor('judgment').at(-1)?.withdrawal).toBe(true);
});

test('authored references stay exact through multiple ACL transitions and clear or deletion prevents revival', async () => {
  const h = fixture();
  h.define(references);
  h.define({ ...sharedText, name: 'derived', origin: 'rule' });
  const a = targetRef(targetA);
  const b = targetRef(targetB);
  const c = targetRef(targetC);
  h.p.registerReferenceNameProvider((target, read) =>
    read(
      targetRef(target),
      () => ({ a: 'Scarlet', b: 'Indigo', c: 'Baseline' })[target.itemId]!,
    ),
  );
  h.p.registerComputer({
    itemKind: 'test',
    name: 'selection',
    compute(_item, _signal, ctx) {
      h.body(ctx, record);
      return { state: 'set', value: [targetC], provenance: rule };
    },
  });
  h.p.registerComputer({
    itemKind: 'test',
    name: 'derived',
    compute(itemRef, _signal, ctx) {
      const input = ctx.readProperty(itemRef, 'selection');
      return input.state === 'set'
        ? { state: 'set', value: 'derived explanation', provenance: rule }
        : { state: 'empty', provenance: rule };
    },
  });
  const authored = () =>
    h.tx((tx) =>
      tx.db.get<{
        user_value_json: string | null;
        user_set_at: number | null;
        user_note: string | null;
        user_suppressed: number;
      }>(sql`SELECT user_value_json, user_set_at, user_note, user_suppressed
    FROM property_values_personal WHERE property_name = 'selection'`),
    );
  const set = () =>
    h.tx((tx) =>
      h.p.setUserValue(
        tx,
        item,
        'selection',
        { state: 'set', value: [targetA, targetB] },
        'exact note',
      ),
    );
  const lose = (...refs: string[]) =>
    h.tx((tx) => h.p.materialAccessLost(tx, refs));
  const gain = (...refs: string[]) =>
    h.tx((tx) => h.p.materialAccessGained(tx, refs));
  h.allow(owner, a, b, c, record);
  h.edit(record, 1, 'comparison');
  h.enqueue('selection');
  h.start();
  await h.clock.to();
  expect(h.search('Baseline')).toEqual([item]);
  set();
  h.enqueue('derived');
  await h.clock.to();
  const original = authored();
  const effective = h.read('selection');
  expect(effective).toMatchObject({
    value: [targetA, targetB],
    provenance: {
      origin: 'user',
      details: { note: 'exact note', setAt: 1000 },
    },
  });
  expect(h.search('Scarlet')).toEqual([item]);
  expect(h.search('Baseline')).toEqual([]);
  expect(h.search('explanation')).toEqual([item]);
  lose(a, b);
  expect(authored()).toEqual({ ...original, user_suppressed: 1 });
  expect(h.read('selection')).toEqual(hidden);
  expect(h.read('derived')).toEqual(hidden);
  expect(h.explain('selection')).toMatchObject({
    value: [targetC],
    provenance: { origin: 'rule' },
  });
  expect(JSON.stringify(h.explain('selection'))).not.toContain('exact note');
  expect(h.search('Scarlet OR Indigo OR Baseline OR explanation')).toEqual([]);
  const lossHead = h.db.changeLog.head();
  gain(a);
  gain(a);
  expect(h.db.changeLog.head()).toBe(lossHead);
  expect(h.read('selection')).toEqual(hidden);
  gain(b);
  expect(authored()).toEqual(original);
  const reopened = h.read('selection');
  expect(reopened).toEqual({
    ...effective,
    provenance: {
      ...effective.provenance,
      valueVersion: (effective.provenance?.valueVersion ?? 0) + 2,
    },
  });
  expect(h.search('Indigo')).toEqual([item]);
  expect(h.search('explanation')).toEqual([]);
  expect(h.read('derived')).toEqual(hidden);
  expect(
    h.jobRows('derived').filter(({ state }) => state === 'pending'),
  ).toHaveLength(1);
  await h.clock.to();
  expect(h.read('derived')).toMatchObject({
    value: 'derived explanation',
    provenance: {
      support: expect.arrayContaining([
        expect.objectContaining({
          materialRef: a,
          accessEpoch: 1,
          role: 'inherited-access',
        }),
        expect.objectContaining({
          materialRef: b,
          accessEpoch: 1,
          role: 'inherited-access',
        }),
      ]),
    },
  });
  // Loss in the base doesn't hide an independent correction, but still fences every consumer.
  lose(record);
  expect(h.read('selection')).toMatchObject({
    value: [targetA, targetB],
    stale: false,
  });
  expect(h.explain('selection')).toEqual(hidden);
  expect(h.read('derived')).toEqual(hidden);
  expect(h.search('Scarlet')).toEqual([item]);
  gain(record);
  await h.clock.to();
  expect(h.explain('selection')).toMatchObject({ value: [targetC] });

  lose(a);
  h.tx((tx) => h.p.clearUserValue(tx, item, 'selection'));
  gain(a);
  expect(h.read('selection')).toMatchObject({ value: [targetC] });
  expect(authored()).toEqual({
    user_value_json: null,
    user_set_at: null,
    user_note: null,
    user_suppressed: 0,
  });
  expect(h.search('Scarlet')).toEqual([]);
  expect(h.search('Baseline')).toEqual([item]);
  set();
  h.tx((tx) => h.p.materialDeleted(tx, a));
  h.tx((tx) => h.p.materialDeleted(tx, a));
  h.tx((tx) => h.p.materialChanged(tx, a, 200));
  gain(a);
  expect(h.read('selection')).toEqual(hidden);
  expect(h.search('Scarlet')).toEqual([]);
  expect(
    h.tx((tx) =>
      tx.db.get(sql`SELECT deleted, accessible, access_epoch, current_version
    FROM material_state WHERE material_ref = ${a}`),
    ),
  ).toEqual({ deleted: 1, accessible: 0, access_epoch: 3, current_version: 1 });
});

test('reads and search fail closed even when stale index and provenance rows still exist', () => {
  const h = fixture();
  h.define({ ...source, correctable: false });
  h.define({ ...source, name: 'other' });
  h.allow(owner, record, alternate);
  h.tx((tx) => {
    h.p.writeSourceValue(
      tx,
      item,
      'title',
      { state: 'set', value: 'unique' },
      { sourceId: 'fixture', recordRef: record, lastReportedAt: 1000 },
      [h.p.captureMaterial(tx, record)],
    );
    h.p.writeSourceValue(
      tx,
      item,
      'other',
      { state: 'set', value: 'second' },
      { sourceId: 'fixture', recordRef: alternate, lastReportedAt: 1000 },
      [h.p.captureMaterial(tx, alternate)],
    );
    h.p.setUserValue(tx, item, 'other', { state: 'set', value: 'unique' });
  });
  expect(h.search('unique')).toEqual([item]); // Two property matches, one item.
  h.tx((tx) =>
    tx.db.run(
      sql`UPDATE material_state SET accessible = 0, access_epoch = 1 WHERE material_ref = ${record}`,
    ),
  );
  expect(h.read('title')).toEqual(hidden);
  expect(h.read('other')).toMatchObject({ value: 'unique' });
  h.tx((tx) =>
    tx.db
      .run(sql`DELETE FROM supporting_material WHERE property_ref = ${propertyKey(item, 'other')}
    AND slot = 'correction'`),
  );
  expect(h.read('other')).toEqual(hidden); // No silent fallback.
  expect(h.explain('other')).toMatchObject({ value: 'second' });
  expect(h.search('unique')).toEqual([]);
  expect(
    h.tx((tx) =>
      tx.db.all(sql`SELECT text FROM property_text_fts ORDER BY rowid`),
    ),
  ).toEqual([{ text: 'unique' }, { text: 'unique' }]);
});

test('name projections require current version and epoch evidence, without using IDs or mutating values', () => {
  const h = fixture();
  h.define({ ...references, origin: 'user', correctable: false });
  const nameRef = 'fixture:name:independent';
  h.p.registerReferenceNameProvider((_target, read) =>
    read(
      nameRef,
      (db) =>
        db.get<{ body: string }>(
          sql`SELECT body FROM fixture_records WHERE ref = ${nameRef}`,
        )!.body,
    ),
  );
  h.allow(owner, targetRef(targetA), nameRef);
  h.edit(nameRef, 1, 'Cinnabar');
  h.tx((tx) =>
    h.p.setUserValue(tx, item, 'selection', { state: 'set', value: [targetA] }),
  );
  expect(h.search('Cinnabar')).toEqual([item]);
  expect(h.search('a')).toEqual([]);
  h.edit(nameRef, 2, 'Jade');
  expect(h.search('Cinnabar')).toEqual([]);
  h.tx((tx) => h.p.refreshProjection(tx, item, 'selection'));
  expect(h.search('Jade')).toEqual([item]);
  const before = h.state('selection');
  h.tx((tx) => h.p.materialAccessLost(tx, [nameRef]));
  expect(h.read('selection')).toMatchObject({ value: [targetA] });
  expect(h.state('selection')).toEqual(before);
  expect(h.eventsFor('selection')).toHaveLength(1);
  expect(h.search('Jade')).toEqual([]);
  expect(h.tx((tx) => tx.db.all(sql`SELECT * FROM property_text_fts`))).toEqual(
    [],
  );
  h.tx((tx) => {
    h.p.materialAccessGained(tx, [nameRef]);
    h.p.refreshProjection(tx, item, 'selection');
  });
  expect(h.search('Jade')).toEqual([item]);
});

test('denied reads, invalid outputs and newly introduced cycles do not publish', async () => {
  const h = fixture();
  for (const name of ['denied', 'invalid', 'first', 'second'])
    h.define({ ...personalFlag, name });
  const loader = vi.fn(() => 'not exposed');
  h.p.registerComputer({
    itemKind: 'test',
    name: 'denied',
    compute(_item, _signal, ctx) {
      try {
        ctx.readMaterial(record, loader);
      } catch {
        /* Even a swallowed denial cannot publish. */
      }
      return { state: 'empty', provenance: rule };
    },
  });
  h.p.registerComputer({
    itemKind: 'test',
    name: 'invalid',
    compute: () => ({ state: 'set', value: 'not a flag', provenance: rule }),
  });
  h.p.registerComputer({
    itemKind: 'test',
    name: 'first',
    compute(itemRef, _signal, ctx) {
      ctx.readProperty(itemRef, 'second');
      return { state: 'set', value: true, provenance: rule };
    },
  });
  h.p.registerComputer({
    itemKind: 'test',
    name: 'second',
    compute(itemRef, _signal, ctx) {
      ctx.readProperty(itemRef, 'first');
      return { state: 'set', value: true, provenance: rule };
    },
  });
  h.allow(owner);
  h.enqueue('first');
  h.enqueue('invalid');
  h.enqueue('denied');
  h.start();
  await h.clock.to();
  h.enqueue('second');
  await h.clock.to(5000);
  expect(loader).not.toHaveBeenCalled();
  expect(h.history('denied')).toEqual(['rejected-access']);
  expect(h.history('invalid')).toEqual(['retry', 'retry', 'dead']);
  expect(h.history('second')).toEqual(['retry', 'retry', 'dead']);
  expect(h.read('denied')).toEqual(never);
  expect(h.read('invalid')).toEqual(never);
  expect(h.read('second')).toEqual(never);
  expect(h.eventsFor('first')).toHaveLength(1);
  expect(h.db.changeLog.head()).toBe(1);
});

test('temporary source hold hides supported values and search while fencing obsolete work', async () => {
  const h = fixture();
  h.define(source);
  h.define({ ...source, name: 'independent' });
  const started = barrier();
  const finish = barrier();
  h.define(sharedText);
  h.p.registerComputer({
    itemKind: 'test',
    name: 'summary',
    compute: async (_item, _signal, context) => {
      const fetched = context.readProperty(item, 'title');
      started.release();
      await finish.wait;
      return {
        state: 'set',
        value: fetched.state === 'set' ? fetched.value : 'unexpected',
        provenance: model,
      };
    },
  });
  h.allow(owner, record, alternate);
  h.tx((tx) => {
    h.p.bindSourceMaterial(tx, record, 'fixture-slack');
    h.p.setSourceGate(tx, 'fixture-slack', false, null, null, null);
    for (const [name, ref, text] of [
      ['title', record, 'Synthetic Slack source'],
      ['independent', alternate, 'Independent fixture'],
    ] as const) {
      h.p.writeSourceValue(
        tx,
        item,
        name,
        { state: 'set', value: text },
        { sourceId: 'fixture', recordRef: ref, lastReportedAt: 1 },
        [h.p.captureMaterial(tx, ref)],
      );
    }
  });
  h.start();
  h.enqueue('summary');
  await h.clock.to(h.clock.time + 5000);
  await started.wait;
  const head = h.db.changeLog.head();
  h.tx((tx) => h.p.setSourceGate(tx, 'fixture-slack', true, null, null, null));
  expect(h.read('title')).toEqual(hidden);
  expect(h.search('Slack')).toEqual([]);
  expect(h.read('independent')).toMatchObject({ value: 'Independent fixture' });
  expect(h.search('Independent')).toEqual([item]);
  expect(h.db.changeLog.head()).toBe(head); // Temporary access is not withdrawal.
  h.tx((tx) => h.p.setSourceGate(tx, 'fixture-slack', false, null, null, null));
  finish.release();
  await h.clock.to();
  expect(h.history('summary')).toContain('rejected-access');
  expect(h.read('title')).toMatchObject({ value: 'Synthetic Slack source' });
  expect(h.search('Slack')).toEqual([item]);
  expect(h.read('summary')).toEqual(never);
});
