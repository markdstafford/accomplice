import {
  componentOf,
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import { routes } from '@accomplice/contract';
import { blocked, Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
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
  readViewReadFence,
} from '@accomplice/store';
import { viewMembers, viewOwner, viewSettled } from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    return { filename, witness: witness!, a, b };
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
          sourceVersion: { kind: 'edited', edited: '1765000000.000001' },
          markup: { ...seeded.witness.markup!, text: 'Edited synthetic proof' },
        },
      ],
    });
  return { account, data, reader, state, startState, trigger, start, service };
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
  const maximum = Math.max(
    ...holds.map(({ acquired, released }) => released - acquired),
  );
  expect(
    maximum,
    JSON.stringify(
      holds.filter(({ acquired, released }) => released - acquired > 250),
    ),
  ).toBeLessThanOrEqual(250);
  return maximum;
}

const paths = [
  '/v1/views',
  '/v1/settings',
  '/v1/views/' + smallView + '/snapshot',
] as const;

// Capture settled membership on the unchanged writer. This is not the
// through-publication test: neither read is meant to cross a commit.
async function captureSettled(
  f: Awaited<ReturnType<typeof fixture>>,
  all: number,
) {
  const basis = () =>
    f.reader.readCommitted((db) => {
      expect(viewSettled(db, viewOwner)).toBe(true);
      return readViewReadFence(db);
    });
  const before = basis();
  const read = (path: string) =>
    f.service.request(
      path,
      'GET',
      undefined,
      undefined,
      AbortSignal.timeout(2000),
    );
  const [directoryReply, snapshotReply] = await Promise.all([
    read(paths[0]),
    read(paths[2]),
  ]);
  for (const reply of [directoryReply, snapshotReply])
    expect(reply.status, reply.status === 200 ? '' : reply.body).toBe(200);
  const directory = routes.listViews.responses[200].schema.parse(
    directoryReply.json(),
  );
  const snapshot = routes.getViewSnapshot.responses[200].schema.parse(
    snapshotReply.json(),
  );
  expect(snapshot.viewId).toBe(smallView);
  expect(decodeMarker(snapshot.marker)).toEqual({
    databaseId: before.databaseId,
    position: before.head,
  });
  expect(basis()).toEqual(before);
  expect(snapshot.directory).toEqual(directory);
  expect(directory.views.find(({ key }) => key === 'all')?.counts.total).toBe(
    all,
  );
  expect(
    directory.views.find(({ definition }) => definition.id === smallView)
      ?.counts,
  ).toEqual({
    total: snapshot.items.length,
    unread: snapshot.items.filter(({ unread }) => unread).length,
  });
  const refs = snapshot.items.map(({ itemRef }) => itemRef);
  expect(snapshot.count).toBe(refs.length);
  expect(new Set(refs.map(({ id }) => id)).size).toBe(refs.length);
  const seedKeys = f.reader.readCommitted((db) => {
    expect(readViewReadFence(db)).toEqual(before);
    // Pick a stable message key from the conversation projection, not from
    // saved view placement. Later runs can resolve it back to a current ref.
    return refs.map(({ kind, id }) => {
      expect(kind).toBe('conversation');
      expect(id.startsWith('r-')).toBe(true);
      const row = db.get<{ identifier: string }>(
        sql`SELECT m.identifier
        FROM conversation_projected_members AS p
        JOIN source_messages AS m ON m.id = p.message_id
        WHERE p.viewer = ${viewer} AND p.address = ${id.slice(2)}
          AND m.source_id = ${sourceId}
        ORDER BY p.ordinal, m.identifier LIMIT 1`,
      );
      if (!row) throw new Error('Missing synthetic conversation for ' + id);
      return row.identifier;
    });
  });
  return {
    marker: snapshot.marker,
    head: before.head,
    directory: directory.views.map(({ key, counts }) => ({ key, counts })),
    count: snapshot.count,
    refs,
    seedKeys,
  };
}

test.runIf(process.env.ACCOMPLICE_PROBE_PREFIX_BASELINE === '1')(
  'captures the unchanged prefix rebuild Catch up baseline',
  async ({ onTestFailed }) => {
    const f = await fixture();
    onTestFailed(async () => console.error(await f.service.diagnostics()));
    expect(f.startState.messages).toBe(10_507);
    const before = await captureSettled(f, 1500);
    expect(before.count).toBe(1);

    await f.trigger();
    const terminal = await waitFor(
      () => final(f.service.trace),
      settle('baseline terminal publication', 90_000),
    );
    await waitFor(
      () =>
        f.reader.readCommitted((db) => viewSettled(db, viewOwner)) || undefined,
      settle('baseline ordinary reconciliation'),
    );
    const state = f.state();
    expect(state).toMatchObject({
      messages: 10_507,
      work: null,
      rows: 1501,
      position: terminal.tag.target,
      published: terminal.tag.target,
    });
    expect(new Set(state.owners).size).toBe(2);
    const after = await captureSettled(f, 1501);
    expect(after.head).toBeGreaterThan(before.head);
    assertTrace(f.service.trace);
    const terminalHoldMs = terminal.released - terminal.acquired;
    f.service.child.kill('SIGTERM');
    await f.service.verifyExit();
    console.info(
      'Unchanged prefix rebuild settled baseline:',
      JSON.stringify({
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        terminal,
        terminalHoldMs,
        terminalHeadroomMs: 250 - terminalHoldMs,
        before,
        after,
      }),
    );
  },
  200_000,
);

async function read(
  service: Awaited<ReturnType<typeof launchPrefixRebuild>>,
  path: (typeof paths)[number],
) {
  const started = monotonicMs();
  const response = await service.request(
    path,
    'GET',
    undefined,
    undefined,
    AbortSignal.timeout(2000),
  );
  const ended = monotonicMs();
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
  expect(ended - started, path).toBeLessThanOrEqual(2000);
  if (path === '/v1/views')
    expect(
      routes.listViews.responses[200].schema
        .parse(response.json())
        .views.find(({ key }) => key === 'all')?.counts.total,
    ).toBe(1500);
  else if (path === '/v1/settings')
    routes.getSettings.responses[200].schema.parse(response.json());
  else
    expect(
      routes.getViewSnapshot.responses[200].schema.parse(response.json()).count,
    ).toBe(1);
  return { path, started, ended };
}

test('bounds every prefix rebuild turn while Browse and Settings respond', async ({
  onTestFailed,
}) => {
  const f = await fixture();
  onTestFailed(async () => console.error(await f.service.diagnostics()));
  for (const path of paths) await read(f.service, path);
  // A trace arrives after commit and cannot fence reads already in flight.
  // Park only final publication until every prepublication request drains.
  await f.service.command({ kind: 'rebuild-publication', held: true });
  await f.trigger();
  await waitFor(() => samples(f.service.trace)[0], settle('rebuild handoff'));
  // Poll each route independently so a slower Browse response cannot space
  // out the fast Settings requests enough to miss every writer reservation.
  const windows = (
    await Promise.all(
      paths.map(async (path) => {
        const requests: Awaited<ReturnType<typeof read>>[] = [];
        await waitFor(
          async () => {
            if (samples(f.service.trace).at(-1)?.tag.nextPhase === 'publish')
              return true;
            requests.push(await read(f.service, path));
            return undefined;
          },
          { ...settle('rebuild serving scan ' + path, 90_000), intervalMs: 10 },
        );
        return requests;
      }),
    )
  ).flat();
  const pending = f.state();
  expect(pending).toMatchObject({
    published: f.startState.published,
    owners: f.startState.owners,
  });
  expect(JSON.parse(pending.work!)).toMatchObject({ phase: 'publish' });
  await f.service.command({ kind: 'rebuild-publication', held: false });
  await waitFor(() => final(f.service.trace), settle('rebuild publication'));
  const turns = samples(f.service.trace);
  const reads = paths.map((path) => {
    const overlap = windows.filter(
      (window) =>
        window.path === path &&
        turns.some(
          ({ acquired, released }) =>
            acquired < window.ended && released > window.started,
        ),
    );
    expect(
      overlap.length,
      path + ' overlaps a writer reservation',
    ).toBeGreaterThan(0);
    const requests = windows.filter((window) => window.path === path);
    expect(requests.length).toBeGreaterThan(1);
    return {
      path,
      successfulReads: requests.length,
      overlappingReads: overlap.length,
      maxReadMs: Math.max(
        ...requests.map(({ started, ended }) => ended - started),
      ),
    };
  });
  const maxWriterHoldMs = assertTrace(f.service.trace);
  expect(f.state()).toMatchObject({
    work: null,
    rows: 1501,
    published: turns.at(-1)!.tag.target,
  });
  expect(new Set(f.state().owners).size).toBe(2);
  f.service.child.kill('SIGTERM');
  await f.service.verifyExit();
  console.info(
    'Prefix rebuild timing:',
    JSON.stringify({ maxWriterHoldMs, reads }),
  );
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
      deadlineMs: 5000,
      intervalMs: 15,
      description: 'release of service locks after SIGTERM',
    },
  );
  const lockReleaseMs = monotonicMs() - started;
  expect(lockReleaseMs).toBeLessThanOrEqual(5000);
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
