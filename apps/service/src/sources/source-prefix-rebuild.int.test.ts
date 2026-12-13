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
} from '@accomplice/store';
import { viewMembers, viewOwner, viewSettled } from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import type { z } from 'zod';
import type { RebuildTrace } from '../database-protocol.js';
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
  return { account, data, state, startState, trigger, start, service };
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

const probeRoutes = ['/v1/views', '/v1/views/local-catch-up/snapshot'] as const;
for (const trial of [1, 2, 3]) {
  test(`measures natural rebuild publication window ${trial}`, async ({
    onTestFailed,
  }) => {
    const f = await fixture();
    onTestFailed(async () => console.error(await f.service.diagnostics()));
    const settled = () =>
      f.service.trace.find((event) => event.kind === 'probe-view-settled');
    const readProbe = async (path: (typeof probeRoutes)[number]) => {
      const started = monotonicMs();
      const response = await f.service.request(
        path,
        'GET',
        undefined,
        undefined,
        AbortSignal.timeout(2000),
      );
      const ended = monotonicMs();
      const body = response.json();
      const all = (body.views ?? body.directory?.views)?.find(
        ({ key }: { key: string }) => key === 'all',
      )?.counts;
      return {
        path,
        started,
        ended,
        status: response.status,
        error: body.error?.code,
        all,
        count: body.count,
        refs: body.items?.map(({ itemRef }: { itemRef: unknown }) => itemRef),
        marker: body.marker,
      };
    };
    const before = await Promise.all(probeRoutes.map(readProbe));
    const polling = Promise.all(
      probeRoutes.map(async (path) => {
        const observations: Awaited<ReturnType<typeof readProbe>>[] = [];
        const deadline = monotonicMs() + 90_000;
        do {
          expect(
            monotonicMs(),
            'natural baseline polling deadline',
          ).toBeLessThan(deadline);
          observations.push(await readProbe(path));
          await new Promise<void>((resolve) => setTimeout(resolve, 2));
        } while (!settled());
        return observations;
      }),
    );
    const [, observations] = await Promise.all([f.trigger(), polling]);
    const terminal = final(f.service.trace);
    const reconcile = settled();
    expect(terminal?.tag.nextPhase).toBeNull();
    expect(reconcile).toBeDefined();
    expect(reconcile!.released).toBeGreaterThanOrEqual(terminal!.released);
    expect(f.state()).toMatchObject({ rows: 1501, work: null });
    const after = await Promise.all(probeRoutes.map(readProbe));
    expect(before.map(({ status }) => status)).toEqual([200, 200]);
    expect(after.map(({ status }) => status)).toEqual([200, 200]);
    const logs = (await readFile(join(f.data, 'service.log'), 'utf8'))
      .split('\n')
      .flatMap((line) => {
        try {
          const entry = JSON.parse(line);
          return typeof entry.code === 'string' &&
            /^(?:(?:snapshot|directory)_(?:unsafe_projection|work_budget_exceeded)|view_read_invalidated|publication_unavailable)$/.test(
              entry.code,
            )
            ? [{ code: entry.code, time: entry.time }]
            : [];
        } catch {
          return [];
        }
      });
    const samples = observations
      .flat()
      .filter(
        ({ started, ended, status }) =>
          status !== 200 ||
          (started <= reconcile!.released && ended >= terminal!.released),
      );
    console.info(
      'Publication baseline:',
      JSON.stringify({
        trial,
        os: process.platform,
        arch: process.arch,
        node: process.version,
        terminal,
        reconcile,
        gapMs: reconcile!.released - terminal!.released,
        terminalHoldMs: terminal!.released - terminal!.acquired,
        reconcileHoldMs: reconcile!.released - reconcile!.acquired,
        before,
        after,
        samples,
        logs,
      }),
    );
    f.service.child.kill('SIGTERM');
    await f.service.verifyExit();
  }, 200_000);
}
