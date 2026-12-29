import {
  componentOf,
  currentConversationPublication,
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import {
  routes,
  type StreamEvent,
  type ViewMarker,
  type ViewSnapshot,
} from '@accomplice/contract';
import { blocked, Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import { createClient } from '@accomplice/sdk';
import {
  CommonRecords,
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
  type messageInput,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
  openCommittedReader,
} from '@accomplice/store';
import {
  readViewHandoff,
  viewMembers,
  viewOwner,
  viewSettled,
} from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, expect, test } from 'vitest';
import type { z } from 'zod';
import type { RebuildTrace } from '../database-protocol.js';
import { decodeMarker } from '../live/marker.js';
import { acquireLocks, LockContended } from '../lock.js';
import { canonicalDirectory } from '../settings.js';
import { attachConversationViews } from '../view-writer.js';
import { waitFor } from '../wait-for.test-support.js';
import {
  cleanups,
  launchPrefixRebuild,
  settle,
} from './sources.test-support.js';

type Sample = Extract<RebuildTrace, { kind: 'hold' }>;
const sourceId = 'synthetic-rebuild';
const viewer = 'UFIXTURE';
const smallView = 'local-catch-up';
const monotonicMs = () => Number(process.hrtime.bigint()) / 1_000_000;
let templateDirectory: string | undefined;
let template: ReturnType<typeof seed> | undefined;

afterAll(async () => {
  if (templateDirectory)
    await rm(templateDirectory, { recursive: true, force: true });
});

async function seed() {
  templateDirectory = await mkdtemp(join(tmpdir(), 'rebuild-template-'));
  const filename = join(templateDirectory, 'accomplice.sqlite');
  const db = new ApplicationDatabase(filename);
  const jobs = new Jobs(db);
  const at = 1_765_000_000_000;
  const first: string[] = [];
  let witness: z.input<typeof messageInput> | undefined;
  let newest: string | undefined;
  try {
    db.migrate();
    registerSourceChanges(db);
    const properties = new Properties(db, jobs);
    properties.registerItemKind(
      'participant',
      ({ itemId }) => 'source-account:' + itemId,
    );
    const records = new CommonRecords(db, properties, jobs);
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'TFIXTURE',
          workspaceName: 'Fixture',
          workspaceDomain: 'fixture',
          slackUserId: viewer,
          slackUserDisplayName: null,
          appId: 'AFIXTURE',
          grantedScopes: [],
        },
        at,
        false,
      );
      // The settled fixture has no live credentials. Defer the ordinary
      // startup Slack check without changing the stored access decision.
      writeSourceHealth(
        tx,
        sourceId,
        {
          ...initialHealth(at),
          rateLimitDelay: {
            retryAt: 4_102_444_800_000,
            reason: 'Synthetic workspace is offline',
          },
        },
        at,
      );
      for (let channel = 0; channel <= 30; channel++) {
        const place = {
          sourceId,
          identifier: 'C' + String(channel).padStart(3, '0'),
        };
        const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
        records.access(tx, { place, viewer, sourceVersion, visible: true }, at);
        records.place(
          tx,
          {
            ...place,
            type: channel === 30 ? 'private-channel' : 'channel',
            link: null,
            name: 'Synthetic place ' + channel,
            sourceVersion,
          },
          at,
          viewer,
        );
        for (let unit = 0; unit < (channel === 30 ? 1 : 50); unit++) {
          for (let message = 0; message < 7; message++) {
            const last = channel === 29 && unit === 49;
            const sourceTime =
              at - (last ? 0 : (51 - unit) * 3_600_000) + message * 1000;
            const timestamp = (sourceTime / 1000).toFixed(6);
            const row: z.input<typeof messageInput> = {
              sourceId,
              place,
              identifier: place.identifier + '/' + timestamp,
              timestamp,
              sourceTime,
              link: null,
              sourceVersion: { kind: 'original', observation: 1 },
              markup: {
                text: 'Synthetic rebuild message',
                links: [],
                mentions: [],
                references: [],
              },
            };
            const { id } = records.message(tx, row, at, viewer);
            if (unit === 0 && message === 0) {
              first[channel] = id;
              if (channel === 30) witness = row;
            }
            if (last) newest = id;
          }
        }
      }
    });
    const registry = new NamespaceRegistry();
    registerConversationTuning(registry);
    const formation = new Conversations(
      db,
      jobs,
      records,
      properties,
      new ConfigurationStore(db, registry),
      () => undefined,
      Date.now,
      undefined,
      {
        priority: () => 0,
        modelConfigured: () => false,
        async generate() {
          return blocked('synthetic');
        },
      },
    );
    const views = attachConversationViews(db, jobs, formation, records);
    formation.initialize();
    properties.seal();
    jobs.start();
    const waitForRows = (count: number) =>
      waitFor(
        () =>
          db.read(
            (db) =>
              viewSettled(db, viewOwner) &&
              viewMembers(db, 'local-all').length === count,
          )
            ? true
            : undefined,
        settle('seeded Browse with ' + count + ' rows', 60_000),
      );
    await waitForRows(1501);
    const [a, b, proof] = [first[0]!, first[1]!, first[30]!] as const;
    const merge = db.transaction((tx) => {
      const left = componentOf(tx.db, a);
      const right = componentOf(tx.db, b);
      if (!left || !right) throw new Error('Fixture merge endpoints missing');
      return {
        left,
        right,
        bundles: [
          [properties.captureLastKnownMaterial(tx, 'source-message:' + proof)],
        ],
      };
    });
    formation.merge([merge.left, merge.right], [merge]);
    await waitForRows(1500);
    const smallAddress = formation.addressOf(newest!, viewer)!;
    db.transaction((tx) => {
      formation.materializeViewRules(tx, smallAddress);
      const filter = JSON.stringify({
        match: 'allOf',
        conditions: [
          { property: 'lastActivityAt', operator: 'after', operands: [at - 1] },
        ],
      });
      tx.db
        .run(sql`UPDATE views SET definition_json = json_set(definition_json, '$.filter', json(${filter}))
        WHERE id = ${smallView}`);
      expect(
        views.patch(tx, smallView, {
          rowProperties: ['title', 'lastActivityAt'],
        }).kind,
      ).toBe('saved');
    });
    await waitForRows(1500);
    expect(db.read((db) => viewMembers(db, smallView))).toHaveLength(1);
    return { filename, witness: witness!, a, b, smallRef: 'r-' + smallAddress };
  } finally {
    await jobs.stop();
    db.close();
  }
}

async function fixture() {
  const seeded = await (template ??= seed());
  const root = await mkdtemp(join(tmpdir(), 'rebuild-test-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const account = join(root, 'account');
  const data = join(root, 'data');
  await mkdir(account, { mode: 0o700 });
  await mkdir(data, { mode: 0o700 });
  const filename = join(data, 'accomplice.sqlite');
  await copyFile(seeded.filename, filename);
  const reader = openCommittedReader(filename);
  cleanups.push(async () => reader.close());
  const start = () => launchPrefixRebuild(account, data);
  const service = await start();
  const state = () =>
    reader.readCommitted((db) => ({
      ...db.get<{ position: number; work: string | null }>(
        sql`SELECT position, work_progress AS work FROM conversation_replay WHERE viewer = ${viewer}`,
      )!,
      published: db.get<{ n: number }>(sql`SELECT position AS n
      FROM conversation_projection_generation WHERE viewer = ${viewer}`)!.n,
      messages: db.get<{ n: number }>(
        sql`SELECT count(*) AS n FROM source_messages`,
      )!.n,
      rows: db.get<{ n: number }>(
        sql`SELECT count(*) AS n FROM conversation_projected_rows`,
      )!.n,
      owners: db
        .all<{ address: string }>(
          sql`SELECT address FROM conversation_projected_members
      WHERE viewer = ${viewer} AND message_id IN (${seeded.a}, ${seeded.b}) ORDER BY message_id`,
        )
        .map(({ address }) => address),
    }));
  await waitFor(
    () =>
      reader.readCommitted((db) => viewSettled(db, viewOwner))
        ? true
        : undefined,
    settle('unchanged Browse to settle after boot'),
  );
  const startState = state();
  expect(startState.messages).toBeGreaterThanOrEqual(10_000);
  expect(startState.messages).toBe(10_507);
  expect(startState.rows).toBe(1500);
  expect(new Set(startState.owners).size).toBe(1);
  expect(startState.work).toBeNull();
  const trigger = () =>
    service.command({
      kind: 'grouping-inputs',
      historyPage: true,
      messages: [
        {
          ...seeded.witness,
          // Retire the join witness without moving its own conversation
          // across the separate Catch up date filter.
          sourceVersion: {
            kind: 'edited',
            edited: ((seeded.witness.sourceTime + 7_000) / 1000).toFixed(6),
          },
          markup: { ...seeded.witness.markup!, text: 'Edited synthetic proof' },
        },
      ],
    });
  return {
    account,
    data,
    reader,
    state,
    startState,
    trigger,
    start,
    service,
    smallRef: seeded.smallRef,
  };
}

const samples = (trace: RebuildTrace[]) =>
  trace.filter((event): event is Sample => event.kind === 'hold');
const final = (trace: RebuildTrace[]) =>
  samples(trace).find(
    ({ tag }) => tag.phase === 'publish' && tag.nextPhase === null,
  );

function assertTrace(trace: RebuildTrace[], startsAt?: Sample['tag']) {
  const holds = samples(trace);
  expect(holds.map(({ tag }) => tag)).toEqual(
    trace.flatMap((event) => (event.kind === 'tag' ? [event.tag] : [])),
  );
  expect(holds[0]!.tag.phase).toBe(startsAt?.nextPhase ?? 'handoff');
  expect(
    holds.some(({ tag }) => tag.ordinal > 0 && tag.nextPhase !== null),
  ).toBe(true);
  expect(holds.at(-1)!.tag.phase).toBe('publish');
  expect(holds.every(({ acquired, released }) => released >= acquired)).toBe(
    true,
  );
  // Recorded, not asserted: the 250 ms writer target depends on the runner.
  return Math.max(
    ...holds.map(({ acquired, released }) => released - acquired),
  );
}

const paths = [
  '/v1/views',
  '/v1/settings',
  '/v1/views/' + smallView + '/snapshot',
] as const;

async function read(
  service: Awaited<ReturnType<typeof launchPrefixRebuild>>,
  path: (typeof paths)[number],
  retry: number | false = 0,
): Promise<{
  path: (typeof paths)[number];
  started: number;
  ended: number;
  head: number;
  firstHead: number;
  body: unknown;
}> {
  const logged = retry === false ? 0 : service.log().length;
  const started = monotonicMs();
  const response = await service.request(
    path,
    'GET',
    undefined,
    undefined,
    AbortSignal.timeout(5000),
  );
  const ended = monotonicMs();
  if (response.status === 503 && retry !== false && retry < 4) {
    // Do what the app does when one reader turn passes the CPU limit. Any
    // other refusal, including a handoff timeout, still fails.
    const name = path === browse[1] ? 'snapshot' : 'directory';
    const refusal = service
      .log()
      .slice(logged)
      .match(new RegExp(name + '_work_budget_exceeded|view_request_timeout'));
    if (refusal) {
      console.info(
        'Browse read retried:',
        JSON.stringify({ path, retry, code: refusal[0] }),
      );
      await sleep(100 * 2 ** retry);
      return read(service, path, retry + 1);
    }
  }
  const diagnostics =
    response.status === 200
      ? ''
      : '\n' +
        JSON.stringify(samples(service.trace).at(-1)?.tag) +
        '\n' +
        (await service.diagnostics());
  expect(
    response.status,
    path + ': ' + response.body.slice(0, 250) + diagnostics,
  ).toBe(200);
  if (path === '/v1/settings') {
    routes.getSettings.responses[200].schema.parse(response.json());
    return { path, started, ended, head: 0, firstHead: 0, body: undefined };
  }
  const admittedAt = response.headers.get('x-fixture-view-head');
  const firstHead = response.headers.get('x-fixture-first-head');
  expect(admittedAt).toMatch(/^\d+$/);
  expect(firstHead).toMatch(/^\d+$/);
  return {
    path,
    started,
    ended,
    head: Number(admittedAt),
    firstHead: Number(firstHead),
    body: response.json(),
  };
}

const browse = [paths[0], paths[2]] as const;
const settled = (trace: RebuildTrace[]) =>
  trace.find((event) => event.kind === 'settled');
type Fixture = Awaited<ReturnType<typeof fixture>>;
type Observation = Awaited<ReturnType<typeof read>>;

function assertBrowse(
  sample: Observation,
  all: number,
  expectedRefs: string[],
  grouped = false,
) {
  const snapshot =
    sample.path === browse[1]
      ? routes.getViewSnapshot.responses[200].schema.parse(sample.body)
      : undefined;
  const directory = routes.listViews.responses[200].schema.parse(
    snapshot ? snapshot.directory : sample.body,
  );
  const allCounts = directory.views.find(({ key }) => key === 'all')?.counts;
  expect(allCounts?.total).toBe(all);
  if (all === 1500 || all === 1501)
    expect(allCounts?.unread).toBe(all === 1500 ? 0 : 2);
  const count = directory.views.find(({ key }) => key === 'catch-up')?.counts;
  expect(count?.total).toBe(expectedRefs.length);
  if (!snapshot) return;
  expect(decodeMarker(snapshot.marker)?.position).toBe(sample.head);
  expect(snapshot.viewId).toBe(smallView);
  expect(snapshot.count).toBe(expectedRefs.length);
  expect(snapshot.items.map(({ itemRef }) => itemRef)).toEqual(
    expectedRefs.map((id) => ({ kind: 'conversation', id })),
  );
  expect(count?.unread).toBe(
    snapshot.items.filter(({ unread }) => unread).length,
  );
  if (grouped) {
    expect(snapshot.groups).toBeDefined();
    expect(
      snapshot.groups!.flatMap(({ items }) => items.map(({ id }) => id)),
    ).toEqual(expectedRefs);
  }
}

async function holdReconcile(f: Fixture) {
  await f.service.command({ kind: 'rebuild-reconcile', held: true });
  await f.trigger();
  const terminal = await waitFor(
    () => final(f.service.trace),
    settle('terminal publication with deferred reconcile held', 90_000),
  );
  expect(terminal.head).toBeDefined();
  expect(f.state()).toMatchObject({
    rows: 1501,
    work: null,
    published: terminal.tag.target,
  });
  expect(new Set(f.state().owners).size).toBe(2);
  expect(
    f.reader.readCommitted((db) =>
      readViewHandoff(db, currentConversationPublication),
    )?.state,
  ).toBe('pending');
  expect(settled(f.service.trace)).toBeUndefined();
  return terminal;
}

async function waitForBrowseWaiters(f: Fixture) {
  await waitFor(
    () =>
      browse.every((path) =>
        f.service.reads.some(
          (event) => event.kind === 'waiting' && event.path === path,
        ),
      ) || undefined,
    settle('both Browse reads waiting outside the permit'),
  );
}

function clientFor(service: Fixture['service']) {
  return createClient({ baseUrl: service.baseUrl, secret: service.bearer });
}

function follow(service: Fixture['service'], marker: ViewMarker) {
  const client = clientFor(service);
  const frames: StreamEvent[] = [];
  let replacement: ViewSnapshot | undefined;
  let failed: unknown;
  let live = false;
  const stream = client.openViewStream({
    views: [smallView],
    marker,
    onEvent: (event) => {
      frames.push(event);
    },
    onState(state) {
      live = !state.heldBack;
      if ('replacementSnapshot' in state)
        replacement = state.replacementSnapshot;
    },
  });
  const completion = stream.completion.catch((error: unknown) => {
    failed = error;
  });
  return {
    frames,
    get replacement() {
      return replacement;
    },
    async caughtUp() {
      return waitFor(() => {
        if (failed) throw failed;
        return live ? stream.marker : undefined;
      }, settle('acknowledged live checkpoint'));
    },
    async close() {
      stream.close();
      await completion;
      if (failed) throw failed;
    },
  };
}

async function revokeCatchUp(f: Fixture) {
  await f.service.command({
    kind: 'grouping-inputs',
    access: [
      {
        place: { sourceId, identifier: 'C029' },
        viewer,
        sourceVersion: { kind: 'snapshot', sequence: 2 },
        visible: false,
      },
    ],
  });
}

async function measureUngatedRebuild(f: Fixture) {
  const readOnce = (path: (typeof paths)[number]) =>
    read(f.service, path, false);
  const initial = await Promise.all(paths.map(readOnce));
  await f.trigger();
  // The edit dirties the existing row's proof before the prefix rebuild
  // publishes. Sample the rebuild's handoff, not that independent edit.
  await waitFor(
    () =>
      f.reader.readCommitted(
        (db) =>
          viewSettled(db, viewOwner) &&
          currentConversationPublication(db) === f.startState.published,
      ) || undefined,
    settle('witness edit reconciled before terminal prefix publication'),
  );
  // Poll independently, giving the snapshot the first slot.
  // Keep sampling through terminal publication and ordinary settlement.
  const windows = (
    await Promise.all(
      [paths[2], paths[1], paths[0]].map(async (path) => {
        const requests: Observation[] = [];
        await waitFor(
          async () => {
            requests.push(await readOnce(path));
            return settled(f.service.trace) ? true : undefined;
          },
          {
            ...settle('rebuild through settlement ' + path, 90_000),
            intervalMs: 10,
          },
        );
        requests.push(await readOnce(path));
        return requests;
      }),
    )
  ).flat();
  const turns = samples(f.service.trace);
  const terminal = final(f.service.trace)!;
  const reconciled = settled(f.service.trace)!;
  expect(terminal.head).toBeDefined();
  expect(reconciled.head).toBeGreaterThan(terminal.head!);
  for (const sample of [...initial, ...windows]) {
    if (sample.path === '/v1/settings') continue;
    const before = sample.head < terminal.head!;
    if (!before) expect(sample.head).toBeGreaterThanOrEqual(reconciled.head);
    assertBrowse(sample, before ? 1500 : 1501, [f.smallRef]);
  }
  const reads = paths.map((path) => {
    const requests = windows.filter((sample) => sample.path === path);
    const overlap = requests.filter(({ started, ended }) =>
      turns.some(
        ({ tag, acquired, released }) =>
          tag.nextPhase !== null && acquired < ended && released > started,
      ),
    );
    expect(
      overlap.length,
      path + ' overlaps a nonterminal writer reservation',
    ).toBeGreaterThan(0);
    expect(requests.length).toBeGreaterThan(1);
    const crossingReads = requests.filter(
      (sample) =>
        path !== '/v1/settings' &&
        sample.firstHead < terminal.head! &&
        sample.head >= reconciled.head,
    ).length;
    if (path !== '/v1/settings') {
      expect(requests.at(-1)!.head).toBeGreaterThanOrEqual(reconciled.head);
    }
    return {
      path,
      successfulReads: requests.length,
      overlappingReads: overlap.length,
      crossingReads,
      maxReadMs: Math.max(
        ...requests.map(({ started, ended }) => ended - started),
      ),
    };
  });
  const maxWriterHoldMs = assertTrace(f.service.trace);
  expect(f.state()).toMatchObject({
    work: null,
    rows: 1501,
    published: terminal.tag.target,
  });
  expect(new Set(f.state().owners).size).toBe(2);
  f.service.child.kill('SIGTERM');
  await f.service.verifyExit();
  console.info(
    'Prefix rebuild timing:',
    JSON.stringify({
      maxWriterHoldMs,
      reads,
      terminal,
      reconciled,
      handoffReads: f.service.reads.filter(
        (entry) => entry.kind === 'admitted' && entry.waitedMs !== undefined,
      ),
    }),
  );
  return reads;
}

test('bounds every prefix rebuild turn while Browse and Settings respond', async ({
  onTestFailed,
}) => {
  let snapshotCrossed = false;
  // The fixture's tag precedes acquisition and its hold trace arrives after
  // release, so neither can guarantee an old-head directory read without
  // gating a writer. live/transport.test.ts parks only the prepared read and
  // deterministically verifies it crosses publication and admits the new head.
  // In this ungated run, require a real snapshot crossing, with no HTTP retries.
  for (let i = 0; i < 3 && !snapshotCrossed; i++) {
    const f = await fixture();
    onTestFailed(async () => console.error(await f.service.diagnostics()));
    const reads = await measureUngatedRebuild(f);
    snapshotCrossed = reads.some(
      ({ path, crossingReads }) => path === browse[1] && crossingReads > 0,
    );
  }
  expect(snapshotCrossed, 'snapshot crosses terminal publication').toBe(true);
}, 200_000);

test('Browse waits for deferred reconciliation and returns only a fresh grouped result', async ({
  onTestFailed,
}) => {
  const f = await fixture();
  onTestFailed(async () => console.error(await f.service.diagnostics()));
  await clientFor(f.service).patchView({
    params: { viewId: smallView },
    body: { group: 'lastActivityAt' },
  });
  await waitFor(
    () =>
      f.reader.readCommitted((db) => viewSettled(db, viewOwner)) || undefined,
    settle('grouped Catch up before rebuilding'),
  );
  const old = await read(f.service, browse[1]);
  assertBrowse(old, 1500, [f.smallRef], true);
  const terminal = await holdReconcile(f);
  const reads = Promise.all(browse.map((path) => read(f.service, path)));
  let completed = false;
  void reads.then(
    () => {
      completed = true;
    },
    () => {
      completed = true;
    },
  );
  await waitForBrowseWaiters(f);
  expect(completed).toBe(false);
  await f.service.command({ kind: 'rebuild-reconcile', held: false });
  const responses = await reads;
  const reconciled = await waitFor(
    () => settled(f.service.trace),
    settle('reconcile job commit'),
  );
  for (const sample of responses) {
    expect(sample.head).toBeGreaterThan(terminal.head!);
    expect(sample.head).toBeGreaterThanOrEqual(reconciled.head);
    assertBrowse(sample, 1501, [f.smallRef], true);
  }
  const fresh = routes.getViewSnapshot.responses[200].schema.parse(
    responses[1]!.body,
  );
  const previous = routes.getViewSnapshot.responses[200].schema.parse(old.body);
  const resumed = follow(f.service, previous.marker);
  try {
    expect(
      decodeMarker(await resumed.caughtUp())?.position,
    ).toBeGreaterThanOrEqual(responses[1]!.head);
    if (resumed.replacement)
      expect(resumed.replacement.items).toEqual(fresh.items);
    else
      for (const event of resumed.frames)
        if (event.type === 'view-row' || event.type === 'view-entered')
          expect(event.row).toEqual(fresh.items[0]);
  } finally {
    await resumed.close();
  }
  const current = follow(f.service, fresh.marker);
  // A directory change reaches a live reader either as a view-directory
  // frame or, when that batch cannot be admitted within its work budget, as
  // the SDK's replacement snapshot. Both are the authorized update.
  const delivered = (pinned: boolean, from: number, replaced?: ViewSnapshot) =>
    current.frames
      .slice(from)
      .some(
        (event) =>
          event.type === 'view-directory' &&
          event.directory.views.some(
            ({ definition }) =>
              definition.id === smallView && !!definition.pinned === pinned,
          ),
      ) ||
    (current.replacement !== replaced &&
      !!current.replacement?.directory?.views.some(
        ({ definition }) =>
          definition.id === smallView && !!definition.pinned === pinned,
      ));
  try {
    await current.caughtUp();
    expect(current.frames.map(({ type }) => type)).toEqual(['caught-up']);
    await clientFor(f.service).patchView({
      params: { viewId: smallView },
      body: { pinned: true },
    });
    await waitFor(
      () => delivered(true, 0) || undefined,
      settle('authorized update after the fresh marker'),
    );
    // Force the slow-runner schedule: the next stream batch overruns its
    // budget. The reader must still receive the change, by resnapshot.
    const from = current.frames.length;
    const replaced = current.replacement;
    await f.service.command({ kind: 'overrun-next-stream' });
    await clientFor(f.service).patchView({
      params: { viewId: smallView },
      body: { pinned: false },
    });
    await waitFor(
      () => delivered(false, from, replaced) || undefined,
      settle('authorized update after a budget overrun'),
    );
    expect(current.frames.slice(from)).toContainEqual(
      expect.objectContaining({
        type: 'snapshot-required',
        reason: 'not-replayable',
      }),
    );
  } finally {
    await current.close();
  }
  assertTrace(f.service.trace);
  f.service.child.kill('SIGTERM');
  await f.service.verifyExit();
}, 200_000);

for (const when of ['before publication', 'while waiting'] as const) {
  test(`revocation ${when} never serves denied rows or their grouped metadata`, async ({
    onTestFailed,
  }) => {
    const f = await fixture();
    onTestFailed(async () => console.error(await f.service.diagnostics()));
    await clientFor(f.service).patchView({
      params: { viewId: smallView },
      body: { group: 'places' },
    });
    await waitFor(
      () =>
        f.reader.readCommitted((db) => viewSettled(db, viewOwner)) || undefined,
      settle('Catch up grouped by place'),
    );
    const old = await read(f.service, browse[1]);
    assertBrowse(old, 1500, [f.smallRef], true);
    const previous = routes.getViewSnapshot.responses[200].schema.parse(
      old.body,
    );
    expect(previous.groups?.map(({ label }) => label)).toContain(
      '#Synthetic place 29',
    );
    if (when === 'before publication') {
      await revokeCatchUp(f);
      await f.trigger();
      await waitFor(
        () => final(f.service.trace),
        settle('publication after revocation', 90_000),
      );
    } else {
      await holdReconcile(f);
      const requests = Promise.all(
        browse.map((path) =>
          f.service.request(
            path,
            'GET',
            undefined,
            undefined,
            AbortSignal.timeout(2000),
          ),
        ),
      );
      void requests.catch(() => undefined);
      await waitForBrowseWaiters(f);
      await revokeCatchUp(f);
      expect(
        f.reader.readCommitted((db) =>
          readViewHandoff(db, currentConversationPublication),
        ),
      ).toBeUndefined();
      for (const response of await requests) {
        expect(response.status).toBe(503);
        expect(response.body).not.toContain(f.smallRef);
        expect(response.headers.get('x-fixture-view-head')).toBeNull();
      }
      await f.service.command({ kind: 'rebuild-reconcile', held: false });
    }
    await waitFor(
      () =>
        f.reader.readCommitted(
          (db) =>
            viewSettled(db, viewOwner) &&
            viewMembers(db, 'local-all').length === 1451,
        ) || undefined,
      settle('remaining permitted views'),
    );
    for (const path of browse) {
      const sample = await read(f.service, path);
      assertBrowse(sample, 1451, [], true);
      expect(JSON.stringify(sample.body)).not.toContain('Synthetic place 29');
      expect(JSON.stringify(sample.body)).not.toContain(f.smallRef);
    }
    const resumed = follow(f.service, previous.marker);
    try {
      await resumed.caughtUp();
      // The old subscription crosses a real permission invalidation, not an
      // ordinary move. Replacement needs no old process or cache.
      expect(resumed.replacement?.items).toEqual([]);
      expect(resumed.replacement?.count).toBe(0);
      expect(JSON.stringify(resumed.replacement)).not.toContain(
        'Synthetic place 29',
      );
      const ordinary = resumed.frames.filter(
        ({ type }) => type !== 'withdrawn',
      );
      expect(JSON.stringify(ordinary)).not.toContain(f.smallRef);
    } finally {
      await resumed.close();
    }
    f.service.child.kill('SIGTERM');
    await f.service.verifyExit();
  }, 200_000);
}

test('a waiting request cannot survive shutdown after publication; restart settles the durable split', async ({
  onTestFailed,
}) => {
  const f = await fixture();
  onTestFailed(async () => console.error(await f.service.diagnostics()));
  const previous = routes.getViewSnapshot.responses[200].schema.parse(
    (await read(f.service, browse[1])).body,
  );
  const terminal = await holdReconcile(f);
  const responses = Promise.all(
    browse.map(async (path) => {
      const reply = await f.service
        .request(path, 'GET', undefined, undefined, AbortSignal.timeout(2000))
        .catch((error: unknown) => {
          if (!(error instanceof TypeError)) throw error;
          return undefined; // Service may close the socket instead of replying.
        });
      if (reply) {
        expect(reply.status).toBe(503);
        expect(reply.headers.get('x-fixture-view-head')).toBeNull();
      }
    }),
  );
  void responses.catch(() => undefined);
  await waitForBrowseWaiters(f);
  const started = monotonicMs();
  expect(f.service.child.kill('SIGTERM')).toBe(true);
  await f.service.verifyExit();
  await responses;
  expect(f.state()).toMatchObject({
    rows: 1501,
    work: null,
    published: terminal.tag.target,
  });
  const unlock = acquireLocks(canonicalDirectory(f.account), f.data);
  unlock();
  const lockReleaseMs = monotonicMs() - started;
  const restarted = await f.start();
  onTestFailed(async () => console.error(await restarted.diagnostics()));
  await waitFor(
    () =>
      f.reader.readCommitted((db) => viewSettled(db, viewOwner)) || undefined,
    settle('restart settles the durable views'),
  );
  for (const path of browse)
    assertBrowse(await read(restarted, path), 1501, [f.smallRef]);
  expect(final(restarted.trace)).toBeUndefined();
  const resumed = follow(restarted, previous.marker);
  try {
    const old = decodeMarker(previous.marker)!;
    expect(decodeMarker(await resumed.caughtUp())).toMatchObject({
      databaseId: old.databaseId,
    });
    if (resumed.replacement)
      expect(
        resumed.replacement.items.map(({ itemRef }) => itemRef.id),
      ).toEqual([f.smallRef]);
  } finally {
    await resumed.close();
  }
  restarted.child.kill('SIGTERM');
  await restarted.verifyExit();
  console.info(
    'Prefix rebuild waiting shutdown:',
    JSON.stringify({ lockReleaseMs }),
  );
}, 200_000);

test('a held handoff times out without serving stale content', async ({
  onTestFailed,
}) => {
  const f = await fixture();
  onTestFailed(async () => console.error(await f.service.diagnostics()));
  await holdReconcile(f);
  const failed = await Promise.all(
    browse.map((path) =>
      f.service.request(
        path,
        'GET',
        undefined,
        undefined,
        AbortSignal.timeout(2000),
      ),
    ),
  );
  for (const reply of failed) {
    expect(reply.status).toBe(503);
    expect(reply.json()).toEqual({
      error: { code: 'storage_unavailable', message: 'Storage unavailable' },
    });
    expect(reply.headers.get('x-fixture-view-head')).toBeNull();
  }
  expect(await f.service.diagnostics()).toContain('view_handoff_timeout');
  await f.service.command({ kind: 'rebuild-reconcile', held: false });
  await waitFor(
    () => settled(f.service.trace),
    settle('settlement after timeout'),
  );
  for (const path of browse)
    assertBrowse(await read(f.service, path), 1501, [f.smallRef]);
  f.service.child.kill('SIGTERM');
  await f.service.verifyExit();
}, 200_000);

test('stops on SIGTERM and resumes the committed rebuild step', async ({
  onTestFailed,
}) => {
  const f = await fixture();
  onTestFailed(async () => console.error(await f.service.diagnostics()));
  await f.trigger();
  const saved = await waitFor(
    () =>
      samples(f.service.trace).find(
        ({ tag }) =>
          tag.phase === 'transition' &&
          tag.nextPhase === 'transition' &&
          (tag.nextCursor ?? 0) > 0,
      ),
    settle('nonterminal historical replay checkpoint'),
  );
  const started = monotonicMs();
  expect(f.service.child.kill('SIGTERM')).toBe(true);
  await waitFor(
    () => {
      try {
        const unlock = acquireLocks(canonicalDirectory(f.account), f.data);
        unlock();
        return true;
      } catch (error) {
        if (!(error instanceof LockContended)) throw error;
      }
    },
    {
      deadlineMs: 30_000,
      intervalMs: 15,
      description: 'release of service locks after SIGTERM',
    },
  );
  const lockReleaseMs = monotonicMs() - started;
  await f.service.verifyExit();
  const stopped = f.state();
  expect(stopped).toMatchObject({
    published: f.startState.published,
    owners: f.startState.owners,
  });
  const checkpoint = JSON.parse(stopped.work!) as {
    phase: string;
    ordinal: number;
    cursor: number;
    scan?: { cursor: number };
  };
  const cursor = checkpoint.scan?.cursor ?? checkpoint.cursor;
  expect(checkpoint.ordinal).toBeGreaterThan(saved.tag.ordinal);
  const persisted = samples(f.service.trace).find(
    ({ tag }) =>
      tag.ordinal === checkpoint.ordinal - 1 &&
      tag.nextPhase === checkpoint.phase &&
      tag.nextCursor === cursor,
  );
  expect(persisted).toBeDefined();
  const replacement = await f.start();
  onTestFailed(async () => console.error(await replacement.diagnostics()));
  const first = await waitFor(
    () => samples(replacement.trace)[0],
    settle('first resumed step'),
  );
  expect(first.tag).toMatchObject({
    phase: checkpoint.phase,
    ordinal: checkpoint.ordinal,
    cursor,
    target: saved.tag.target,
  });
  await waitFor(
    () => final(replacement.trace),
    settle('resumed publication', 90_000),
  );
  const maxWriterHoldMs = assertTrace(replacement.trace, persisted!.tag);
  expect(f.state()).toMatchObject({
    work: null,
    rows: 1501,
    published: saved.tag.target,
  });
  expect(new Set(f.state().owners).size).toBe(2);
  replacement.child.kill('SIGTERM');
  await replacement.verifyExit();
  console.info(
    'Prefix rebuild restart:',
    JSON.stringify({
      lockReleaseMs,
      maxWriterHoldMs,
      resumedPhase: first.tag.phase,
      resumedOrdinal: first.tag.ordinal,
      resumedCursor: first.tag.cursor,
    }),
  );
}, 200_000);
