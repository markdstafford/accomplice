import {
  referenceFixture,
  addMessage,
  itemId,
  repeatedBody,
  now as fixtureNow,
} from './reference-resolution.test-support.js';
import { prepareConversationRead } from './view-rest.js';
import { RestBody } from './live/rest-body.js';
import { encodeMarker } from './live/marker.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { routes } from '@accomplice/contract';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { ApplicationDatabase, openCommittedReader } from '@accomplice/store';
import { builtinDefinition, builtinKeys, groupId } from '@accomplice/views';
import { attentionLive } from './attention-live.js';
import { buildApp } from './app.js';
import { PublicationPermit } from './live/permit.js';
import { LiveProviders } from './live/providers.js';
import { LiveTransport } from './live/transport.js';
import { readSettings } from './settings.js';

test('a high-fan-out row is proved and grouped across turns without truncating values', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'view-fanout-'));
  const path = join(folder, 'views.sqlite');
  const writer = new ApplicationDatabase(path);
  const reader = openCommittedReader(path);
  const sourceId = 'fixture-source';
  const viewer = 'UFIXTURE';
  const address = 'a'.repeat(43);
  const itemId = 'r-' + address;
  const valueSize = 160;
  const bearer = Buffer.alloc(32, 31);
  const settings = readSettings({});
  const debug = vi.fn();
  const warn = vi.fn();
  // The real clock is exercised separately by the emitted populated fixture.
  // Force many turns between small primitives without a wall-time dependency.
  let cpu = 0;
  const transport = new LiveTransport(
    reader,
    new PublicationPermit(),
    new LiveProviders([attentionLive]),
    1000,
    { debug, warn },
    undefined,
    () => (cpu += 0.16),
  );
  const app = buildApp({
    settings,
    live: transport,
    now: Date.now,
    accessSecret: bearer,
    database: {
      async probe() {
        return true;
      },
      async list() {
        return { ok: true, value: [] };
      },
      async mutate() {
        throw new Error('Read-only fixture');
      },
    },
    lifecycle: { status: 'ready' },
    version: 'test',
    logger: { level: 'silent' },
  });
  const read = () =>
    app.inject({
      url: '/v1/views/local-all/snapshot',
      headers: {
        host: '127.0.0.1:' + settings.port,
        authorization: 'Bearer ' + bearer.toString('base64url'),
      },
    });
  try {
    writer.migrate();
    registerSourceChanges(writer);
    const jobs = new Jobs(writer);
    const properties = new Properties(writer, jobs);
    const records = new CommonRecords(writer, properties, jobs);
    const now = Date.now();
    const refs: { itemKind: string; itemId: string }[] = [];
    const groups: {
      id: string;
      label: string;
      count: number;
      items: { kind: string; id: string }[];
    }[] = [];
    writer.transaction((tx) => {
      const { db } = tx;
      writeSlackConnection(
        tx,
        sourceId,
        {
          slackUserId: viewer,
          slackUserDisplayName: null,
          workspaceId: 'TFIXTURE',
          workspaceName: 'Fixture',
          workspaceDomain: 'fixture',
          appId: 'AFIXTURE',
          grantedScopes: [],
        },
        now,
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(now), now);
      for (const key of builtinKeys) {
        const definition = builtinDefinition('local', key);
        const { id, ...saved } = definition;
        db.run(
          sql`INSERT INTO views VALUES (${id}, 'local', ${key}, ${JSON.stringify(
            key === 'all'
              ? { ...saved, rowProperties: ['places'], group: 'places' }
              : saved,
          )})`,
        );
        db.run(sql`INSERT INTO view_projection_state VALUES (${id}, 1, 0, 0)`);
      }
      db.run(
        sql`INSERT INTO view_membership VALUES ('local-all', 'conversation', ${itemId}, 0, 1)`,
      );
      db.run(
        sql`INSERT INTO conversation_projected_rows VALUES (${viewer}, ${address}, 1, '[]')`,
      );
      const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
      const denied = { sourceId, identifier: 'CDENIED' };
      records.access(
        tx,
        { place: denied, viewer, sourceVersion, visible: false },
        now,
      );
      for (let i = 0; i < valueSize; i++) {
        const place = { sourceId, identifier: 'C' + i };
        records.access(
          tx,
          { place, viewer, sourceVersion, visible: true },
          now,
        );
        const label = 'Place ' + String(i).padStart(3, '0');
        const location = records.place(
          tx,
          {
            ...place,
            type: 'channel',
            name: label,
            link: null,
            sourceVersion,
          },
          now,
          viewer,
        );
        const ref = { itemKind: 'source-place', itemId: location.id };
        refs.unshift(ref);
        groups.push({
          id: groupId('places', ['reference', ref.itemKind, ref.itemId]),
          label,
          count: 1,
          items: [{ kind: 'conversation', id: itemId }],
        });
        db.run(
          sql`INSERT INTO view_groups VALUES ('local-all', ${groups.at(-1)!.id}, ${i})`,
        );
        db.run(sql`INSERT INTO view_group_membership (view_id, group_id, item_kind, item_id, ordinal)
          VALUES ('local-all', ${groups.at(-1)!.id}, 'conversation', ${itemId}, 0)`);
        const messagePlace = i === valueSize - 1 ? place : denied;
        const offset = now + i * 1000;
        const time = (offset / 1000).toFixed(6);
        const { id } = records.message(
          tx,
          {
            sourceId,
            place: messagePlace,
            identifier: messagePlace.identifier + '/' + time,
            timestamp: time,
            sourceTime: offset,
            link: null,
            sourceVersion: { kind: 'original', observation: 1 },
            markup: {
              text:
                i === valueSize - 1
                  ? ' '.repeat(8192) + 'Accessible   title'
                  : 'Denied',
              links: [],
              mentions: [],
              references: [],
            },
          },
          now,
          viewer,
        );
        db.run(
          sql`INSERT INTO conversation_projected_members VALUES (${viewer}, ${id}, ${address}, ${i}, NULL)`,
        );
      }
      const propertyRef = 'property:conversation:' + itemId + ':places';
      db.run(sql`INSERT INTO property_values_shared (item_kind, item_id, property_name, state, value_json, value_version)
        VALUES ('conversation', ${itemId}, 'places', 'set', ${JSON.stringify(refs)}, 1)`);
      db.run(
        sql`INSERT INTO property_provenance VALUES ('shared', ${propertyRef}, 1, 'base', 'rule', '{"rule":"fixture"}', 0, ${refs.length + 1})`,
      );
      db.run(sql`INSERT INTO material_state (material_ref, current_version, accessible, content_version)
        VALUES (${propertyRef}, 1, 1, 1)`);
      for (const material of [
        'conversation-row:' + itemId,
        ...refs.map(({ itemId }) => 'source-place:' + itemId),
      ]) {
        db.run(
          sql`INSERT OR IGNORE INTO material_state (material_ref, current_version, accessible) VALUES (${material}, 1, 1)`,
        );
        db.run(
          sql`INSERT INTO supporting_material VALUES ('shared', ${propertyRef}, 1, 'base', ${material}, 'direct', 1, NULL, 0)`,
        );
      }
    });
    const response = await read();
    expect(response.statusCode).toBe(200);
    const snapshot = routes.getViewSnapshot.responses[200].schema.parse(
      response.json(),
    );
    expect(snapshot.items).toEqual([
      {
        itemRef: { kind: 'conversation', id: itemId },
        occurrenceId: itemId,
        unread: true,
        fields: { title: 'Accessible title' },
        properties: [
          { property: 'places', state: 'set', stale: false, value: refs },
        ],
      },
    ]);
    expect(snapshot.groups).toEqual(groups);
    expect(snapshot.directory?.views.at(-1)?.counts).toEqual({
      total: 1,
      unread: 1,
    });
    expect(debug).toHaveBeenCalledWith(
      expect.objectContaining({ turns: expect.any(Number), restarts: 0 }),
      expect.any(String),
    );
    expect(debug.mock.calls[0]?.[0].turns).toBeGreaterThan(10);

    writer.transaction(({ db }) =>
      db.run(sql`UPDATE view_group_membership SET ordinal = 1
      WHERE group_id = ${groups[0]!.id}`),
    );
    expect((await read()).statusCode).toBe(503);
    writer.transaction(({ db }) =>
      db.run(sql`UPDATE view_group_membership SET ordinal = 0
      WHERE group_id = ${groups[0]!.id}`),
    );

    // Model the #100 seam: a committed placement is gone but Views still has
    // its old settled membership. No fenced payload may be published.
    writer.transaction(({ db }) =>
      db.run(
        sql`DELETE FROM conversation_projected_rows WHERE address = ${address}`,
      ),
    );
    const unsafe = await read();
    expect(unsafe.statusCode).toBe(503);
    expect(unsafe.json().error.code).toBe('storage_unavailable');
    expect(warn).toHaveBeenLastCalledWith(
      { code: 'snapshot_unsafe_projection' },
      expect.any(String),
    );

    writer.transaction(({ db }) =>
      db.run(sql`DELETE FROM view_membership WHERE view_id = 'local-all'`),
    );
    writer.transaction(({ db }) =>
      db.run(sql`DELETE FROM view_groups WHERE view_id = 'local-all'`),
    );
    const reconciled = await read();
    expect(reconciled.statusCode).toBe(200);
    expect(reconciled.json().items).toEqual([]);
    expect(reconciled.json().groups).toEqual([]);

    writer.transaction(({ db }) =>
      db.run(sql`INSERT INTO slack_history_run
      (id, source_id, from_ms, to_ms, depth, phase, window_ms, window_to_ms, discovery_complete)
      VALUES ('fixture', ${sourceId}, 0, 1, 0, 'history', 1, 1, 1)`),
    );
    const importing = await read();
    expect(importing.json().error.code).toBe('view_catching_up');
  } finally {
    transport.closeStreams();
    await app.close();
    reader.close();
    writer.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('preview resolves all 240 chronological slots within normal admission and retries a same-head pair edit', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'reference-preview-'));
  const path = join(folder, 'preview.sqlite');
  const writer = new ApplicationDatabase(path);
  let changeBeforeAdmission = false;
  const debug = vi.fn();
  const warn = vi.fn();
  const settings = readSettings({});
  const bearer = Buffer.alloc(32, 31);
  writer.migrate();
  referenceFixture(writer);
  writer.transaction((tx) => addMessage(tx, 0, repeatedBody));
  const reader = openCommittedReader(path);
  const originalHead = writer.changeLog.head();
  const transport = new LiveTransport(
    reader,
    new PublicationPermit(),
    new LiveProviders([attentionLive]),
    1000,
    { debug, warn },
    undefined,
    undefined,
    {
      trace() {},
      afterPrepare: () => {
        if (!changeBeforeAdmission) return;
        changeBeforeAdmission = false;
        writer.transaction(({ db }) => {
          db.run(
            sql`UPDATE source_message_bodies SET markdown = 'Edited ' || markdown WHERE message_id = 'message-239'`,
          );
        });
        expect(writer.changeLog.head()).toBe(originalHead);
      },
    },
  );
  const app = buildApp({
    settings,
    live: transport,
    now: Date.now,
    accessSecret: bearer,
    database: {
      async probe() {
        return true;
      },
      async list() {
        return { ok: true, value: [] };
      },
      async mutate() {
        throw new Error('Read-only fixture');
      },
    },
    lifecycle: { status: 'ready' },
    version: 'test',
    logger: { level: 'silent' },
  });
  try {
    const request = () =>
      app.inject({
        url: '/v1/items/' + itemId + '/preview?view=local-all',
        headers: {
          host: '127.0.0.1:' + settings.port,
          authorization: 'Bearer ' + bearer.toString('base64url'),
        },
      });
    const single = await request();
    expect(single.statusCode).toBe(200);
    expect(single.json().messages).toHaveLength(1);
    writer.transaction((tx) => {
      for (let i = 1; i < 240; i++) addMessage(tx, i, repeatedBody);
      addMessage(tx, 240, 'denied place', { place: 'CDENIED' });
      addMessage(tx, 241, 'deleted', { deleted: true });
      addMessage(tx, 242, 'source original missing', { missing: true });
    });
    const normal = await request();
    expect(normal.statusCode).toBe(200);
    expect(normal.json().messages).toHaveLength(240);
    const [oneSample, fullSample] = debug.mock.calls.map(([sample]) => sample);
    expect(fullSample).toMatchObject({
      code: 'preview_admitted',
      entries: 240,
      placeholders: 0,
      referenceSql: oneSample.referenceSql,
      referenceBatches: oneSample.referenceBatches,
    });
    changeBeforeAdmission = true;
    const response = await request();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const { messages } = routes.getItemPreview.responses[200].schema.parse(
      response.json(),
    );
    expect(messages).toHaveLength(240);
    for (const [i, message] of messages.entries()) {
      expect(message).toMatchObject({
        id: 'message-' + i,
        at: fixtureNow + i * 1000,
        text: (i === 239 ? 'Edited ' : '') + 'Ask @Alex in #rollout :shipit:',
        author: 'Alex',
        resolvedMarkdown: expect.stringContaining(
          'accomplice://places/place-reference',
        ),
      });
    }
    expect(debug).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'preview_admitted', restarts: 1 }),
      expect.any(String),
    );
    expect(warn).not.toHaveBeenCalled();
    if (process.env['ACCOMPLICE_MEASURE_PREVIEW'])
      console.log({
        oneSample,
        fullSample,
        retry: debug.mock.calls.at(-1)?.[0],
      });
  } finally {
    transport.closeStreams();
    await app.close();
    reader.close();
    writer.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('cutoff retains all slots, gives recent bodies priority, and preserves empty and missing pairs', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    referenceFixture(writer);
    const long =
      'Hello π '.repeat(100) +
      '[private label](accomplice://accounts/' +
      'x'.repeat(8200) +
      ')';
    writer.transaction((tx) => {
      addMessage(tx, 0, null);
      addMessage(tx, 1, '');
      for (let i = 2; i < 70; i++) addMessage(tx, i, repeatedBody);
      addMessage(tx, 70, long);
    });
    const render = (cutoff: number) =>
      writer.read((db) => {
        const body = new RestBody();
        let steps = 0;
        const plan = prepareConversationRead(
          () => db,
          body,
          'local-all',
          encodeMarker('fixture', 0),
          false,
          itemId,
          () => steps >= cutoff,
        );
        while (!plan.steps.next().done) steps++;
        const assembly = body.assemble();
        for (;;) {
          const block = assembly.next();
          if (block.done)
            return routes.getItemPreview.responses[200].schema.parse(
              JSON.parse(block.value.toString()),
            );
        }
      });
    const complete = render(Infinity);
    expect(complete.messages[70]!.text).toMatch(
      /^Hello π .*Message shortened\.$/,
    );
    expect(complete.messages[70]!.resolvedMarkdown).not.toMatch(
      /private label|accomplice:/,
    );
    const partial = render(340);
    expect(partial.messages.map(({ id, at }) => ({ id, at }))).toEqual(
      complete.messages.map(({ id, at }) => ({ id, at })),
    );
    expect(partial.messages[0]).toMatchObject({
      text: 'Message unavailable until reimport.',
      author: null,
      resolvedMarkdown: null,
    });
    expect(partial.messages[1]).toMatchObject({
      text: '',
      resolvedMarkdown: '',
    });
    expect(partial.messages[2]).toMatchObject({
      text: 'Message not shown in this preview.',
      resolvedMarkdown: null,
    });
    expect(partial.messages[70]?.resolvedMarkdown).toContain(
      'Message shortened.',
    );
    expect(partial.messages[69]?.text).toBe('Ask @Alex in #rollout :shipit:');
  } finally {
    writer.close();
  }
});
