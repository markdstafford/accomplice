import { eq, sql } from 'drizzle-orm';
import { Jobs } from '@accomplice/jobs';
import {
  Conversations,
  componentOf,
  registerConversationTuning,
  rowItemId,
} from '@accomplice/conversations';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  slackLiveState,
  sourceMessages,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
  type ExactOriginals,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
} from '@accomplice/store';
import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Lifecycle } from './lifecycle.js';
import { lifecycleRows, missingOriginals } from './schema/lifecycle.js';
import { day, lifecycleDefaults, registerLifecycleTuning } from './tuning.js';
import type { OutcomeEvidence } from './status.js';

const sourceId = 'test-source';
const viewer = 'Priya';
const epoch = 1_800_000_000_000;
const route = {
  profileId: 'fast',
  profileRevision: 1,
  identity: 'fixture-model',
  // A result from before identities were saved is matched by its own revision.
  made: (saved: { profileId: string; identity?: string | undefined }) =>
    (saved.identity ?? (saved.profileId === 'fast' && 'fixture-model')) ===
    'fixture-model',
};
const fakeProvenance = {
  profileId: route.profileId,
  profileRevision: route.profileRevision,
  identity: route.identity,
  provider: 'scripted',
  model: 'lifecycle-test',
};
const shortReply = (outcome: string | null) => ({
  title: 'Fixture',
  state: 'Open',
  mover: [],
  progress: null,
  outcome,
});
const snapshot = (sequence: number) =>
  ({ kind: 'snapshot', sequence }) as const;
const identity = (identifier: string) => ({ sourceId, identifier });
const stamp = (ms: number) => (ms / 1000).toFixed(6);
const normalizedBody = (text: string) => ({
  original: { text },
  normalize: () => ({
    markdown: text,
    translation: { occurrences: [] },
    context: {},
  }),
});
type Input = {
  kind: 'message' | 'activity';
  id: string;
  at: number;
  text: string;
};
const scenario = ({ entries }: { entries: Input[] }): OutcomeEvidence => {
  const found = entries
    .slice()
    .reverse()
    .find(({ text }) => ['live', 'reversed', 'drop'].includes(text));
  return found
    ? {
        verdict:
          found.text === 'live'
            ? 'achieved'
            : found.text === 'drop'
              ? 'abandoned'
              : 'unachieved_again',
        reason: found.text,
        witnesses: [{ kind: found.kind, id: found.id }],
      }
    : { verdict: 'unsettled', reason: 'No confirmation', witnesses: [] };
};
const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  try {
    for (const dispose of cleanup.splice(0).reverse()) await dispose();
  } finally {
    vi.useRealTimers();
  }
});

function fixture(
  options: {
    viewer?: string;
    file?: string;
    existing?: boolean;
    script?: (input: {
      entries: Input[];
      outcome?: string;
    }) => OutcomeEvidence | Promise<OutcomeEvidence>;
    fetch?: ExactOriginals;
    gateEnabled?: boolean;
    short?: () => unknown | Promise<unknown>;
    shortPauseMs?: number;
    evidencePaused?: boolean;
    providerHeld?: () => boolean;
    summaryEnabled?: boolean;
  } = {},
) {
  const who = options.viewer ?? viewer;
  const db = new ApplicationDatabase(options.file ?? ':memory:');
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db, {
    clock: {
      now: Date.now,
      timer(ms, fn) {
        const token = setTimeout(fn, ms);
        return () => clearTimeout(token);
      },
    },
  });
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  properties.registerItemKind(
    'participant',
    ({ itemId }) => 'participant:' + itemId,
  );
  const registry = new NamespaceRegistry();
  registerConversationTuning(registry);
  registerLifecycleTuning(registry);
  const config = new ConfigurationStore(db, registry);
  const generated = vi.fn(async (task: string) => {
    if (!options.short)
      return { kind: 'blocked', reason: 'fixture-unconfigured' } as const;
    const value =
      task === 'conversation-summary'
        ? { summary: 'Summary' }
        : await options.short();
    return {
      kind: 'result',
      value,
      provenance: { ...fakeProvenance, task },
    } as const;
  });
  const formation = new Conversations(
    db,
    jobs,
    records,
    properties,
    config,
    () => undefined,
    Date.now,
    undefined,
    {
      priority: () => 0,
      selectRoute: () => route,
      ...(options.shortPauseMs !== undefined && {
        tuning: {
          pauseMs: options.shortPauseMs,
          maxWaitMs: options.shortPauseMs,
        },
      }),
      ...(options.gateEnabled && {
        modelConfigured: (_tx, task) =>
          (task === 'conversation-properties' && !!options.short) ||
          (task === 'conversation-summary' && options.summaryEnabled === true),
      }),
      async generate(_job, task, _prompt, schema) {
        const result = await generated(task);
        return result.kind === 'result'
          ? { ...result, value: schema.parse(result.value) }
          : result;
      },
    },
  );
  const model = vi.fn(options.script ?? scenario);
  const reconsider = vi.fn();
  const fetch = vi.fn<ExactOriginals>(
    options.fetch ?? (async () => ({ status: 'retryable' })),
  );
  const lifecycle = new Lifecycle(db, properties, jobs, config, records, {
    now: Date.now,
    priority: () => 0,
    selectRoute: () => route,
    ...(options.gateEnabled && {
      generatedOutcome: true,
      propertiesOutstanding: (tx, address) =>
        formation.hasGeneratedPropertiesObligation(tx, address),
      modelConfigured: () => !options.evidencePaused,
    }),
    prepareProjection: (tx, viewer) => formation.prepareProjection(tx, viewer),
    async generate(_job, prompt, schema, _guards, _payload, validate) {
      if (options.providerHeld?.())
        return { kind: 'blocked', reason: 'fixture-evidence-provider' };
      const result = schema.parse(
        await model(JSON.parse(prompt.split('\n').at(-1)!)),
      );
      if (!validate(result))
        throw new Error('Fixture returned invalid evidence');
      return {
        kind: 'result',
        value: result,
        provenance: {
          model: 'lifecycle-test',
          profileId: 'fast',
          profileRevision: 1,
          identity: route.identity,
          provider: 'scripted',
          task: 'outcome-evidence',
        },
      };
    },
    reconsider,
    author: () => undefined,
    fetchOriginal: fetch,
  });
  formation.observeProjection(lifecycle);
  formation.initialize();
  properties.seal();
  if (!options.existing)
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'T1',
          workspaceName: 'Lifecycle fixture',
          workspaceDomain: 'test',
          slackUserId: who,
          slackUserDisplayName: null,
          appId: 'A1',
          grantedScopes: [],
        },
        epoch,
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(epoch), epoch);
    });
  jobs.start();
  let alive = true;
  const stop = async () => {
    if (!alive) return;
    alive = false;
    const done = jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    db.close();
  };
  cleanup.push(stop);
  const access = (place: string, visible: boolean, seq: number) =>
    db.transaction((tx) =>
      records.access(
        tx,
        {
          place: identity(place),
          viewer: who,
          visible,
          sourceVersion: snapshot(seq),
        },
        Date.now(),
      ),
    );
  const gate = (held: boolean) =>
    db.transaction((tx) => {
      tx.db
        .insert(slackLiveState)
        .values({
          sourceId,
          binding: 'fixture-binding',
          held,
          accessGeneration: Number(held),
        })
        .onConflictDoUpdate({
          target: slackLiveState.sourceId,
          set: {
            held,
            ...(held
              ? {
                  accessGeneration: sql`${slackLiveState.accessGeneration} + 1`,
                }
              : {}),
          },
        })
        .run();
      records.setSourceGate(tx, sourceId, held, null, null);
      if (!held) lifecycle.wakeSource(tx, sourceId);
    });
  const place = (id: string, visible = true) => {
    access(id, visible, 1);
    db.transaction((tx) =>
      records.place(
        tx,
        {
          ...identity(id),
          type: 'channel',
          link: null,
          name: id,
          sourceVersion: snapshot(1),
        },
        Date.now(),
        who,
      ),
    );
  };
  const post = (
    channel: string,
    at: number,
    text: string,
    parent?: number,
    editedAt?: number,
  ) =>
    db.transaction((tx) =>
      records.message(
        tx,
        {
          ...identity(channel + '/' + stamp(at)),
          place: identity(channel),
          link: null,
          sourceTime: at,
          timestamp: stamp(at),
          sourceVersion:
            editedAt === undefined
              ? { kind: 'original' }
              : { kind: 'edited', edited: stamp(editedAt) },
          ...(parent === undefined
            ? {}
            : { parent: identity(channel + '/' + stamp(parent)) }),
          markup: { text, mentions: [], links: [], references: [] },
          body: normalizedBody(text),
        },
        Date.now(),
        who,
      ),
    ).id;
  const address = (id: string) => formation.addressOf(id, who)!;
  const read = (address: string) =>
    db.transaction((tx) => {
      const result = formation.readInstallation(tx, address, false, true);
      if (result.kind !== 'row') throw new Error('Expected a readable row');
      return result.row.properties as Record<string, unknown>;
    });
  const component = (id: string) => db.read((db) => componentOf(db, id))!;
  const merge = (left: string, right: string) => {
    const proof = (id: string) =>
      db.transaction((tx) =>
        properties.captureMaterial(tx, 'source-message:' + id),
      );
    const a = component(left),
      b = component(right);
    return formation.merge(
      [a, b],
      [{ left: a, right: b, bundles: [[proof(left), proof(right)]] }],
    );
  };
  const settle = () =>
    vi.advanceTimersByTimeAsync(lifecycleDefaults.pauseMs + 100);
  const semantics = () =>
    db.read((db) =>
      db
        .all<{ kind: string }>(
          sql`
    SELECT kind FROM change_log WHERE kind IN ('conversation.outcome-status.changed','conversation.lifecycle-state.changed')
    ORDER BY position
  `,
        )
        .map(({ kind }) => kind),
    );
  return {
    db,
    jobs,
    formation,
    records,
    properties,
    who,
    model,
    generated,
    gate,
    reconsider,
    fetch,
    place,
    access,
    post,
    address,
    read,
    component,
    merge,
    settle,
    firstGate: (address: string) =>
      db.read(
        (db) =>
          db
            .select()
            .from(lifecycleRows)
            .where(eq(lifecycleRows.address, address))
            .get()?.evidenceGate,
      ),
    semantics,
    stop,
  };
}

const pending = { state: 'pending', stale: false };
const set = (value: unknown, stale = false) => ({ state: 'set', stale, value });
function workClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(epoch);
}

test('runs Priya’s rollout, including a durable boundary, reaffirmation and edit reversal', async () => {
  workClock();
  const file = mkdtempSync(join(tmpdir(), 'lifecycle-'));
  cleanup.push(() => rmSync(file, { recursive: true, force: true }));
  let f = fixture({ file: join(file, 'db') });
  f.place('C1');
  const question = f.post('C1', epoch, 'Should we ship?');
  const address = f.address(question);
  expect(f.read(address)).toMatchObject({
    outcomeStatus: pending,
    lifecycleState: pending,
    lastQualifyingActivityAt: set(epoch),
    fidelity: set('full'),
  });
  await f.settle();
  expect(f.read(address)).toMatchObject({
    outcomeStatus: set('unachieved'),
    lifecycleState: set('active'),
  });
  const before = f.semantics();
  await vi.advanceTimersByTimeAsync(7 * day - (Date.now() - epoch) - 10);
  await f.stop();
  f = fixture({ file: join(file, 'db'), existing: true });
  await vi.advanceTimersByTimeAsync(9);
  // Observe the timer's committed transition before performing a detail read.
  expect(f.semantics()).toEqual([
    ...before,
    'conversation.lifecycle-state.changed',
  ]);
  expect(f.model).not.toHaveBeenCalled();
  expect(f.read(address)).toMatchObject({ lifecycleState: set('inactive') });
  const followUp = Date.now();
  f.post('C1', followUp, 'Are we shipping?', epoch);
  expect(f.read(address)).toMatchObject({
    outcomeStatus: set('unachieved', true),
    lifecycleState: set('active', true),
  });
  const confirmedAt = followUp + 1;
  const confirmation = f.post('C1', confirmedAt, 'live', epoch);
  await f.settle();
  expect(f.read(address)).toMatchObject({
    outcomeStatus: {
      ...set('achieved'),
      explanation: {
        reason: 'live',
        witnesses: [{ kind: 'message', id: confirmation }],
      },
    },
    lifecycleState: set('complete'),
    lastQualifyingActivityAt: set(confirmedAt),
  });
  const ackAt = Date.now();
  f.db.transaction((tx) =>
    f.records.reaction(
      tx,
      identity('C1/' + stamp(confirmedAt)),
      'ack',
      'U5',
      stamp(ackAt),
      10,
      true,
      Date.now(),
      f.who,
    ),
  );
  expect(f.read(address)).toMatchObject({
    lifecycleState: set('complete', true),
    lastQualifyingActivityAt: set(ackAt),
  });
  await f.settle();
  const reaffirmAt = Date.now();
  f.post('C1', reaffirmAt, 'live', epoch);
  expect(f.reconsider).toHaveBeenCalledTimes(1);
  await f.settle();
  expect(f.read(address)).toMatchObject({
    lifecycleState: set('complete'),
    lastQualifyingActivityAt: set(reaffirmAt),
  });
  const correctedAt = Date.now();
  f.post('C1', reaffirmAt, 'reversed', epoch, correctedAt);
  expect(f.read(address)).toMatchObject({
    outcomeStatus: set('achieved', true),
    lifecycleState: set('complete', true),
  });
  await f.settle();
  expect(f.read(address)).toMatchObject({
    outcomeStatus: set('unachieved'),
    lifecycleState: set('active'),
    lastQualifyingActivityAt: set(correctedAt),
  });
});

test('matches only readable activities on the exact source-qualified work item', async () => {
  workClock();
  const f = fixture();
  f.place('C1');
  const askedAt = epoch - 8 * day;
  const id = f.post('C1', askedAt, 'Still blocked?');
  const address = f.address(id);
  f.db.transaction((tx) => {
    for (const identifier of ['ENG-1', 'ENG-2'])
      f.records.workItem(
        tx,
        {
          ...identity(identifier),
          link: null,
          title: identifier,
          state: 'blocked',
          assignee: null,
          requestedActors: [],
          sourceVersion: snapshot(1),
          visibility: { viewer },
        },
        Date.now(),
      );
    f.records.evidence(tx, {
      sourceId,
      subject: identity('ENG-1'),
      subjectKind: 'work-item',
      factKey: 'explicit-association',
      visibility: { viewer, place: identity('C1') },
      sourceVersion: snapshot(1),
      assertion: {
        state: 'asserted',
        value: {
          kind: 'conversation-about-work-item',
          message: identity('C1/' + stamp(askedAt)),
        },
      },
    });
  });
  await f.settle();
  expect(f.read(address)).toMatchObject({ lifecycleState: set('inactive') });
  const activity = (item: string, who: string, identifier: string) =>
    f.db.transaction((tx) =>
      f.records.activity(
        tx,
        {
          ...identity(identifier),
          affected: identity(item),
          affectedKind: 'work-item',
          sourceVersion: snapshot(1),
          actor: null,
          link: null,
          type: 'changed',
          result: { kind: 'work-item-status', state: 'unblocked' },
          sourceTime: Date.now(),
          visibility: { viewer: who },
        },
        Date.now(),
        who,
      ),
    );
  const before = f.read(address);
  activity('ENG-2', viewer, 'unrelated');
  activity('ENG-1', 'Curtis', 'hidden');
  expect(f.read(address)).toEqual(before);
  const at = Date.now();
  activity('ENG-1', viewer, 'authorized');
  expect(f.read(address)).toMatchObject({
    lastQualifyingActivityAt: set(at),
    lifecycleState: set('active', true),
  });
  await f.settle();
  expect(f.read(address)).toMatchObject({
    outcomeStatus: set('unachieved'),
    lifecycleState: set('active'),
  });
});

test('withdraws consumed private evidence before a late result can publish; Curtis sees no hints', async () => {
  workClock();
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  cleanup.push(release);
  let hold = false;
  const f = fixture({
    script: async (input) => {
      if (hold) await barrier;
      return scenario(input);
    },
  });
  const c = fixture({ viewer: 'Curtis' });
  try {
    const date = epoch - 8 * day;
    for (const x of [f, c]) {
      x.place('PUBLIC');
      x.place('PRIVATE', x === f);
      const a = x.post('PUBLIC', date, 'Did the rollout finish?');
      const b = x.post('PRIVATE', epoch, 'live');
      if (x === f) x.merge(a, b);
      await x.settle();
      const address = x.address(a);
      expect(x.read(address)).toMatchObject(
        x === f
          ? { outcomeStatus: set('achieved'), lifecycleState: set('complete') }
          : {
              outcomeStatus: set('unachieved'),
              lifecycleState: set('inactive'),
              lastQualifyingActivityAt: set(date),
              fidelity: set('full'),
            },
      );
    }
    const pub = f.post('PUBLIC', date + 1000, 'Possibly?', date);
    const address = f.address(pub);
    hold = true;
    await f.settle();
    expect(
      f.model.mock.lastCall?.[0].entries.some((entry) => entry.text === 'live'),
    ).toBe(true);
    f.access('PRIVATE', false, 2);
    const current = f.address(pub);
    expect(f.read(current)).toMatchObject({
      outcomeStatus: pending,
      lifecycleState: pending,
      lastQualifyingActivityAt: set(date + 1000),
    });
    // Regain does not allow the old attempt (or its old explanation) to publish.
    f.access('PRIVATE', true, 3);
    hold = false;
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.read(f.address(pub))).toMatchObject({ outcomeStatus: pending });
    expect(
      f.db.read((db) =>
        db.all(sql`SELECT a.outcome FROM job_attempts a JOIN jobs j ON a.job_id=j.id
      WHERE j.type='lifecycle.evidence' AND a.outcome='rejected-access'`),
      ),
    ).not.toHaveLength(0);
    expect(address).toBeTruthy();
  } finally {
    release();
  }
});

test('separates exact original disclosure and fetch permissions, and follows independent recovery', async () => {
  workClock();
  const f = fixture();
  f.place('C0');
  f.place('SECRET', false);
  const anchorAt = epoch - 1000;
  const anchor = f.post('C0', anchorAt, 'Reference to expected original');
  const address = f.address(anchor);
  const expected = 'SECRET/' + stamp(epoch - 2000);
  const relation = (present: boolean, seq: number) =>
    f.db.transaction((tx) =>
      f.records.evidence(tx, {
        sourceId,
        subject: identity(expected),
        subjectKind: 'message',
        factKey: 'known-original',
        sourceVersion: snapshot(seq),
        visibility: { viewer, place: identity('C0') },
        assertion: present
          ? {
              state: 'asserted',
              value: {
                kind: 'expected-original',
                message: identity('C0/' + stamp(anchorAt)),
                place: identity('SECRET'),
                nativeId: expected,
              },
            }
          : { state: 'withdrawn' },
      }),
    );
  relation(true, 1);
  expect(f.read(address)).toMatchObject({
    fidelity: {
      ...set('partial'),
      missingOriginals: [{ reason: 'not_visible' }],
    },
  });
  await f.settle();
  expect(f.fetch).not.toHaveBeenCalled();
  relation(false, 2);
  expect(f.read(address)).toMatchObject({ fidelity: set('full') });
  relation(true, 3);
  f.access('SECRET', true, 2);
  await f.settle();
  expect(f.fetch).toHaveBeenCalledTimes(1);
  expect(f.read(address)).toMatchObject({
    fidelity: {
      ...set('partial'),
      missingOriginals: [{ reason: 'unknown' }],
    },
    lastQualifyingActivityAt: set(anchorAt),
  });
  f.post('SECRET', epoch - 2000, 'Recovered');
  expect(f.read(address)).toMatchObject({
    fidelity: set('full'),
    lastQualifyingActivityAt: set(anchorAt),
  });
});

test('merge and split clear settlement rather than letting it follow an address', async () => {
  workClock();
  let releaseOld!: () => void;
  const oldAttempt = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });
  let hold = false;
  let captured = false;
  const f = fixture({
    script: async (input) => {
      const combined =
        input.entries.some(({ text }) => text === 'live') &&
        input.entries.some(({ text }) => text === 'still open');
      if (combined && hold) {
        captured = true;
        await oldAttempt;
        return scenario(input);
      }
      return combined
        ? {
            verdict: 'unsettled',
            reason: 'Combined outcome still open',
            witnesses: [],
          }
        : scenario(input);
    },
  });
  f.place('LEFT');
  f.place('RIGHT');
  const a = f.post('LEFT', epoch, 'live');
  const b = f.post('RIGHT', epoch + 100, 'still open');
  await f.settle();
  expect(f.read(f.address(a))).toMatchObject({
    lifecycleState: set('complete'),
  });
  const component = f.merge(a, b);
  const address = f.address(a);
  expect(f.read(address)).toMatchObject({
    outcomeStatus: pending,
    lifecycleState: pending,
    lastQualifyingActivityAt: set(epoch + 100),
  });
  const generation = () =>
    f.db.read(
      (db) =>
        db
          .select()
          .from(lifecycleRows)
          .where(eq(lifecycleRows.address, address))
          .get()?.topology,
    );
  expect(generation()).toBeGreaterThan(0);
  await f.settle();
  expect(f.read(address)).toMatchObject({
    outcomeStatus: set('unachieved'),
    lifecycleState: set('active'),
  });
  try {
    hold = true;
    f.post('LEFT', Date.now(), 'new detail', epoch);
    await f.settle();
    expect(captured).toBe(true);
    const support = f.db.transaction((tx) =>
      f.properties.captureMaterial(tx, 'source-message:' + a),
    );
    f.formation.split(component, [b], [[support]]);
    const results = [f.address(a), f.address(b)];
    for (const result of results)
      expect(f.read(result)).toMatchObject({ outcomeStatus: pending });
    hold = false;
    releaseOld();
    await vi.advanceTimersByTimeAsync(1);
    for (const result of results)
      expect(f.read(result)).toMatchObject({ outcomeStatus: pending });
    expect(
      f.db.read((db) =>
        db.all(sql`
      SELECT a.id FROM job_attempts a JOIN jobs j ON a.job_id=j.id
      WHERE j.type='lifecycle.evidence' AND a.outcome='rejected-access'
    `),
      ),
    ).not.toHaveLength(0);
  } finally {
    releaseOld();
  }
  await f.settle();
  expect(f.read(f.address(a))).toMatchObject({
    outcomeStatus: set('achieved'),
  });
  expect(f.read(f.address(b))).toMatchObject({
    outcomeStatus: set('unachieved'),
    lastQualifyingActivityAt: set(epoch + 100),
  });
  const winner = f.address(a);
  expect(
    f.db.read((db) =>
      f.properties.readValue(
        db,
        { itemKind: 'conversation', itemId: rowItemId(winner) },
        'fidelity',
      ),
    ).state,
  ).toBe('set');
  expect(f.db.read((db) => db.select().from(missingOriginals).all())).toEqual(
    [],
  );
});

test('the cap admits a continuous burst and rejects an obsolete result before the successor', async () => {
  workClock();
  let release!: () => void;
  const first = new Promise<void>((resolve) => {
    release = resolve;
  });
  let attempts = 0;
  const f = fixture({
    script: async (input) => {
      if (++attempts === 1) await first;
      return scenario(input);
    },
  });
  try {
    f.place('C1');
    const root = f.post('C1', epoch, 'Question');
    const address = f.address(root);
    for (let n = 1; n < 20; n++) {
      await vi.advanceTimersByTimeAsync(1500);
      f.post('C1', Date.now(), 'Still talking', epoch);
    }
    expect(f.model).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    expect(f.model).toHaveBeenCalledTimes(1);
    expect(f.read(address)).toMatchObject({ outcomeStatus: pending });
    const newer = f.post('C1', Date.now(), 'live', epoch);
    release();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.read(address)).toMatchObject({
      outcomeStatus: pending,
    });
    await f.settle();
    expect(f.read(address)).toMatchObject({
      outcomeStatus: {
        ...set('achieved'),
        explanation: { witnesses: [{ kind: 'message', id: newer }] },
      },
    });
  } finally {
    release();
  }
});

test('confirmed deletion does not postpone a separate unknown retry across restart', async () => {
  workClock();
  const file = mkdtempSync(join(tmpdir(), 'lifecycle-retry-'));
  cleanup.push(() => rmSync(file, { recursive: true, force: true }));
  const path = join(file, 'db');
  let f = fixture({ file: path });
  f.place('C1');
  const missingAt = epoch - 1000;
  const root = f.post('C1', epoch, 'Open question', missingAt);
  const address = f.address(root);
  const goneAt = epoch - 2000;
  f.db.transaction((tx) => {
    f.records.message(
      tx,
      {
        ...identity('C1/' + stamp(goneAt)),
        place: identity('C1'),
        link: null,
        timestamp: stamp(goneAt),
        sourceTime: goneAt,
        sourceVersion: { kind: 'deleted' },
      },
      Date.now(),
      viewer,
    );
    f.records.evidence(tx, {
      sourceId,
      subject: identity('C1/' + stamp(goneAt)),
      subjectKind: 'message',
      factKey: 'another-exact-original',
      visibility: { viewer, place: identity('C1') },
      sourceVersion: snapshot(1),
      assertion: {
        state: 'asserted',
        value: {
          kind: 'expected-original',
          message: identity('C1/' + stamp(epoch)),
          place: identity('C1'),
          nativeId: 'C1/' + stamp(goneAt),
        },
      },
    });
  });
  await f.settle();
  expect(f.read(address)).toMatchObject({
    fidelity: {
      ...set('partial'),
      missingOriginals: expect.arrayContaining([
        { id: expect.any(String), reason: 'deleted' },
        { id: expect.any(String), reason: 'unknown' },
      ]),
    },
  });
  const unknown = 'C1/' + stamp(missingAt);
  expect(f.fetch.mock.calls.map(([target]) => target.nativeId)).toEqual([
    unknown,
  ]);
  await f.stop();
  f = fixture({ file: path, existing: true });
  await vi.advanceTimersByTimeAsync(28_000);
  expect(f.fetch.mock.calls.map(([target]) => target.nativeId)).toEqual([
    unknown,
  ]);
  const recovered = f.post('C1', missingAt, 'Older original');
  const restoredAddress = f.address(recovered);
  expect(f.read(restoredAddress)).toMatchObject({
    fidelity: { ...set('partial'), missingOriginals: [{ reason: 'deleted' }] },
    lastQualifyingActivityAt: set(epoch),
  });
});

test('a writer rollback preserves the property, event and job state as a unit', async () => {
  workClock();
  const f = fixture();
  f.place('C1');
  const root = f.post('C1', epoch, 'live');
  const address = f.address(root);
  await f.settle();
  const before = f.read(address);
  const events = f.semantics();
  const jobRows = () =>
    f.db.read((db) =>
      db.all(sql`SELECT * FROM jobs WHERE type LIKE 'lifecycle.%' ORDER BY id`),
    );
  const jobs = jobRows();
  f.db.transaction((tx) =>
    tx.db.run(sql`
    CREATE TEMP TRIGGER fail_lifecycle_event BEFORE INSERT ON main.change_log
    WHEN NEW.kind='conversation.outcome-status.changed' AND NEW.withdrawal=1
    BEGIN SELECT RAISE(ABORT,'synthetic lifecycle rollback'); END
  `),
  );
  expect(() =>
    f.db.transaction((tx) =>
      f.records.message(
        tx,
        {
          ...identity('C1/' + stamp(epoch)),
          place: identity('C1'),
          link: null,
          timestamp: stamp(epoch),
          sourceTime: epoch,
          sourceVersion: { kind: 'deleted' },
        },
        Date.now(),
        viewer,
      ),
    ),
  ).toThrow();
  expect(f.read(address)).toEqual(before);
  expect(f.semantics()).toEqual(events);
  expect(jobRows()).toEqual(jobs);
});

test('recovery can refresh the evidence for a structural member without creating an edit event', async () => {
  workClock();
  const f = fixture();
  f.place('C1');
  const identityAndPlacement = {
    ...identity('C1/' + stamp(epoch)),
    place: identity('C1'),
    link: null,
    sourceTime: epoch,
    timestamp: stamp(epoch),
  };
  const id = f.db.transaction((tx) =>
    f.records.message(
      tx,
      {
        ...identityAndPlacement,
        sourceVersion: { kind: 'original' },
        originalMissing: true,
      },
      Date.now(),
      viewer,
    ),
  ).id;
  const address = f.address(id);
  await f.settle();
  expect(f.read(address)).toMatchObject({
    fidelity: { ...set('partial'), missingOriginals: [{ reason: 'unknown' }] },
    lastQualifyingActivityAt: set(epoch),
  });
  await vi.advanceTimersByTimeAsync(1000);
  const text = 'live';
  f.db.transaction((tx) => {
    f.records.markOriginalsFetch(tx);
    f.records.message(
      tx,
      {
        ...identityAndPlacement,
        sourceVersion: { kind: 'edited', edited: stamp(Date.now()) },
        markup: { text, mentions: [], links: [], references: [] },
        body: {
          original: { text },
          normalize: (original) => ({
            markdown: original.text ?? '',
            translation: {},
            context: {},
          }),
        },
      },
      Date.now(),
      viewer,
    );
  });
  expect(f.read(address)).toMatchObject({
    fidelity: set('full'),
    lastQualifyingActivityAt: set(epoch),
  });
  await f.settle();
  expect(f.read(address)).toMatchObject({
    outcomeStatus: set('achieved'),
    lastQualifyingActivityAt: set(epoch),
  });
});

test('identical reaction aggregates preserve material versions, model jobs and dispatch counts', async () => {
  workClock();
  const f = fixture();
  f.place('C1');
  const key = identity('C1/' + stamp(epoch));
  const observe = (sequence: number) =>
    f.db.transaction((tx) =>
      f.records.message(
        tx,
        {
          ...key,
          place: identity('C1'),
          link: null,
          timestamp: stamp(epoch),
          sourceTime: epoch,
          sourceVersion: { kind: 'original', observation: sequence },
          markup: { text: 'live', mentions: [], links: [], references: [] },
          reactions: [{ name: 'ack', count: 1, users: ['U5'] }],
          body: normalizedBody('live'),
        },
        Date.now(),
        f.who,
      ),
    );
  const accepted = observe(1);
  const address = f.address(accepted.id);
  await vi.advanceTimersByTimeAsync(60_100);
  expect(f.model).toHaveBeenCalledTimes(1);
  expect(f.generated).toHaveBeenCalledTimes(2);
  const modelJobs = () =>
    f.db.read((db) =>
      db.all(sql`
    SELECT * FROM jobs WHERE type='lifecycle.evidence' OR
      type IN ('conversations.conversation-properties','conversations.conversation-summary') ORDER BY id
  `),
    );
  const savedJobs = modelJobs();
  const eventAt = Date.now();
  const reaction = (sequence: number) =>
    f.db.transaction((tx) =>
      f.records.reaction(
        tx,
        key,
        'ack',
        'U5',
        stamp(eventAt),
        sequence,
        true,
        Date.now(),
        f.who,
      ),
    );
  // The live event is newer information about when this existing aggregate occurred.
  reaction(2);
  expect(f.read(address)).toMatchObject({
    outcomeStatus: set('achieved'),
    lastQualifyingActivityAt: set(eventAt),
  });
  observe(3);
  reaction(4);
  await vi.advanceTimersByTimeAsync(60_100);
  expect(modelJobs()).toEqual(savedJobs);
  expect(f.model).toHaveBeenCalledTimes(1);
  expect(f.generated).toHaveBeenCalledTimes(2);
  expect(
    f.db.read(
      (db) =>
        db
          .select()
          .from(sourceMessages)
          .where(eq(sourceMessages.id, accepted.id))
          .get()?.materialVersion,
    ),
  ).toBe(accepted.materialVersion);
  expect(f.read(address)).toMatchObject({
    lastQualifyingActivityAt: set(eventAt),
  });
});

test('reopening a quiet gate keeps all permitted lifecycle slots and dispatches nothing', async () => {
  workClock();
  const f = fixture();
  f.place('C1');
  const id = f.db.transaction((tx) => {
    f.records.markHistoryPage(tx);
    const original = f.records.message(
      tx,
      {
        ...identity('C1/' + stamp(epoch)),
        place: identity('C1'),
        timestamp: stamp(epoch),
        sourceTime: epoch,
        sourceVersion: { kind: 'original', observation: 1 },
        link: null,
        markup: { text: 'live', mentions: [], links: [], references: [] },
        body: normalizedBody('live'),
      },
      Date.now(),
      f.who,
    );
    f.records.historyFinished(tx);
    return original.id;
  });
  const address = f.address(id);
  await vi.advanceTimersByTimeAsync(60_100);
  const saved = f.read(address);
  expect(saved).toMatchObject({
    outcomeStatus: set('achieved'),
    lifecycleState: set('complete'),
    fidelity: set('full'),
  });
  const evidence = () =>
    f.db.read((db) =>
      f.properties.readValue(
        db,
        {
          itemKind: 'conversation',
          itemId: rowItemId(address),
        },
        'outcomeEvidence',
      ),
    );
  const originalEvidence = evidence();
  expect(originalEvidence).toMatchObject({ state: 'set', stale: false });
  const jobs = () =>
    f.db.read((db) =>
      db.all(sql`
    SELECT * FROM jobs WHERE type LIKE 'lifecycle.%' OR type LIKE 'conversations.conversation-%' ORDER BY id
  `),
    );
  expect(jobs()).toContainEqual(
    expect.objectContaining({
      type: 'lifecycle.evidence',
      priority_class: 'background',
    }),
  );
  const originalJobs = jobs();
  const originalHead = f.db.changeLog.head();
  f.gate(true);
  await f.settle();
  expect(f.read(address)).toEqual(saved);
  expect(evidence()).toEqual(originalEvidence);
  f.gate(false);
  await f.settle();
  expect(f.read(address)).toEqual(saved);
  expect(evidence()).toEqual(originalEvidence);
  expect(jobs()).toEqual(originalJobs);
  expect(f.db.changeLog.head()).toBe(originalHead);
  expect(f.model).toHaveBeenCalledTimes(1);
  expect(f.generated).toHaveBeenCalledTimes(2);
  expect(f.fetch).not.toHaveBeenCalled();
});

test('recovery interrupted by a gate hold parks without changing its ledger and retries on reopen', async () => {
  workClock();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = fixture();
  f.fetch.mockImplementationOnce(async () => {
    await gate;
    return { status: 'held' };
  });
  try {
    f.place('C1');
    const id = f.post('C1', epoch, 'Reply', epoch - 1000);
    const address = f.address(id);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.fetch).toHaveBeenCalledTimes(1);
    const ledger = () =>
      f.db.read((db) => db.select().from(missingOriginals).get());
    const before = ledger();
    expect(before).toMatchObject({ reason: 'unknown', attempts: 0 });
    f.gate(true);
    release();
    await vi.advanceTimersByTimeAsync(1);
    const recoveryJob = () =>
      f.db.read((db) =>
        db.get(sql`
      SELECT state, attempts, blocked_reason FROM jobs WHERE type='lifecycle.original' ORDER BY id DESC
    `),
      );
    expect(recoveryJob()).toEqual({
      state: 'blocked',
      attempts: 0,
      blocked_reason: 'slack-live-session:' + sourceId,
    });
    expect(ledger()).toEqual(before);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.fetch).toHaveBeenCalledTimes(1);
    f.gate(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.fetch).toHaveBeenCalledTimes(2);
    expect(ledger()).toMatchObject({ reason: 'unknown', attempts: 1 });
    expect(f.read(address)).toMatchObject({
      fidelity: { value: 'partial', missingOriginals: [{ reason: 'unknown' }] },
    });
  } finally {
    release();
  }
});

test('absent target ACL is unknown and rechecked without requesting an unauthorized original', async () => {
  workClock();
  const f = fixture();
  f.place('PUBLIC');
  const message = identity('PUBLIC/' + stamp(epoch));
  const id = f.post('PUBLIC', epoch, 'Explicitly identifies another original');
  const address = f.address(id);
  const place = identity('UNCHECKED');
  const nativeId = 'UNCHECKED/' + stamp(epoch - 1000);
  f.db.transaction((tx) =>
    f.records.evidence(tx, {
      sourceId,
      subject: identity(nativeId),
      subjectKind: 'message',
      factKey: 'expected-unchecked',
      sourceVersion: snapshot(1),
      visibility: { viewer, place: identity('PUBLIC') },
      assertion: {
        state: 'asserted',
        value: { kind: 'expected-original', message, place, nativeId },
      },
    }),
  );
  expect(f.read(address)).toMatchObject({
    fidelity: { value: 'partial', missingOriginals: [{ reason: 'unknown' }] },
  });
  await vi.advanceTimersByTimeAsync(1);
  const ledger = () =>
    f.db.read((db) => db.select().from(missingOriginals).get());
  expect(ledger()).toMatchObject({
    reason: 'unknown',
    attempts: 0,
    retryAt: epoch + 30_000,
    epoch: null,
  });
  expect(f.fetch).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(ledger()).toMatchObject({
    reason: 'unknown',
    attempts: 0,
    retryAt: epoch + 60_000,
  });
  expect(f.fetch).not.toHaveBeenCalled();
  f.access('UNCHECKED', true, 1);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.fetch).toHaveBeenCalledTimes(1);
});

test('the soft deadline starts only after source admission and releases once without properties work', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
  const f = fixture({ gateEnabled: true });
  f.place('C');
  f.gate(true);
  const address = f.address(f.post('C', epoch, 'Is it ready?'));
  await vi.advanceTimersByTimeAsync(180_000);
  expect(f.firstGate(address) ?? null).toBeNull();
  expect(f.model).not.toHaveBeenCalled();

  f.gate(false);
  await f.settle();
  const gate = f.firstGate(address);
  expect(gate).toMatchObject({ phase: 'initial' });
  if (!gate || gate.phase !== 'initial')
    throw new Error('Expected an open window');
  expect(gate.startedAt).toBeGreaterThanOrEqual(epoch + 180_000);
  await vi.advanceTimersByTimeAsync(gate.deadline - Date.now() - 1);
  expect(f.model).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20);
  expect(f.model).toHaveBeenCalledExactlyOnceWith({
    entries: [expect.objectContaining({ text: 'Is it ready?' })],
  });
  expect(f.firstGate(address)).toEqual({ phase: 'released' });
});

test('a hold spanning a deadline invalidates the open window instead of authorizing first evidence', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
  const f = fixture({ gateEnabled: true });
  f.place('C');
  const address = f.address(f.post('C', epoch, 'Can we ship?'));
  await f.settle();
  const initial = f.firstGate(address);
  if (!initial || initial.phase !== 'initial')
    throw new Error('Expected an open window');

  f.gate(true);
  await vi.advanceTimersByTimeAsync(initial.deadline - Date.now() + 100);
  expect(f.model).not.toHaveBeenCalled();
  expect(f.firstGate(address)).toEqual(initial);
  f.gate(false);
  await f.settle();
  const reopened = f.firstGate(address);
  if (!reopened || reopened.phase !== 'initial')
    throw new Error('Expected a new window');
  expect(reopened.startedAt).toBeGreaterThan(initial.deadline);
  expect(reopened.gateGeneration).toBe(initial.gateGeneration + 1);
  expect(reopened.accessGeneration).toBe(initial.accessGeneration + 1);
  expect(f.model).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(reopened.deadline - Date.now() + 100);
  expect(f.model).toHaveBeenCalledTimes(1);
});

test('outstanding queued properties get time beyond the soft deadline and release evidence once', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
  const short = vi.fn(() => shortReply('Get a sign-off'));
  const f = fixture({ gateEnabled: true, short, shortPauseMs: 180_000 });
  f.place('C');
  const address = f.address(f.post('C', epoch, 'The patch is ready.'));
  await f.settle();
  await vi.advanceTimersByTimeAsync(121_000);
  expect(f.model).not.toHaveBeenCalled();
  expect(short).not.toHaveBeenCalled();
  expect(
    f.db.read((db) =>
      db.get(sql`SELECT state FROM jobs
    WHERE key = ${'conversations.conversation-properties:' + address} ORDER BY id DESC LIMIT 1`),
    ),
  ).toEqual({ state: 'pending' });
  expect(f.firstGate(address)).toMatchObject({ phase: 'extended' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(short).toHaveBeenCalledTimes(1);
  expect(f.model).toHaveBeenCalledExactlyOnceWith({
    outcome: 'Get a sign-off',
    entries: [expect.objectContaining({ text: 'The patch is ready.' })],
  });
  expect(f.firstGate(address)).toEqual({ phase: 'released' });
});

test.each([null, 'Get a sign-off'])(
  'the hard deadline survives restart; the late outcome %j adds only a changed-text call',
  async (outcome) => {
    vi.useFakeTimers();
    vi.setSystemTime(epoch);
    const directory = mkdtempSync(join(tmpdir(), 'evidence-deadline-'));
    cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const call = vi.fn(() => shortReply(outcome));
    const options = {
      file: join(directory, 'db.sqlite'),
      gateEnabled: true,
      short: call,
      shortPauseMs: 1_850_000,
    };
    const first = fixture(options);
    first.place('C');
    const address = first.address(first.post('C', epoch, 'Still working.'));
    await first.settle();
    await vi.advanceTimersByTimeAsync(121_000);
    const extended = first.firstGate(address);
    if (!extended || extended.phase !== 'extended')
      throw new Error('Expected an extension');
    expect(extended.deadline - extended.startedAt).toBe(1_800_000);
    await first.stop();

    const next = fixture({ ...options, existing: true });
    await next.settle();
    expect(next.firstGate(address)).toEqual(extended);
    await vi.advanceTimersByTimeAsync(extended.deadline - Date.now() - 1);
    expect(next.model).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(call).not.toHaveBeenCalled();
    expect(next.model).toHaveBeenCalledExactlyOnceWith({
      entries: [expect.objectContaining({ text: 'Still working.' })],
    });
    expect(next.firstGate(address)).toEqual({ phase: 'released' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(call).toHaveBeenCalledTimes(1);
    expect(next.model).toHaveBeenCalledTimes(outcome === null ? 1 : 2);
    if (outcome)
      expect(next.model).toHaveBeenLastCalledWith({
        outcome,
        entries: [expect.objectContaining({ text: 'Still working.' })],
      });
  },
);

test('a durable properties release survives a stale slot and restart before first evidence', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
  const directory = mkdtempSync(join(tmpdir(), 'evidence-released-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  let title = 'Initial title';
  const short = vi.fn(() => ({ ...shortReply('Same goal'), title }));
  const options = {
    file: join(directory, 'db.sqlite'),
    gateEnabled: true,
    short,
  };
  const first = fixture({ ...options, evidencePaused: true });
  first.place('C');
  const address = first.address(first.post('C', epoch, 'Draft.'));
  await vi.advanceTimersByTimeAsync(61_000);
  expect(short).toHaveBeenCalledTimes(1);
  expect(first.model).not.toHaveBeenCalled();
  expect(first.firstGate(address)).toEqual({ phase: 'released' });

  first.post('C', epoch, 'Edited draft.', undefined, Date.now());
  expect(
    first.db.read((db) =>
      first.properties.readValue(
        db,
        {
          itemKind: 'conversation',
          itemId: rowItemId(address),
        },
        'outcome',
      ),
    ),
  ).toMatchObject({ state: 'set', stale: true });
  await first.stop();

  title = 'Revised title';
  const resumed = fixture({ ...options, existing: true });
  await vi.advanceTimersByTimeAsync(lifecycleDefaults.pauseMs + 500);
  expect(resumed.model).toHaveBeenCalledExactlyOnceWith({
    outcome: 'Same goal',
    entries: [expect.objectContaining({ text: 'Edited draft.' })],
  });
  expect(short).toHaveBeenCalledTimes(1);
  expect(resumed.firstGate(address)).toEqual({ phase: 'released' });
  const evidenceJobs = () =>
    resumed.db.read((db) =>
      db.all(
        sql`SELECT id, last_trigger_seq FROM jobs WHERE type = 'lifecycle.evidence' ORDER BY id`,
      ),
    );
  const before = evidenceJobs();
  await vi.advanceTimersByTimeAsync(61_000);
  expect(short).toHaveBeenCalledTimes(2);
  expect(resumed.model).toHaveBeenCalledTimes(1);
  expect(evidenceJobs()).toEqual(before);
});

test('a timeout that was ready before a closed-and-reopened source cannot authorize first dispatch', async () => {
  workClock();
  let providerHeld = true;
  const f = fixture({ gateEnabled: true, providerHeld: () => providerHeld });
  f.place('C');
  const address = f.address(f.post('C', epoch, 'Await review.'));
  await f.settle();
  const initial = f.firstGate(address);
  if (!initial || initial.phase !== 'initial')
    throw new Error('Expected an open window');
  await vi.advanceTimersByTimeAsync(initial.deadline - Date.now() + 100);
  expect(f.firstGate(address)).toMatchObject({
    phase: 'timeout-ready',
    startedAt: initial.startedAt,
  });
  expect(f.model).not.toHaveBeenCalled();
  f.gate(true);
  f.gate(false);
  providerHeld = false;
  f.db.transaction((tx) => f.jobs.unblock(tx, 'fixture-evidence-provider'));
  await f.settle();
  const next = f.firstGate(address);
  if (!next || next.phase !== 'initial')
    throw new Error('Expected a fresh window');
  expect(next.startedAt).toBeGreaterThan(initial.deadline);
  expect(f.model).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(next.deadline - Date.now() + 100);
  expect(f.model).toHaveBeenCalledTimes(1);
});

test('legacy model slots make no boot or unchanged obligation calls and learn only on a normal changed-input refresh', async () => {
  workClock();
  const directory = mkdtempSync(join(tmpdir(), 'legacy-model-slots-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const options = {
    file: join(directory, 'db.sqlite'),
    gateEnabled: true,
    summaryEnabled: true,
    short: () => shortReply('Same goal'),
  };
  const seed = fixture(options);
  seed.place('C');
  const id = seed.post('C', epoch, 'Draft.');
  const address = seed.address(id);
  await vi.advanceTimersByTimeAsync(63_000);
  expect(seed.generated).toHaveBeenCalledTimes(2);
  expect(seed.model).toHaveBeenCalledTimes(1);
  await seed.stop();
  const offline = new ApplicationDatabase(options.file);
  try {
    offline.transaction((tx) =>
      tx.db.run(sql`UPDATE property_provenance
      SET details=CASE
        WHEN json_extract(details, '$.task') IN ('conversation-summary', 'conversation-properties')
        THEN json_set(json_remove(details, '$.identity', '$.inputFingerprint', '$.coverage'), '$.promptVersion', 1)
        ELSE json_remove(details, '$.identity', '$.inputFingerprint', '$.witnessSelector')
      END
      WHERE origin='model'`),
    );
  } finally {
    offline.close();
  }
  const f = fixture({ ...options, existing: true });
  const counts = () => [
    f.generated.mock.calls.filter(([task]) => task === 'conversation-summary')
      .length,
    f.generated.mock.calls.filter(
      ([task]) => task === 'conversation-properties',
    ).length,
    f.model.mock.calls.length,
  ];
  const stored = () =>
    f.db.read((db) =>
      db.all<{
        task: string;
        computed_at: number;
        fingerprint: string | null;
      }>(sql`
    SELECT json_extract(details, '$.task') AS task, computed_at,
      json_extract(details, '$.inputFingerprint') AS fingerprint
    FROM property_provenance WHERE origin='model' ORDER BY property_ref
  `),
    );
  await vi.advanceTimersByTimeAsync(61_100);
  expect(counts()).toEqual([0, 0, 0]);
  const legacy = stored();
  expect(legacy).toHaveLength(7);
  expect(legacy.every(({ fingerprint }) => fingerprint === null)).toBe(true);

  // Explicitly exercise the settled-slot branch in each normal handler. These
  // are unchanged v1 manifests, not v2 recipe hits.
  f.db.transaction((tx) => {
    for (const type of [
      'lifecycle.evidence',
      'conversations.conversation-summary',
      'conversations.conversation-properties',
    ])
      f.jobs.enqueue(tx, {
        type,
        key: type + ':' + address,
        payload: { address },
      });
  });
  await vi.advanceTimersByTimeAsync(61_100);
  expect(counts()).toEqual([0, 0, 0]);
  expect(stored()).toEqual(legacy);

  f.post('C', epoch, 'Edited draft.', undefined, Date.now());
  await vi.advanceTimersByTimeAsync(63_000);
  expect(counts()).toEqual([1, 1, 1]);
  const accepted = stored();
  expect(accepted).toHaveLength(7);
  expect(new Set(accepted.map(({ fingerprint }) => fingerprint)).size).toBe(3);
  expect(accepted.every(({ fingerprint }) => fingerprint?.length === 64)).toBe(
    true,
  );

  f.db.transaction((tx) =>
    f.records.place(
      tx,
      {
        ...identity('C'),
        name: 'New name',
        type: 'channel',
        link: null,
        sourceVersion: snapshot(2),
      },
      Date.now(),
      f.who,
    ),
  );
  await vi.advanceTimersByTimeAsync(63_000);
  expect(counts()).toEqual([1, 1, 1]);
  expect(stored()).toEqual(accepted);
  expect(f.read(address)).toMatchObject({ outcomeStatus: set('unachieved') });
});

test('an accepted witness change does not by itself replace the selector that admitted the request', async () => {
  workClock();
  const script = ({ entries }: { entries: Input[] }): OutcomeEvidence => {
    const { kind, id } = entries.at(-1)!;
    return {
      verdict: 'unsettled',
      reason: 'Still open',
      witnesses: [{ kind, id }],
    };
  };
  const f = fixture({ script });
  f.place('C');
  const root = f.post('C', epoch, 'Original request');
  const address = f.address(root);
  await f.settle();
  const replies = Array.from({ length: 36 }, (_, i) =>
    f.post('C', epoch + (i + 1) * 1000, 'Reply ' + i, epoch),
  );
  await f.settle();
  expect(f.model).toHaveBeenCalledTimes(2);
  const latestRequest = f.model.mock.calls.at(-1)![0];
  expect(latestRequest.entries).toHaveLength(lifecycleDefaults.maxEntries);
  expect(latestRequest.entries[0]?.id).toBe(root);
  expect(f.read(address)).toMatchObject({
    outcomeStatus: {
      explanation: { witnesses: [{ id: replies.at(-1), kind: 'message' }] },
    },
  });

  f.db.transaction((tx) =>
    f.records.place(
      tx,
      {
        ...identity('C'),
        name: 'Renamed',
        type: 'channel',
        link: null,
        sourceVersion: snapshot(2),
      },
      Date.now(),
      f.who,
    ),
  );
  await f.settle();
  // Ranking only by the newly accepted witness would omit the original
  // request and yield a different fingerprint on this unrelated touch.
  expect(f.model).toHaveBeenCalledTimes(2);
  expect(f.read(address)).toMatchObject({ outcomeStatus: set('unachieved') });
});
