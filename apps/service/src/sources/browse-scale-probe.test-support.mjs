// Each invocation owns one disposable copy and starts with empty plan caches.
// No provider, Slack, job runner, activation or foreground replay is started.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createClient } from '@accomplice/sdk';
import { routes } from '@accomplice/contract';
import { currentConversationPublication } from '@accomplice/conversations';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import { CommonRecords, registerSourceChanges } from '@accomplice/sources';
import {
  ApplicationDatabase,
  openCommittedReader,
  readLogHead,
  readViewReadFence,
} from '@accomplice/store';
import { viewChange, viewOwner, viewSettled } from '@accomplice/views';
import { buildApp } from '../../dist/app.js';
import { attentionLive } from '../../dist/attention-live.js';
import { LiveProviders } from '../../dist/live/providers.js';
import { PublicationPermit } from '../../dist/live/permit.js';
import { LiveTransport } from '../../dist/live/transport.js';
import { decodeMarker } from '../../dist/live/marker.js';
import { readSettings } from '../../dist/settings.js';
import { prepareConversationRead } from '../../dist/view-rest.js';
import {
  recordAccess,
  privatePlace,
  privateText,
} from './browse-scale-seed.test-support.mjs';

const all = 'local-all';
const small = 'local-catch-up';
const accessSecret = Buffer.alloc(32, 209);
export function probeApp(path, port) {
  const reader = openCommittedReader(path);
  const diagnostics = [];
  const reconstructions = [];
  const previewBudgets = [];
  const permit = new PublicationPermit();
  const providers = new LiveProviders([
    {
      ...attentionLive,
      prepareRest: (
        db,
        body,
        viewId,
        marker,
        catchingUp,
        previewId,
        expired,
      ) => {
        const budget = {};
        if (previewId !== undefined) previewBudgets.push(budget);
        return prepareConversationRead(
          db,
          body,
          viewId,
          marker,
          catchingUp,
          previewId,
          () => {
            const exhausted = expired();
            // For these restored cohorts the first optional check gates
            // the fallback title. Observe the real clock without changing it.
            budget.expiredAtTitle ??= exhausted;
            budget.expired = exhausted;
            return exhausted;
          },
          (sample) => reconstructions.push(sample),
        );
      },
    },
  ]);
  const transport = new LiveTransport(reader, permit, providers, 1000, {
    debug: (sample) => diagnostics.push(sample),
    warn: (sample) => diagnostics.push(sample),
  });
  const app = buildApp({
    settings: readSettings({ ACCOMPLICE_PORT: String(port) }),
    accessSecret,
    live: transport,
    lifecycle: { status: 'ready' },
    version: '0.0.0',
    now: Date.now,
    probeDatabase() {
      return reader.readCommitted((db) => viewSettled(db, viewOwner));
    },
    database: {
      async probe() {
        throw new Error('use the committed reader');
      },
      async list() {
        return { ok: true, value: [] };
      },
      async mutate() {
        throw new Error('read-only HTTP probe');
      },
    },
    logger: { level: 'silent' },
  });
  return {
    app,
    reader,
    diagnostics,
    reconstructions,
    previewBudgets,
    permit,
    transport,
  };
}

async function loopbackPort() {
  const socket = createServer();
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

// All reads, including cold previews, retry temporary refusals within the
// existing bound. The separate partial-content retry requires a witnessed cutoff.
const temporary = /_work_budget_exceeded$|^view_request_timeout$/;
const maxReadRetries = 4;
// A local-all snapshot that misses the 2 s request deadline answers 409
// view_catching_up instead, which the Mac live view waits through. Hosted cold snapshots
// run close to the deadline, so retry it only with that timeout diagnostic; any
// other 409 is a genuine readiness failure. Large has one cold local-all read
// and only retries the first attempt. Join-heavy shares the 503 retry budget
// and still fails in the runner if every cold first read missed the deadline.
const deadlineMissed = (mode, route, attempt, status, raw, stats) =>
  status === 409 &&
  stats.some(({ code }) => code === 'view_request_timeout') &&
  (mode === 'join-heavy'
    ? route === '/v1/views/' + all + '/snapshot' &&
      JSON.parse(raw)?.error?.code === 'view_catching_up'
    : attempt === 0 && raw.includes('"view_catching_up"'));

async function run(path, expected, kind, mode) {
  const boot = performance.now();
  console.log(JSON.stringify({ phase: 'boot-start', kind }));
  const port = await loopbackPort();
  const {
    app,
    reader,
    diagnostics,
    reconstructions,
    previewBudgets,
    permit,
    transport,
  } = probeApp(path, port);
  let retries = 0;
  // A refusal between finishing and caching a reconstruction repeats it.
  const assertReconstructions = (count) =>
    assert.ok(
      reconstructions.length >= count &&
        reconstructions.length <= count + retries,
      'expected ' + count + ' reconstructions, got ' + reconstructions.length,
    );
  const url = 'http://127.0.0.1:' + port;
  const secret = accessSecret.toString('base64url');
  const headers = { authorization: 'Bearer ' + secret };
  let writer;
  try {
    await app.listen({ host: '127.0.0.1', port });
    const health = await fetch(url + '/health', {
      headers,
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(health.status, 200);
    assert.equal((await health.json()).status, 'ready');
    const before = reader.readCommitted(readViewReadFence);
    assert.equal(
      reader.readCommitted(currentConversationPublication),
      expected.published,
    );
    assert.equal(
      before.head,
      kind === 'before' ? expected.beforeHead : expected.head,
    );
    console.log(
      JSON.stringify({
        phase: 'boot',
        kind,
        elapsedMs: performance.now() - boot,
      }),
    );
    const refs = kind === 'before' ? expected.before : expected.refs;
    const readHttp = async (route, admitted = true, attempt = 0) => {
      const isPreview = route.includes('/preview');
      const start = performance.now();
      const startLog = diagnostics.length;
      let response, raw;
      try {
        response = await fetch(url + route, {
          headers,
          signal: AbortSignal.timeout(5_000),
        });
        raw = await response.text();
      } catch (error) {
        console.log(
          JSON.stringify({
            phase: 'read-failed',
            kind,
            route,
            elapsedMs: performance.now() - start,
            stats: diagnostics.slice(startLog),
          }),
        );
        throw error;
      }
      const elapsedMs = performance.now() - start;
      const stats = diagnostics.slice(startLog);
      console.log(
        JSON.stringify({
          phase: 'read',
          kind,
          route,
          attempt,
          status: response.status,
          elapsedMs,
          stats,
        }),
      );
      if (
        attempt < maxReadRetries &&
        ((response.status === 503 &&
          stats.some(({ code }) => temporary.test(code))) ||
          deadlineMissed(mode, route, attempt, response.status, raw, stats))
      ) {
        retries++;
        await sleep(100 * 2 ** attempt);
        return readHttp(route, admitted, attempt + 1);
      }
      assert.equal(response.status, 200, route + ': ' + raw.slice(0, 240));
      if (admitted) {
        assert.equal(response.headers.get('cache-control'), 'no-store');
        const name = isPreview
          ? 'preview'
          : route.endsWith('/snapshot')
            ? 'snapshot'
            : 'directory';
        // An overrun is an admitted response whose submission ran long.
        const admission = stats.filter(
          ({ code }) =>
            code === name + '_admitted' ||
            code === name + '_submission_overrun',
        );
        assert.equal(
          admission.length,
          1,
          route + ' missing or repeated admission',
        );
        for (const { restarts } of admission) assert.equal(restarts, 0);
        if (kind !== 'before')
          for (const denied of [
            expected.witness,
            privatePlace,
            privateText,
            'materialRef',
            'explanations',
          ])
            assert.ok(!raw.includes(denied), 'revoked material in ' + route);
      }
      return JSON.parse(raw);
    };
    const directory = (data) => {
      const parsed = routes.listViews.responses[200].schema.parse(data);
      const views = Object.fromEntries(
        parsed.views.map(({ key, counts }) => [key, counts]),
      );
      assert.equal(views.all.total, refs.length);
      assert.deepEqual(views.todo, { total: 0, unread: 0 });
      assert.deepEqual(views['catch-up'], {
        total: expected.selected ? 1 : 0,
        unread: 0,
      });
      // No Attention open or suppression is seeded. Only the replacement
      // cohorts derive activity on demand here; their two unread bits are exact.
      assert.equal(views.all.unread, kind === 'before' ? 0 : 2);
      return parsed;
    };
    const getSnapshot = async (id = all) => {
      const data = routes.getViewSnapshot.responses[200].schema.parse(
        await readHttp('/v1/views/' + id + '/snapshot'),
      );
      const ids = id === all ? refs : [expected.selected];
      assert.equal(data.count, ids.length);
      assert.deepEqual(
        data.items.map(({ itemRef }) => itemRef.id).sort(),
        [...ids].sort(),
      );
      assert.deepEqual(
        data.items.map(({ occurrenceId }) => occurrenceId).sort(),
        [...ids].sort(),
      );
      if (id === all) assert.equal(data.catchingUp, true);
      const catalog = directory(data.directory);
      if (id === all)
        assert.equal(
          catalog.views.find(({ key }) => key === 'all').counts.unread,
          data.items.filter(({ unread }) => unread).length,
        );
      assert.deepEqual(
        decodeMarker(data.marker),
        reader.readCommitted((db) => {
          const { databaseId, head } = readLogHead(db);
          return { databaseId, position: head };
        }),
      );
      return data;
    };
    if (kind === 'before') {
      directory(await readHttp('/v1/views'));
      assert.equal(reconstructions.length, 0);
    } else if (kind === 'directory') directory(await readHttp('/v1/views'));
    else if (kind === 'all') await getSnapshot();
    else if (kind === 'small') await getSnapshot(small);
    else if (kind === 'preview-a' || kind === 'preview-b') {
      const { ref, members } = expected.original[kind === 'preview-a' ? 0 : 1];
      const route = '/v1/items/' + ref + '/preview?view=' + all;
      const placeholders = () =>
        diagnostics.findLast(
          ({ code }) =>
            code === 'preview_admitted' ||
            code === 'preview_submission_overrun',
        ).placeholders;
      let result = await readHttp(route);
      const budget = previewBudgets.at(-1);
      assert.equal(typeof budget?.expired, 'boolean');
      // The first request is cold. If the proof really used up optional work,
      // allow one warm retry, but never accept reduced content as the oracle.
      if (budget.expired && (budget.expiredAtTitle || placeholders() > 0)) {
        retries++;
        result = await readHttp(route, true, 1);
      }
      const data = routes.getItemPreview.responses[200].schema.parse(result);
      assert.equal(data.itemRef.id, ref);
      assert.equal(placeholders(), 0);
      assert.deepEqual(
        data.messages.map(
          ({ authorKey, placeKey, originalUrl, ...entry }) => entry,
        ),
        members.map((entry) => ({ ...entry, resolvedMarkdown: entry.text })),
      );
      assert.equal(data.title, members[0].text);
      const place = kind === 'preview-a' ? 'CA' : 'CB';
      assert.equal(data.place, '#Synthetic ' + place);
      // The rebuilt cohort proves its own place, but has no proved State.
      assert.deepEqual(data.pins, [
        {
          property: 'places',
          state: 'set',
          stale: false,
          value: null,
          displayLabels: { names: ['#Synthetic ' + place], more: 0 },
        },
      ]);
      assert.equal(data.asks, null);
      assert.equal(data.attention, null);
      const timestamp = (members[0].at / 1000).toFixed(6).replace('.', '');
      assert.deepEqual(data.links, [
        {
          label: 'Open in Slack',
          url: 'https://app.slack.com/archives/' + place + '/p' + timestamp,
        },
      ]);
      assert.deepEqual(decodeMarker(data.marker), {
        databaseId: before.databaseId,
        position: before.head,
      });
    } else {
      assert.equal(kind, 'recovery');
      const sdk = createClient({ baseUrl: url, secret });
      let snapshot = await getSnapshot();
      assertReconstructions(1);
      writer = new ApplicationDatabase(path);
      writer.changeLog.registerKind(viewChange, {
        event: ['move'],
        after: 'id',
        view: 'id',
      });
      const unbind = writer.changeLog.subscribe(() => transport.wake());
      try {
        for (let i = 0; i < 3; i++) {
          const startLog = diagnostics.length;
          const caught = Promise.withResolvers();
          const live = Promise.withResolvers();
          const refused = Promise.withResolvers();
          const events = [];
          const stream = sdk.openViewStream({
            views: [all],
            marker: snapshot.marker,
            onEvent(event) {
              events.push(event.type);
              if (event.type === 'caught-up') caught.resolve(event.marker);
              if (event.type === 'snapshot-required')
                refused.resolve(event.reason);
            },
            onState(state) {
              if (state.status === 'live') live.resolve();
            },
          });
          const bound = AbortSignal.timeout(30_000);
          const expired = new Promise((_, reject) =>
            bound.addEventListener(
              'abort',
              () => reject(new Error('recovery barrier ' + i)),
              { once: true },
            ),
          );
          try {
            assert.equal(
              await Promise.race([caught.promise, expired]),
              snapshot.marker,
            );
            await Promise.race([live.promise, expired]);
            assert.equal(stream.marker, snapshot.marker);
            await permit.run(() =>
              writer.transaction((tx) =>
                tx.recordChange({
                  kind: viewChange,
                  subjectKind: 'conversation',
                  subjectId: expected.merged,
                  viewHints: [all],
                  data: { view: all, after: 'start', event: 'move' },
                }),
              ),
            );
            assert.equal(
              await Promise.race([refused.promise, expired]),
              'not-replayable',
            );
            assert.deepEqual(events, ['caught-up', 'snapshot-required']);
            const turns = diagnostics
              .slice(startLog)
              .filter(
                ({ code }) =>
                  code === 'stream_admitted' || code === 'not-replayable',
              );
            assert.deepEqual(
              turns.map(({ code }) => code),
              ['stream_admitted', 'not-replayable'],
            );
          } finally {
            stream.close();
            await stream.completion;
          }
          const next = await getSnapshot();
          assert.deepEqual(next.items, snapshot.items);
          assert.deepEqual(next.directory, snapshot.directory);
          snapshot = next;
          assertReconstructions(1);
          assert.equal(
            reader.readCommitted(currentConversationPublication),
            expected.published,
          );
          assert.equal(
            reader.readCommitted(readViewReadFence).revision,
            before.revision,
          );
        }
        const [next, settings] = await Promise.all([
          getSnapshot(),
          readHttp('/v1/settings', false),
        ]);
        assert.deepEqual(next.items, snapshot.items);
        routes.getSettings.responses[200].schema.parse(settings);
        assertReconstructions(1);
        // A changed access epoch invalidates reuse even though P never moves.
        registerSourceChanges(writer);
        const jobs = new Jobs(writer);
        const records = new CommonRecords(
          writer,
          new Properties(writer, jobs),
          jobs,
        );
        await permit.run(() =>
          writer.transaction((tx) => {
            recordAccess(records, tx, privatePlace, true, 3, expected.now);
            recordAccess(records, tx, privatePlace, false, 4, expected.now);
          }),
        );
        assert.notEqual(
          reader.readCommitted(readViewReadFence).revision,
          before.revision,
        );
        await getSnapshot();
        assertReconstructions(2);
      } finally {
        unbind();
      }
    }
    assert.equal(
      reader.readCommitted(currentConversationPublication),
      expected.published,
    );
    if (!writer)
      assert.deepEqual(reader.readCommitted(readViewReadFence), before);
    if (kind !== 'before' && kind !== 'recovery') assertReconstructions(1);
    for (const sample of reconstructions) {
      assert.equal(sample.places, expected.places);
      if (expected.closureOperations) {
        assert.equal(sample.structuralOperations, expected.closureOperations);
        assert.equal(sample.historicalLinks, 50);
      }
    }
    console.log(
      JSON.stringify({
        phase: 'probe-complete',
        kind,
        retries,
        reconstructions,
      }),
    );
  } finally {
    const start = performance.now();
    transport.closeStreams();
    await app.close();
    reader.close();
    writer?.close();
    console.log(
      JSON.stringify({
        phase: 'cleanup',
        kind,
        elapsedMs: performance.now() - start,
      }),
    );
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  const [, , path, metadata, kind, mode] = process.argv;
  assert.ok(mode === 'join-heavy' || mode === 'large');
  await run(path, JSON.parse(readFileSync(metadata, 'utf8')), kind, mode);
}
