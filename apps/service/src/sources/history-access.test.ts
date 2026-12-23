import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, expect, test, vi } from 'vitest';
import { ApplicationDatabase } from '@accomplice/store';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  readSlackSource,
  registerSourceChanges,
  slackAccessOpen,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  SlackBackfill,
  SlackIntake,
  SlackSession,
  type SlackReadRequest,
} from '@accomplice/source-slack';

const lapse = 20_001;
const binding = 'fixture-pair';
const places = ['CONE', 'CTWO'];
const identity = {
  appId: 'APP',
  workspaceId: 'TTEAM',
  workspaceName: 'Fixture',
  workspaceDomain: 'fixture',
  slackUserId: 'UUSER',
  slackUserDisplayName: null,
  grantedScopes: [],
};
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});

/** One import through the real intake, session, page jobs and records. */
function fixture() {
  const folder = mkdtempSync(join(tmpdir(), 'accomplice-history-access-'));
  cleanups.push(() => rmSync(folder, { recursive: true }));
  const sourceId = randomUUID();
  const started = Date.now();
  // Move the wall and monotonic clocks together, as a slow save would.
  let skipped = 0;
  const hrtime = process.hrtime.bigint.bind(process.hrtime);
  vi.spyOn(process.hrtime, 'bigint').mockImplementation(
    () => hrtime() + BigInt(skipped) * 1_000_000n,
  );
  const date = Date.now.bind(Date);
  vi.spyOn(Date, 'now').mockImplementation(() => date() + skipped);
  const wall = () => Date.now();
  const mono = () => Number(process.hrtime.bigint() / 1_000_000n);
  const messages = places.flatMap((place) =>
    [1, 2, 3, 40, 41, 300, 600].map((hours) => ({
      place,
      ts: `${Math.floor((started - hours * 3_600_000) / 1000)}.000100`,
    })),
  );
  const rows = (
    request: Extract<SlackReadRequest, { method: 'conversations.history' }>,
  ) =>
    messages.filter(
      ({ place, ts }) =>
        place === request.channel &&
        Number(ts) >= Number(request.oldest) &&
        Number(ts) < Number(request.latest),
    );
  const requests: SlackReadRequest[] = [];
  let intercept: ((request: SlackReadRequest) => Promise<void>) | undefined;

  function service() {
    const db = new ApplicationDatabase(join(folder, 'fixture.sqlite'));
    db.migrate();
    registerSourceChanges(db);
    const jobs = new Jobs(db);
    const properties = new Properties(db, jobs);
    const records = new CommonRecords(db, properties, jobs);
    const session = new SlackSession(
      db,
      () => 'fixture-slot',
      async (request) => {
        requests.push(request);
        await intercept?.(request);
        const { method } = request;
        const page = { cursor: '', limited: false };
        if (method === 'users.conversations')
          return {
            kind: 'page',
            page: {
              ...page,
              method,
              rows: places.map((id) => ({
                id,
                name: id.toLowerCase(),
                is_channel: true,
                is_member: true,
              })),
            },
          };
        if (method === 'users.list')
          return { kind: 'page', page: { ...page, method, rows: [] } };
        if (method !== 'conversations.history')
          throw new Error('Unexpected ' + method);
        return {
          kind: 'page',
          page: {
            ...page,
            method,
            rows: rows(request).map(({ ts }) => ({
              ts,
              user: 'UUSER',
              text: 'Synthetic ' + ts,
            })),
          },
        };
      },
      wall,
    );
    const history = new SlackBackfill(session, jobs, records, () => 30, 1000);
    const intake = new SlackIntake(session, jobs, records, () => binding, mono);
    properties.seal();
    const base = { sourceId, binding };
    const point = () => ({ wall: wall(), mono: mono() });
    const all = <T>(query: ReturnType<typeof sql>) =>
      db.read((d) => d.all<T>(query));
    return {
      db,
      connect() {
        db.transaction((tx) => {
          writeSlackConnection(tx, sourceId, identity, wall(), false);
          writeSourceHealth(tx, sourceId, initialHealth(wall()), wall());
          const record = readSlackSource(tx.db)!;
          intake.changed(tx, record, 'connected');
          history.seed(tx, record);
        });
      },
      open() {
        const result = intake.execute({
          ...base,
          kind: 'open',
          point: point(),
        });
        if (result.kind !== 'opened') throw new Error('Slack did not open');
        return result.connection;
      },
      gap: (connection: number) =>
        intake.execute({
          ...base,
          connection,
          kind: 'gap',
          reason: 'connection interrupted',
        }),
      /** The live connection's own regular confirmation. */
      confirm: (connection: number) =>
        intake.execute({ ...base, connection, kind: 'tick', point: point() }),
      /** What the service does with Slack at startup, before any job runs. */
      boot: () => db.transaction((tx) => intake.boot(tx)),
      start: () => jobs.start(),
      async stop() {
        await jobs.stop();
        db.close();
      },
      isOpen: () => db.read((d) => slackAccessOpen(d, sourceId, wall())),
      phase: () =>
        all<{ phase: string }>(sql`SELECT phase FROM slack_history_run`)[0]
          ?.phase,
      stored: () =>
        all<{ identifier: string }>(
          sql`SELECT identifier FROM source_messages ORDER BY identifier`,
        ).map(({ identifier }) => identifier),
      waiting: () =>
        all<{ id: number }>(
          sql`SELECT id FROM jobs WHERE type='slack.history-page' AND state='blocked'`,
        ).length,
      /** Admitted pages that are not waiting, including ones the sweep will requeue. */
      running: () =>
        all<{ id: number }>(
          sql`SELECT p.id FROM slack_history_page p LEFT JOIN jobs j ON j.id=p.job_id
            WHERE p.state='pending' AND p.job_id IS NOT NULL AND j.state IS NOT 'blocked'`,
        ).length,
      attempts: () =>
        all<{ n: number }>(
          sql`SELECT count(*) AS n FROM job_attempts a JOIN jobs j ON j.id=a.job_id WHERE j.type='slack.history-page'`,
        )[0]!.n,
      pages: () =>
        all<{ state: string; n: number }>(
          sql`SELECT state, count(*) AS n FROM slack_history_page GROUP BY state`,
        ),
    };
  }
  return {
    requests,
    rows,
    service,
    expected: messages.map(({ place, ts }) => place + '/' + ts).sort(),
    skip: (ms = lapse) => {
      skipped += ms;
    },
    intercept(next?: typeof intercept) {
      intercept = next;
    },
  };
}
type Service = ReturnType<ReturnType<typeof fixture>['service']>;

function running(service: Service) {
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await service.stop();
  };
  cleanups.push(stop);
  return stop;
}
const parked = (service: Service) =>
  vi.waitFor(
    () => {
      expect(service.waiting()).toBeGreaterThan(0);
      expect(service.running()).toBe(0);
    },
    { timeout: 5_000 },
  );
const finished = (service: Service) =>
  vi.waitFor(() => expect(service.phase()).toBe('done'), { timeout: 10_000 });
/** Nothing may be asked of Slack, saved or retried while pages wait. */
async function expectQuiet(
  f: ReturnType<typeof fixture>,
  service: Service,
  during: () => void = () => {},
) {
  const before = () => ({
    requests: f.requests.length,
    stored: service.stored(),
    attempts: service.attempts(),
    pages: service.pages(),
  });
  const then = before();
  during();
  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(before()).toEqual(then);
}
function expectComplete(f: ReturnType<typeof fixture>, service: Service) {
  expect(service.stored()).toEqual(f.expected);
  expect(service.pages()).toEqual([{ state: 'covered', n: 2 + 2 * 30 }]);
}

test('history pages that find access lapsed continue at the next confirmation', async () => {
  const f = fixture();
  const service = f.service();
  running(service);
  service.connect();
  const connection = service.open();
  f.skip();
  service.start();
  await parked(service);
  expect(service.isOpen()).toBe(false);
  expect(f.requests).toEqual([]);
  await expectQuiet(f, service);

  service.confirm(connection);
  expect(service.isOpen()).toBe(true);
  await finished(service);
  expectComplete(f, service);
});

test('a page whose access lapses during its Slack read is saved once after confirmation', async () => {
  const f = fixture();
  const service = f.service();
  running(service);
  service.connect();
  const connection = service.open();
  const lapsed = new Set<string>();
  let savedAtLapse: string[] = [];
  f.intercept(async (request) => {
    // Every history read that carries messages first outlives its confirmation.
    if (request.method !== 'conversations.history' || !f.rows(request).length)
      return;
    const read = request.channel + '/' + request.oldest;
    if (lapsed.has(read)) return;
    lapsed.add(read);
    savedAtLapse = service.stored();
    f.skip();
  });
  service.start();
  for (let cycle = 0; service.phase() !== 'done' && cycle < 40; cycle++) {
    await vi.waitFor(
      () => {
        if (service.phase() === 'done') return;
        expect(service.isOpen()).toBe(false);
        expect(service.waiting()).toBeGreaterThan(0);
        expect(service.running()).toBe(0);
      },
      { timeout: 5_000 },
    );
    if (service.phase() === 'done') break;
    // Responses that were in flight at the lapse are not saved.
    expect(service.stored()).toEqual(savedAtLapse);
    if (cycle < 2) await expectQuiet(f, service);
    service.confirm(connection);
  }
  // Two places, each with messages in four of its thirty days.
  expect(lapsed.size).toBe(8);
  expectComplete(f, service);
});

test('a real loss keeps pages waiting through confirmations until access is checked again', async () => {
  const f = fixture();
  const service = f.service();
  running(service);
  service.connect();
  let connection = service.open();
  f.skip();
  service.start();
  await parked(service);

  expect(service.gap(connection)).toEqual({ kind: 'gap' });
  // A confirmation from the lost connection proves nothing.
  await expectQuiet(f, service, () => service.confirm(connection));
  expect(service.isOpen()).toBe(false);

  // The new connection stays held until its access scan finishes.
  const scan = Promise.withResolvers<void>();
  cleanups.push(() => scan.resolve());
  f.intercept((request) =>
    request.method === 'users.conversations' ? scan.promise : Promise.resolve(),
  );
  const attempts = service.attempts();
  connection = service.open();
  await vi.waitFor(() => expect(f.requests).toHaveLength(1));
  // Stale, then confirmed again, but still held.
  await expectQuiet(f, service, () => {
    f.skip();
    expect(service.confirm(connection)).toEqual({ kind: 'ok' });
  });
  expect(service.attempts()).toBe(attempts);
  expect(service.isOpen()).toBe(false);
  expect(service.stored()).toEqual([]);

  scan.resolve();
  await finished(service);
  expect(service.stored()).toEqual(f.expected);
});

test('a page still waiting when the service restarts continues without loss or duplicates', async () => {
  const f = fixture();
  const first = f.service();
  const stop = running(first);
  first.connect();
  first.open();
  f.intercept(async () => {
    if (f.requests.length === 12) f.skip();
  });
  first.start();
  await parked(first);
  const saved = first.stored();
  expect(saved.length).toBeLessThan(f.expected.length);
  await stop();

  const second = f.service();
  running(second);
  second.boot();
  second.start();
  await parked(second);
  await expectQuiet(f, second);
  expect(second.stored()).toEqual(saved);
  second.open();
  await finished(second);
  expectComplete(f, second);
});
