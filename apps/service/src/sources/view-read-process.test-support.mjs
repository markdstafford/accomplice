// Synthetic authenticated fixture using the emitted HTTP service composition.
// PROBE_BASELINE=1 runs against a source export of 740e378 with the same
// budget and permit. PROBE_TCP=1 is required for release evidence.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { ApiError, createClient } from '@accomplice/sdk';
import { sql } from 'drizzle-orm';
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
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
  openCommittedReader,
  readLogHead,
} from '@accomplice/store';
import { viewMembers, viewOwner, viewSettled } from '@accomplice/views';
import { buildApp } from '../../dist/app.js';
import { attentionLive } from '../../dist/attention-live.js';
import { PublicationPermit } from '../../dist/live/permit.js';
import { LiveProviders } from '../../dist/live/providers.js';
import { LiveTransport } from '../../dist/live/transport.js';
import { decodeMarker } from '../../dist/live/marker.js';
import { readSettings } from '../../dist/settings.js';
import { attachConversationViews } from '../../dist/view-writer.js';

const baseline = process.env.PROBE_BASELINE === '1';
const overTcp = process.env.PROBE_TCP === '1';
const compareWriter = process.env.PROBE_WRITER === '1';
const target = Number(process.argv[2] ?? 1500);
const directory = mkdtempSync(join(tmpdir(), 'prefix-baseline-'));
const filename = join(directory, 'fixture.sqlite');
let seedHoldMs = 0;
const db = new ApplicationDatabase(filename, Date.now, {
  beforeWrite() {
    const start = process.threadCpuUsage();
    return () => {
      seedHoldMs = Math.max(seedHoldMs, cpuMs(start));
    };
  },
});
const jobs = new Jobs(db);
let reader;
let app;
let worker;
let command;
let closed = false;
let writerHoldMs = 0;
const cpuMs = (start) => {
  const cpu = process.threadCpuUsage(start);
  return (cpu.user + cpu.system) / 1000;
};
try {
  db.migrate();
  registerSourceChanges(db);
  const properties = new Properties(db, jobs);
  properties.registerItemKind(
    'participant',
    ({ itemId }) => 'source-account:' + itemId,
  );
  const records = new CommonRecords(db, properties, jobs);
  const sourceId = 'synthetic-rebuild';
  const viewer = 'UFIXTURE';
  const now = Date.now();
  const [a, b, witness, newest] = db.transaction((tx) => {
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
      now,
      false,
    );
    writeSourceHealth(tx, sourceId, initialHealth(now), now);
    const first = [];
    let newest;
    for (let channel = 0; channel <= 30; channel++) {
      const place = {
        sourceId,
        identifier: 'C' + String(channel).padStart(3, '0'),
      };
      const sourceVersion = { kind: 'snapshot', sequence: 1 };
      records.access(tx, { place, viewer, sourceVersion, visible: true }, now);
      records.place(
        tx,
        {
          ...place,
          type: channel === 30 ? 'private-channel' : 'channel',
          link: null,
          name: 'Invented place ' + channel,
          sourceVersion,
        },
        now,
        viewer,
      );
      for (
        let unit = 0;
        unit <
        (channel === 30 ? 1 : Math.max(0, Math.min(50, target - channel * 50)));
        unit++
      )
        for (let message = 0; message < 7; message++) {
          const last = channel === 29 && unit === 49;
          const sourceTime =
            now - (last ? 0 : (51 - unit) * 3_600_000) + message * 1000;
          const timestamp = (sourceTime / 1000).toFixed(6);
          const { id } = records.message(
            tx,
            {
              sourceId,
              place,
              identifier: place.identifier + '/' + timestamp,
              timestamp,
              sourceTime,
              link: null,
              sourceVersion: { kind: 'original', observation: 1 },
              markup: {
                text: 'Synthetic fixture message',
                links: [],
                mentions: [],
                references: [],
              },
            },
            now,
            viewer,
          );
          if (unit === 0 && message === 0) first[channel] = id;
          if (last) newest = id;
        }
    }
    return [first[0], first[1], first[30], newest];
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
  const viewId = 'local-all';
  async function waitForRows(count) {
    // Setup only: filling 1,500 rows saves each one's list values first (#213).
    // About 12 s on a Mac and over 30 s on hosted runners, so this catches a hang.
    const until = performance.now() + 120_000;
    while (
      !db.read(
        (db) =>
          viewSettled(db, viewOwner) &&
          viewMembers(db, viewId).length === count,
      )
    ) {
      assert(
        performance.now() < until,
        'timed out waiting for ' + count + ' Browse rows',
      );
      await sleep(20);
    }
  }
  await waitForRows(target + 1);
  const merge = db.transaction((tx) => {
    const left = componentOf(tx.db, a);
    const right = componentOf(tx.db, b ?? witness);
    const proof = properties.captureLastKnownMaterial(
      tx,
      'source-message:' + witness,
    );
    return { left, right, bundles: [[proof]] };
  });
  formation.merge([merge.left, merge.right], [merge]);
  await waitForRows(target);
  if (newest) {
    const address = formation.addressOf(newest, viewer);
    db.transaction((tx) => {
      assert.ok(formation.materializeViewRules(tx, address));
      const filter = JSON.stringify({
        match: 'allOf',
        conditions: [
          {
            property: 'lastActivityAt',
            operator: 'after',
            operands: [now - 1],
          },
        ],
      });
      tx.db
        .run(sql`UPDATE views SET definition_json = json_set(definition_json, '$.filter', json(${filter}))
        WHERE id = 'local-catch-up'`);
      assert.equal(
        views.patch(tx, 'local-catch-up', {
          rowProperties: ['title', 'lastActivityAt'],
        }).kind,
        'saved',
      );
    });
    await waitForRows(target);
    assert.equal(
      db.read((db) => viewMembers(db, 'local-catch-up').length),
      1,
    );
  }
  // Do not let any pending Jobs work overlap the baseline requests.
  await jobs.stop();
  const positions = db.read((db) =>
    db.get(sql`
    SELECT generation.position AS projection,
           (SELECT position FROM conversation_replay WHERE viewer = generation.viewer) AS replay,
           (SELECT MAX(sequence) FROM conversation_history) AS head
    FROM conversation_projection_generation AS generation
  `),
  );
  assert.ok(positions.head > 0);
  assert.equal(positions.projection, positions.head);
  assert.equal(positions.replay, positions.head);
  assert.equal(
    db.read((db) => db.get(sql`SELECT COUNT(*) AS n FROM source_messages`).n),
    (target + 1) * 7,
  );

  console.log(
    JSON.stringify({ rows: target, messages: (target + 1) * 7, seedHoldMs }),
  );
  db.close();
  closed = true;

  const probes = [];
  let refusal;
  let sample;
  let barrier;
  let barrierFailure;
  class FixturePermit extends PublicationPermit {
    async run(fn, signal) {
      const start = performance.now();
      const during = barrier;
      let entered = false;
      let waitMs;
      try {
        const value = await super.run(() => {
          entered = true;
          waitMs = performance.now() - start;
          const cpu = process.threadCpuUsage();
          try {
            return fn();
          } catch (error) {
            if (baseline) {
              refusal ??=
                error.constructor.name === 'PublicationUnavailable'
                  ? 'service-closed'
                  : error.constructor.name;
            }
            throw error;
          } finally {
            if (baseline) {
              const workMs = cpuMs(cpu);
              sample = { workMs, marginMs: 25 - workMs, waitMs };
            }
          }
        }, signal);
        // Keep the rebuild armed through refused turns, and consume only
        // the callback this successful turn observed.
        if (during && barrier === during) {
          barrier = undefined;
          try {
            await during();
          } catch (error) {
            barrierFailure = error;
            throw error;
          }
        }
        return value;
      } catch (error) {
        if (baseline && !entered) {
          refusal =
            error.constructor.name === 'PublicationUnavailable'
              ? 'permit-rejected-or-expired'
              : error.constructor.name;
          sample = { waitMs: performance.now() - start };
        }
        throw error;
      }
    }
  }
  const permit = new FixturePermit();
  class FixtureProviders extends LiveProviders {
    directory(db, check) {
      const value = super.directory(db, check);
      if (baseline && !value) refusal = 'missing-directory-projection';
      return value;
    }
  }
  const providers = new FixtureProviders([attentionLive]);
  reader = openCommittedReader(filename);
  const transport = new LiveTransport(reader, permit, providers, 1000, {
    debug: (sample) => probes.push(sample),
    warn: (sample) => probes.push(sample),
  });
  const accessSecret = Buffer.alloc(32, 123);
  const settings = readSettings({
    ACCOMPLICE_PORT: process.env.ACCOMPLICE_FIXTURE_PORT ?? '43127',
  });
  const host = '127.0.0.1:' + settings.port;
  const headers = {
    host,
    authorization: 'Bearer ' + accessSecret.toString('base64url'),
  };
  app = buildApp({
    settings,
    accessSecret,
    live: transport,
    lifecycle: { status: 'ready' },
    version: '0.0.0',
    now: Date.now,
    database: {
      async probe() {
        return true;
      },
      async list() {
        return { ok: true, value: [] };
      },
      async mutate() {
        throw new Error('read-only probe');
      },
    },
    logger: { level: 'silent' },
  });
  if (overTcp) await app.listen({ host: '127.0.0.1', port: settings.port });
  function expected(id) {
    return reader.readCommitted((db) => {
      const scope = providers.read(db, () => {});
      return {
        items: scope.snapshot(id),
        groups: scope.groups(id),
        directory: scope.directory(id),
        head: readLogHead(db),
      };
    });
  }
  // The app retries both of these. A slow runner can push one reader turn past
  // the service's CPU limit, or a whole read past its 2 s limit. A full list that
  // runs out of time answers view_catching_up; any other view_catching_up is a
  // real failure. Baseline runs keep reporting the first answer.
  const maxReadRetries = 4;
  const fullList = '/v1/views/local-all/snapshot';
  const refusalCode = (url, diagnostic) =>
    !baseline && url === fullList && diagnostic?.code === 'view_request_timeout'
      ? 'view_catching_up'
      : 'storage_unavailable';
  const retryable = (retry, diagnostic) =>
    !baseline &&
    retry < maxReadRetries &&
    /_work_budget_exceeded$|^view_request_timeout$/.test(diagnostic?.code);
  async function get(url, phase, attempt, expectedBody, retry = 0) {
    probes.length = 0;
    refusal = undefined;
    sample = undefined;
    const start = performance.now();
    let response;
    try {
      response = overTcp
        ? await fetch('http://' + host + url, {
            headers,
            signal: AbortSignal.timeout(10_000),
          })
        : await app.inject({ url, headers });
    } catch (error) {
      if (baseline)
        console.log(
          JSON.stringify({
            phase,
            url,
            attempt,
            target,
            elapsedMs: performance.now() - start,
            status: null,
            refusal: refusal ?? error.cause?.code ?? error.name,
            sample,
          }),
        );
      throw error;
    }
    const status = response.statusCode ?? response.status;
    if (barrierFailure) throw barrierFailure;
    const body = await response.json();
    const diagnostic = probes.at(-1);
    const elapsedMs = performance.now() - start;
    console.log(
      JSON.stringify({
        phase,
        url,
        attempt,
        retry,
        target,
        status,
        elapsedMs,
        error: body.error?.code,
        diagnostic,
        ...(baseline ? { refusal, sample } : {}),
      }),
    );
    if (status !== 200) {
      assert.equal(body.error?.code, refusalCode(url, diagnostic));
      if (retryable(retry, diagnostic)) {
        await sleep(100 * 2 ** retry);
        return get(url, phase, attempt, expectedBody, retry + 1);
      }
      return status;
    }
    assert.equal(
      overTcp
        ? response.headers.get('cache-control')
        : response.headers['cache-control'],
      'no-store',
    );
    if (url === '/v1/views') {
      assert.deepEqual(
        routes.listViews.responses[200].schema.parse(body),
        expectedBody.directory,
      );
    } else {
      const viewId = url.split('/')[3];
      const snapshot = routes.getViewSnapshot.responses[200].schema.parse(body);
      assert.equal(snapshot.viewId, viewId);
      assert.equal(snapshot.count, expectedBody.items.length);
      assert.equal(
        new Set(snapshot.items.map(({ itemRef }) => itemRef.id)).size,
        snapshot.count,
      );
      assert.deepEqual(snapshot.items, expectedBody.items);
      assert.deepEqual(snapshot.groups, expectedBody.groups);
      assert.deepEqual(snapshot.directory, expectedBody.directory);
      assert.deepEqual(decodeMarker(snapshot.marker), {
        databaseId: expectedBody.head.databaseId,
        position: expectedBody.head.head,
      });
    }
    if (!baseline) assert.equal(diagnostic.restarts, 0);
    return status;
  }

  const all = expected('local-all');
  assert.equal(all.items.length, target);
  const idle = [];
  for (let i = 0; i < 4; i++) {
    idle.push(await get('/v1/views', 'idle', i, all));
    idle.push(await get(fullList, 'idle', i, all));
  }
  if ((!baseline || compareWriter) && target === 1500) {
    if (overTcp && !baseline) {
      const sdk = createClient({
        baseUrl: 'http://' + host,
        secret: accessSecret.toString('base64url'),
      });
      const readFullList = async (retry = 0) => {
        probes.length = 0;
        try {
          return await sdk.getViewSnapshot({ params: { viewId: 'local-all' } });
        } catch (error) {
          const diagnostic = probes.at(-1);
          if (
            !(error instanceof ApiError) ||
            error.code !== refusalCode(fullList, diagnostic) ||
            !retryable(retry, diagnostic)
          )
            throw error;
          console.log(
            JSON.stringify({
              phase: 'sdk-retry',
              retry,
              error: error.code,
              diagnostic,
            }),
          );
          await sleep(100 * 2 ** retry);
          return readFullList(retry + 1);
        }
      };
      const snapshot = await readFullList();
      assert.equal(snapshot.count, target);
      let caughtUp;
      let rejectStream;
      const caught = new Promise((resolve, reject) => {
        caughtUp = resolve;
        rejectStream = reject;
      });
      const stream = sdk.openViewStream({
        views: ['local-all'],
        marker: snapshot.marker,
        onEvent(event) {
          if (event.type === 'caught-up') caughtUp(event.position);
        },
        onState(state) {
          if (state.status === 'snapshot-required')
            rejectStream(new Error('Unexpected SDK snapshot recovery'));
        },
      });
      const timeout = setTimeout(
        () => rejectStream(new Error('No SDK caught-up frame')),
        10_000,
      );
      try {
        assert.equal(await caught, all.head.head);
      } finally {
        clearTimeout(timeout);
        stream.close();
        await stream.completion;
      }
    }

    const { readViewReadFence } = await import('@accomplice/store');
    worker = new Worker(
      new URL('./view-read-writer.test-support.mjs', import.meta.url),
      {
        workerData: { filename, gate: permit.buffer, baseline },
      },
    );
    let id = 0;
    const pending = new Map();
    const send = (op) =>
      new Promise((resolve, reject) => {
        pending.set(++id, { resolve, reject });
        worker.postMessage({ id, op });
      });
    await new Promise((resolve, reject) => {
      worker.on('message', (message) => {
        if (message.ready) return resolve();
        const request = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) request?.reject(new Error(message.error));
        else request?.resolve(message.result);
      });
      const fail = (error) => {
        reject(error);
        for (const request of pending.values()) request.reject(error);
        pending.clear();
      };
      worker.on('error', fail);
      worker.on('exit', (code) =>
        fail(new Error('Fixture writer exited: ' + code)),
      );
    });
    command = send;
    const startupDeadline = performance.now() + 30_000;
    while (!reader.readCommitted((db) => viewSettled(db, viewOwner))) {
      assert.ok(
        performance.now() < startupDeadline,
        'writer startup did not settle the views',
      );
      await sleep(10);
    }
    const small = expected('local-catch-up');
    assert.equal(small.items.length, 1);
    let after = positions.head;
    for (let i = 0; i < 3; i++) {
      for (const url of ['/v1/views', '/v1/views/local-catch-up/snapshot']) {
        const before = baseline
          ? undefined
          : reader.readCommitted(readViewReadFence);
        const rebuild = async () => {
          const head = await command('trigger');
          const deadline = performance.now() + 30_000;
          let progress;
          do {
            assert.ok(
              performance.now() < deadline,
              'timed out waiting for active rebuild turn',
            );
            progress = await command('progress');
            if (progress.turns.length) break;
            await sleep(10);
          } while (true);
          for (const turn of progress.turns) {
            assert.equal(turn.matched, 1);
            assert.equal(
              turn.revision_before,
              before?.revision ?? 'unavailable',
            );
            assert.equal(turn.revision_after, turn.revision_before);
            assert.equal(turn.head_before, before?.head ?? turn.head_after);
            assert.equal(turn.head_after, turn.head_before);
            assert.ok(turn.position < head);
          }
          writerHoldMs = Math.max(writerHoldMs, progress.maxHoldMs);
          console.log(
            JSON.stringify({
              phase: 'nonterminal-rebuild',
              url,
              attempt: i,
              matched: progress.turns.length,
              maxHoldMs: progress.maxHoldMs,
            }),
          );
          // Let the rest of the request compete with the writer normally.
          after = head;
        };
        if (baseline) await rebuild();
        else {
          barrier = rebuild;
          assert.equal(await get(url, 'overlap', i, small), 200);
        }
        const deadline = performance.now() + 30_000;
        let published;
        while ((published = await command('progress')).position !== after) {
          assert.ok(
            performance.now() < deadline,
            'timed out waiting for final publication',
          );
          await sleep(10);
        }
        if (before)
          assert.deepEqual(reader.readCommitted(readViewReadFence), before);
        assert.ok(Number.isFinite(published.terminalHoldMs));
        writerHoldMs = Math.max(writerHoldMs, published.maxHoldMs);
        console.log(
          JSON.stringify({
            phase: 'published-rebuild',
            url,
            attempt: i,
            terminalHoldMs: published.terminalHoldMs,
            maxWaitMs: published.maxWaitMs,
          }),
        );
      }
    }
    console.log(JSON.stringify({ phase: 'complete', writerHoldMs }));
  }
  assert.ok(
    idle.every((status) => status === 200),
    'idle populated reads must return 200',
  );
} finally {
  await app?.close();
  if (worker && command && worker.threadId !== -1) await command('stop');
  await worker?.terminate();
  reader?.close();
  if (!closed) {
    await jobs.stop();
    db.close();
  }
  rmSync(directory, { recursive: true, force: true });
}
