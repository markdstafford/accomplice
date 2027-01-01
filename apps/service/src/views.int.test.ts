import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { routes } from '@accomplice/contract';
import {
  openCommittedReader,
  readLogHead,
  readLogRange,
} from '@accomplice/store';
import {
  savedDefinition,
  savedViews,
  viewChange,
  viewIds,
  viewOwner,
  viewSettled,
} from '@accomplice/views';
import { attentionLive } from './attention-live.js';
import { buildApp } from './app.js';
import { PublicationPermit } from './live/permit.js';
import { LiveProviders } from './live/providers.js';
import { LiveTransport } from './live/transport.js';
import { renderBatch } from './live/replay.js';
import { readSettings } from './settings.js';
import { ViewsHttp } from './views-http.js';
import { waitFor } from './wait-for.test-support.js';

const workerEntry = new URL('../dist/database-client.js', import.meta.url).href;
const { DatabaseWorker } = (await import(
  /* @vite-ignore */ workerEntry
)) as typeof import('./database-client.js');

test('emitted worker seeds stable views and syncs width through one idempotent settings change', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'accomplice-views-'));
  const filename = join(folder, 'views.sqlite');
  const permit = new PublicationPermit();
  let transport: LiveTransport | undefined;
  const launch = () =>
    new DatabaseWorker(
      { filename, composition: 'standard', publicationGate: permit.buffer },
      () => {},
      undefined,
      {
        wake: () => transport?.wake(),
        writerWait() {},
        gateTimeout() {},
      },
    );
  let worker = launch();
  const [todo, catchUp] = viewIds as [string, string, string];
  const accessSecret = randomBytes(32);
  const auth = {
    host: 'localhost:43127',
    authorization: 'Bearer ' + accessSecret.toString('base64url'),
  };
  try {
    await worker.ready;
    const reader = openCommittedReader(filename);
    const providers = new LiveProviders([attentionLive]);
    transport = new LiveTransport(
      reader,
      permit,
      providers,
      1000,
      { debug() {}, warn() {} },
      undefined,
      () => 0,
    );
    const app = buildApp({
      settings: readSettings({}),
      accessSecret,
      database: worker,
      lifecycle: { status: 'ready' },
      now: Date.now,
      version: '0.0.0',
      live: transport,
      views: new ViewsHttp(worker),
    });
    let beforeRestart: number;
    try {
      const get = (url: string) => app.inject({ url, headers: auth });
      const ready = () =>
        waitFor(
          () =>
            reader.readCommitted(
              (db) => viewSettled(db, viewOwner) || undefined,
            ),
          {
            deadlineMs: 2000,
            intervalMs: 10,
            description: 'built-in view projection',
          },
        );
      await ready();
      const directory = routes.listViews.responses[200].schema.parse(
        (await get('/v1/views')).json(),
      );
      expect(directory.views.map((v) => v.key)).toEqual([
        'todo',
        'catch-up',
        'all',
      ]);
      expect(directory.views.map((v) => v.counts)).toEqual(
        Array(3).fill({ unread: 0, total: 0 }),
      );
      expect(
        (await app.inject({ url: '/v1/views', headers: { host: auth.host } }))
          .statusCode,
      ).toBe(401);
      expect((await get('/v1/views/unknown/snapshot')).statusCode).toBe(404);
      expect(
        (await get('/v1/items/missing/preview?view=' + todo)).statusCode,
      ).toBe(404);
      const checkpoint = reader.readCommitted(readLogHead);
      const patch = (payload: object, key = randomUUID()) =>
        app.inject({
          method: 'PATCH',
          url: '/v1/views/' + catchUp,
          headers: { ...auth, 'idempotency-key': key },
          payload,
        });
      for (const invalid of [
        {},
        { previewWidth: 1 },
        { group: 'title' },
        { rowProperties: ['title', 'title'] },
        { filter: null },
        { sort: [{ property: 'title', direction: 'asc' }] },
      ])
        expect((await patch(invalid)).statusCode).toBe(400);
      const identity = randomUUID();
      const first = await patch({ previewWidth: 0.61 }, identity);
      expect(first.statusCode).toBe(200);
      expect((await patch({ previewWidth: 0.61 }, identity)).json()).toEqual(
        first.json(),
      );
      expect((await patch({ previewWidth: 0.52 }, identity)).statusCode).toBe(
        409,
      );
      const snapshot = routes.getViewSnapshot.responses[200].schema.parse(
        (await get('/v1/views/' + catchUp + '/snapshot')).json(),
      );
      expect(
        snapshot.directory?.views.map((v) => v.definition.previewWidth),
      ).toEqual([undefined, 0.61, undefined]);
      const batch = reader.readCommitted((db) =>
        renderBatch(
          db,
          providers,
          new Set([todo]),
          { databaseId: checkpoint.databaseId, position: checkpoint.head },
          true,
          1000,
          () => {},
        ),
      );
      expect(
        batch.data
          .trim()
          .split('\n\n')
          .map((line) => JSON.parse(line.slice(6)).type),
      ).toEqual(['view-directory', 'caught-up']);
      const changes = reader.readCommitted((db) =>
        readLogRange(db, checkpoint.head, readLogHead(db).head),
      );
      expect(changes.map((row) => row.data)).toEqual([
        { view: catchUp, event: 'settings', after: 'start' },
      ]);
      for (const id of viewIds) {
        const saved = await app.inject({
          method: 'PATCH',
          url: '/v1/views/' + id,
          headers: { ...auth, 'idempotency-key': randomUUID() },
          payload: { pinned: true },
        });
        expect(saved.statusCode).toBe(200);
        expect(saved.json().pinned).toBe(true);
      }
      const groupedAt = reader.readCommitted(readLogHead);
      const grouped = await patch({
        group: 'attention',
        hideEmptyGroups: false,
      });
      expect(grouped.statusCode).toBe(200);
      await ready();
      const groupedSnapshot =
        routes.getViewSnapshot.responses[200].schema.parse(
          (await get('/v1/views/' + catchUp + '/snapshot')).json(),
        );
      expect(
        groupedSnapshot.groups?.map(({ label, count }) => [label, count]),
      ).toEqual([
        ['input', 0],
        ['watch', 0],
        ['none', 0],
      ]);
      expect(
        groupedSnapshot.directory?.views.every(
          ({ definition }) => definition.pinned,
        ),
      ).toBe(true);
      const resumed = reader.readCommitted((db) =>
        renderBatch(
          db,
          providers,
          new Set([catchUp]),
          { databaseId: groupedAt.databaseId, position: groupedAt.head },
          true,
          1000,
          () => {},
        ),
      );
      expect(resumed.reason).toBeUndefined();
      expect(
        resumed.data
          .trim()
          .split('\n\n')
          .map((line) =>
            routes.stream.responses[200].schema.parse(
              JSON.parse(line.slice(6)),
            ),
          )
          .find((event) => event.type === 'view-groups'),
      ).toMatchObject({
        order: groupedSnapshot.groups?.map(({ id }) => id),
        replacements: groupedSnapshot.groups,
      });
      const cleared = await patch({ group: null });
      expect(cleared.statusCode).toBe(200);
      expect(cleared.json()).toMatchObject({
        pinned: true,
        hideEmptyGroups: false,
      });
      expect(cleared.json().group).toBeUndefined();
      await ready();
      expect(
        (await get('/v1/views/' + catchUp + '/snapshot')).json().groups,
      ).toBeUndefined();
      const zone = (value: string) =>
        app.inject({
          method: 'PUT',
          url: '/v1/config/ui/timeZone',
          headers: { ...auth, 'idempotency-key': randomUUID() },
          payload: { value },
        });
      expect((await zone('Not/AZone')).json().error.code).toBe(
        'invalid_config',
      );
      expect((await zone('America/Los_Angeles')).json().value).toBe(
        'America/Los_Angeles',
      );
      beforeRestart = reader.readCommitted(readLogHead).head;
    } finally {
      await app.close();
      transport = undefined;
      reader.close();
    }
    await worker.close();
    worker = launch();
    await worker.ready;
    const restarted = openCommittedReader(filename);
    try {
      await waitFor(
        () =>
          restarted.readCommitted(
            (db) => viewSettled(db, viewOwner) || undefined,
          ),
        {
          deadlineMs: 2000,
          intervalMs: 10,
          description: 'restarted built-in projection',
        },
      );
      const { views, wake } = restarted.readCommitted((db) => ({
        views: savedViews(db, viewOwner),
        wake: readLogRange(db, beforeRestart, readLogHead(db).head),
      }));
      expect(wake).toMatchObject([
        {
          kind: viewChange,
          position: beforeRestart + 1,
          withdrawal: false,
          requiresResnapshot: false,
          data: { view: todo, event: 'settled', after: 'start' },
        },
      ]);
      expect(views).toHaveLength(3);
      expect(
        savedDefinition(views.find((view) => view.id === catchUp)!)
          .previewWidth,
      ).toBe(0.61);
    } finally {
      restarted.close();
    }
  } finally {
    await worker.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
