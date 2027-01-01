import {
  referenceFixture,
  addMessage,
  address,
  itemId,
  repeatedBody,
  now as fixtureNow,
  sourceId as fixtureSource,
  viewer as fixtureViewer,
} from './reference-resolution.test-support.js';
import { prepareConversationRead } from './view-rest.js';
import { RestBody } from './live/rest-body.js';
import { encodeMarker } from './live/marker.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { expect, test, vi } from 'vitest';
import { routes } from '@accomplice/contract';
import * as conversations from '@accomplice/conversations';
import { Jobs } from '@accomplice/jobs';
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
  openCommittedReader,
  readLogHead,
} from '@accomplice/store';
import { builtinDefinition, builtinKeys, groupId } from '@accomplice/views';
import { attentionLive } from './attention-live.js';
import { buildApp } from './app.js';
import { PublicationPermit } from './live/permit.js';
import { LiveProviders } from './live/providers.js';
import { LiveTransport } from './live/transport.js';
import { readSettings } from './settings.js';

function restRow(writer: ApplicationDatabase) {
  return writer.read((db) => {
    const body = new RestBody();
    const { databaseId, head } = readLogHead(db);
    const plan = prepareConversationRead(
      () => db,
      body,
      'local-all',
      encodeMarker(databaseId, head),
      false,
    );
    while (!plan.steps.next().done) {
      /* Drive the bounded REST read. */
    }
    const assembly = body.assemble();
    for (;;) {
      const result = assembly.next();
      if (result.done)
        return routes.getViewSnapshot.responses[200].schema.parse(
          JSON.parse(result.value.toString()),
        ).items[0]!;
    }
  });
}

test('live, REST and preview share the first readable normalized wording, independent of Summary', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    referenceFixture(writer);
    writer.transaction((tx) => {
      addMessage(tx, 0, 'Missing original', { missing: true });
      addMessage(tx, 1, 'Denied original', { place: 'CDENIED' });
      addMessage(tx, 2, 'Deleted original', { deleted: true });
      addMessage(tx, 3, 'Temporary body');
      addMessage(tx, 4, 'Later body must not replace an empty first pair');
      tx.db.run(
        sql`UPDATE source_places SET type = 'dm', name = NULL, dm_peer = 'UALEX' WHERE id = 'place-room'`,
      );
    });
    const cases = [
      [
        '[old](accomplice://accounts/account-alex) can you review?',
        '@Alex can you review?',
      ],
      ['Ask in [old](accomplice://places/place-reference)', 'Ask in #rollout'],
      [
        '[Budget draft](https://example.test/budget?token=secret)',
        'Budget draft',
      ],
      ['https://example.test/budget?token=secret', 'example.test'],
      ['Run \x60check()\x60', 'Run check()'],
      [
        '\x60\x60\x60\nsecret\n\x60\x60\x60\nPlease review the output',
        'Please review the output',
      ],
      ['    secret only', 'Code'],
      ['[budget.pdf](https://example.test/file?token=secret)', 'budget.pdf'],
      ['![Release chart](https://example.test/chart)', 'Release chart'],
      ['![](https://example.test/chart)', 'Image'],
      ['👩🏽‍💻', '👩🏽‍💻'],
      ['![:shipit:](accomplice://emoji/emoji-id)', ':shipit:'],
      ['![bad](accomplice://emoji/emoji-id)', ':emoji:'],
      ['> Review on Friday', 'Review on Friday'],
      ['- Review draft\n- Send notes', 'Review draft · Send notes'],
      [
        'Name | Status\n--- | ---\nRobin | Ready',
        'Name · Status · Robin · Ready',
      ],
      [
        'راجع الميزانية [old](accomplice://accounts/account-alex)',
        'راجع الميزانية @Alex',
      ],
      ['[raw](accomplice://conversations/hidden)', 'conversation'],
      ['', 'Conversation'],
    ];
    for (const [markdown, title] of cases) {
      writer.transaction(({ db }) =>
        db.run(
          sql`UPDATE source_message_bodies SET markdown = ${markdown} WHERE message_id = 'message-3'`,
        ),
      );
      const live = writer.read(
        (db) =>
          attentionLive
            .read(db, () => {})
            .view('local-all')
            .snapshot()[0],
      );
      const row = restRow(writer);
      expect(live?.fields).toEqual(row.fields);
      expect(row.fields).toMatchObject({ title, placeLabel: 'Alex' });
      expect(
        row.properties?.some((record) => record.property === 'summary'),
      ).toBe(false);
      expect(renderPreview(writer).body).toMatchObject({
        title,
        place: 'Alex',
      });
    }
    writer.transaction(({ db }) =>
      db.run(
        sql`DELETE FROM source_message_bodies WHERE message_id = 'message-3'`,
      ),
    );
    expect(restRow(writer).fields).toMatchObject({
      title: 'Conversation',
      placeLabel: 'Alex',
    });
    writer.transaction(({ db }) =>
      db.run(sql`UPDATE source_messages SET original_missing = 1`),
    );
    expect(restRow(writer).fields).toMatchObject({
      title: 'Conversation',
      placeLabel: 'Alex',
    });
    expect(renderPreview(writer).body).toMatchObject({
      title: 'Conversation',
      place: 'Alex',
      messages: [],
    });
  } finally {
    writer.close();
  }
});

test('a generated State pin uses plain wording, not serialized Markdown', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    referenceFixture(writer);
    const key = 'property:conversation:' + itemId + ':state';
    const row = conversations.rowMaterial(itemId);
    const state = JSON.stringify('The release_notes are **ready**.');
    writer.transaction((tx) => {
      addMessage(tx, 0, 'Synthetic discussion');
      tx.db
        .run(sql`INSERT INTO property_values_shared (item_kind, item_id, property_name, state, value_json, value_version)
        VALUES ('conversation', ${itemId}, 'state', 'set', ${state}, 1)`);
      tx.db
        .run(sql`INSERT INTO property_provenance VALUES ('shared', ${key}, 1, 'base', 'model',
        '{"task":"conversation-properties","provider":"fixture","model":"fixture","profileId":"fixture","profileRevision":1}', 0, 2)`);
      tx.db
        .run(sql`INSERT INTO material_state (material_ref, current_version, accessible, content_version)
        VALUES (${key}, 1, 1, 1), (${row}, 1, 1, NULL), ('source-message:message-0', 1, 1, NULL)`);
      tx.db.run(sql`INSERT INTO supporting_material VALUES
        ('shared', ${key}, 1, 'base', ${row}, 'direct', 1, NULL, 0),
        ('shared', ${key}, 1, 'base', 'source-message:message-0', 'direct', 1, NULL, 0)`);
    });
    expect(
      renderPreview(writer).body.pins.find(
        ({ property }) => property === 'state',
      ),
    ).toMatchObject({ state: 'set', value: 'The release_notes are ready.' });
  } finally {
    writer.close();
  }
});

test('a configured pending Summary keeps its state and carries only additional wording', () => {
  const writer = new ApplicationDatabase(':memory:');
  const source =
    'Please review the launch budget with the finance team before the planning meeting on Friday morning. Send comments in the draft.';
  try {
    writer.migrate();
    referenceFixture(writer);
    writer.transaction((tx) => {
      addMessage(tx, 0, source);
      tx.db
        .run(sql`INSERT INTO material_state (material_ref, current_version, accessible)
        VALUES (${conversations.rowMaterial(itemId)}, 1, 1)`);
      tx.db.run(
        sql`UPDATE views SET definition_json = json_set(definition_json, '$.rowProperties', json('["summary","state"]'), '$.pinnedPreviewProperties', json('["summary"]')) WHERE id = 'local-all'`,
      );
    });
    const row = restRow(writer);
    expect(row.fields.title).toBe(
      'Please review the launch budget with the finance team before the planning meeting on Friday morning…',
    );
    const summary = {
      property: 'summary',
      state: 'pending',
      fallbackText: source,
    };
    expect(row.properties?.[0]).toEqual(summary);
    expect(renderPreview(writer).body.pins).toEqual([summary]);
    writer.transaction(({ db }) =>
      db.run(sql`UPDATE source_message_bodies SET markdown = 'Review Friday?'`),
    );
    expect(restRow(writer).properties?.[0]).toEqual({
      state: 'pending',
      property: 'summary',
    });
  } finally {
    writer.close();
  }
});

test('preview projects only current ask and Why proofs, with descriptions selected by ID and format', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    const { properties } = referenceFixture(writer);
    const row = conversations.rowMaterial(itemId);
    const why = 'synthetic:why';
    const description = 'synthetic:description';
    const ids = [
      'a01fd3be-3d63-4d2b-8f4d-87bdcfdd50cb',
      'e1a78c10-4977-4191-a309-234d31997403',
      '8c272df3-0880-448f-a6d8-7f0aadfd14f8',
    ];
    properties.registerItemKind('conversation', ({ itemId }) =>
      conversations.rowMaterial(itemId),
    );
    properties.defineProperty({
      itemKind: 'conversation',
      name: 'asks',
      kind: 'structured',
      scope: 'personal',
      origin: 'model',
      schema: z.strictObject({
        ids: z.array(z.uuid()),
        headlineAskId: z.uuid(),
      }),
      viewOperations: false,
    });
    const slot = properties.registerAsksProjection(() => false);
    const detail = {
      state: 'stale',
      itemId,
      attention: 'input',
      importance: 'medium',
      headline: 'Check the rollout plan',
      topAsk: {
        status: 'outstanding',
        id: ids[0],
        kind: 'decision',
        since: 1,
        asker: {
          itemKind: 'participant',
          itemId: '00000000-0000-4000-8000-000000000001',
        },
        text: 'Unprojected wording',
        restored: false,
        mergeOrigin: false,
      },
      scopeVersion: 's'.repeat(43),
      checking: false,
      activeChoice: null,
      suppressed: false,
      breakthrough: null,
      partsMarkedEarlier: null,
      lastOpenedAt: null,
      why: {
        matches: [],
        corrections: null,
        checking: false,
        model: [],
        choice: null,
        importanceMatches: null,
      },
    };
    writer.transaction((tx) => {
      addMessage(tx, 0, 'Synthetic discussion');
      for (const material of [row, why, description])
        tx.db.run(
          sql`INSERT INTO material_state (material_ref, current_version, accessible) VALUES (${material}, 1, 1)`,
        );
      tx.db.run(
        sql`UPDATE source_accounts SET handle = 'alex' WHERE identifier = 'UALEX'`,
      );
      tx.db.run(
        sql`UPDATE views SET definition_json = json_set(definition_json, '$.pinnedPreviewProperties', json('["topAsk","state"]')) WHERE id = 'local-all'`,
      );
      tx.db
        .run(sql`INSERT INTO attention_ask_row_state (viewer_id, row_item_id, address)
        VALUES (${fixtureViewer}, ${itemId}, ${address})`);
    });
    const { body: waiting } = renderPreview(writer);
    expect(waiting.asks).toEqual({
      state: 'pending',
      stale: false,
      checking: false,
    });
    expect(waiting.pins).toContainEqual({
      property: 'topAsk',
      state: 'pending',
    });
    expect(
      waiting.pins.some(({ property }) => property === 'whyHeadline'),
    ).toBe(false);
    writer.transaction((tx) => {
      const evidence = (materialRef: string) => ({
        materialRef,
        observedVersion: 1,
        accessEpoch: 0,
      });
      const inputs = {
        task: 'asks' as const,
        routingKey: 'attention' as const,
        provider: 'fixture',
        model: 'fixture',
        profileId: 'fixture',
        profileRevision: 1,
        promptVersion: 1,
        messagesRead: [],
      };
      slot.publish(
        tx,
        itemId,
        { asks: { state: 'set', value: { ids, headlineAskId: ids[0]! } } },
        inputs,
        [evidence(row)],
        1,
        true,
      );
      tx.db.run(
        sql`UPDATE attention_ask_row_state SET accepted_revision = 1 WHERE row_item_id = ${itemId}`,
      );
      tx.db
        .run(sql`INSERT INTO attention_effective (viewer_id, source_binding, item_id, revision, route_generation, eligible_ask_ids, attention, detail, support)
        VALUES (${fixtureViewer}, ${fixtureSource}, ${itemId}, 1, 0, '[]', 'input', ${JSON.stringify(detail)}, ${JSON.stringify([evidence(why)])})`);
      for (const [i, id] of ids.entries()) {
        const text =
          i === 2
            ? '**Review** with <@UALEX|Not their name>, @alex and <@UOTHER|Do not show>.'
            : '**Review** with [untrusted](accomplice://accounts/account-alex).';
        tx.db
          .run(sql`INSERT INTO attention_asks (viewer_id, ask_id, row_item_id, conversation_id, kind, asker, since, first_arrival, text,
          introduction_kind, introduction_id, status, rank, row_revision, restored, merge_origin, description_format)
          VALUES (${fixtureViewer}, ${id}, ${itemId}, ${address}, 'decision', '00000000-0000-4000-8000-000000000001', 1, 1, ${text}, 'message', 'message-0',
          'outstanding', ${i}, 1, 0, 0, ${i === 2 ? 'future-format' : 'normalized-v1'})`);
        tx.db
          .run(sql`INSERT INTO attention_ask_support (viewer_id, ask_id, owner_ordinal, material_ref, role, observed_version, access_epoch)
          VALUES (${fixtureViewer}, ${id}, 0, ${description}, 'supporting', 1, 0)`);
      }
    });
    const { body: ready } = renderPreview(writer);
    expect(ready.asks).toMatchObject({
      state: 'set',
      stale: true,
      headlineAskId: ids[0],
      value: [
        { id: ids[0], text: 'Review with @Alex.' },
        { id: ids[1], text: 'Review with @Alex.' },
        { id: ids[2], text: '**Review** with Alex, Alex and someone.' },
      ],
    });
    expect(ready.pins).toEqual(
      expect.arrayContaining([
        {
          property: 'topAsk',
          state: 'set',
          stale: true,
          value: 'Review with @Alex.',
        },
        {
          property: 'whyHeadline',
          state: 'set',
          stale: true,
          value: detail.headline,
        },
      ]),
    );
    expect(ready.attention?.topAsk?.text).toBe('Review with @Alex.');
    writer.transaction(({ db }) =>
      db.run(
        sql`UPDATE material_state SET accessible = 0, access_epoch = 1 WHERE material_ref = ${why}`,
      ),
    );
    const whyDenied = renderPreview(writer).body;
    expect(whyDenied.asks).toEqual(ready.asks);
    expect(whyDenied.attention).toBeNull();
    expect(
      whyDenied.pins.some(({ property }) => property === 'whyHeadline'),
    ).toBe(false);
    writer.transaction(({ db }) => {
      db.run(
        sql`UPDATE material_state SET accessible = 1, access_epoch = 0 WHERE material_ref = ${why}`,
      );
      db.run(
        sql`UPDATE material_state SET accessible = 0, access_epoch = 1 WHERE material_ref = ${description}`,
      );
    });
    const asksDenied = renderPreview(writer).body;
    expect(asksDenied.asks).toBeNull();
    expect(asksDenied.attention?.topAsk).toBeNull();
    expect(asksDenied.pins.some(({ property }) => property === 'topAsk')).toBe(
      false,
    );
    expect(asksDenied.pins).toContainEqual({
      property: 'whyHeadline',
      state: 'set',
      stale: true,
      value: detail.headline,
    });
  } finally {
    writer.close();
  }
});

test('implicit Places names are ordered, distinct and counted only after admission', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    referenceFixture(writer);
    writer.transaction((tx) => {
      addMessage(tx, 0, 'Synthetic discussion');
      const ids = [
        'place-room',
        'place-room',
        'place-reference',
        'place-second',
        'place-third',
      ];
      const key = 'property:conversation:' + itemId + ':places';
      const refs = ids.map((itemId) => ({ itemKind: 'source-place', itemId }));
      const proof = [
        conversations.rowMaterial(itemId),
        ...new Set(ids.map((id) => 'source-place:' + id)),
      ];
      tx.db
        .run(sql`INSERT INTO property_values_shared (item_kind, item_id, property_name, state, value_json, value_version)
        VALUES ('conversation', ${itemId}, 'places', 'set', ${JSON.stringify(refs)}, 1)`);
      tx.db.run(sql`INSERT INTO property_provenance
        VALUES ('shared', ${key}, 1, 'base', 'rule', '{"rule":"fixture"}', 0, ${proof.length})`);
      tx.db
        .run(sql`INSERT INTO material_state (material_ref, current_version, accessible, content_version)
        VALUES (${key}, 1, 1, 1)`);
      for (const material of proof) {
        tx.db
          .run(sql`INSERT INTO material_state (material_ref, current_version, accessible)
          VALUES (${material}, 1, 1)`);
        tx.db.run(
          sql`INSERT INTO supporting_material VALUES ('shared', ${key}, 1, 'base', ${material}, 'direct', 1, NULL, 0)`,
        );
      }
      tx.db.run(
        sql`UPDATE source_place_access SET visible = 0 WHERE place = 'CREFERENCE'`,
      );
    });
    const { body } = renderPreview(writer);
    expect(body.pins).toContainEqual({
      property: 'places',
      state: 'set',
      stale: false,
      value: null,
      displayLabels: { names: ['#room', '#second'], more: 1 },
    });
    expect(JSON.stringify(body.pins)).not.toMatch(
      /rollout|place-room|place-reference/,
    );
  } finally {
    writer.close();
  }
});

test('REST replacement rows present only the admitted reconstructed cohort', () => {
  const writer = new ApplicationDatabase(':memory:');
  const replacement = 'b'.repeat(43);
  // Leave the historical proof algorithm to its own fixture. Inject only
  // its result; the real replacement branch must read and format the inputs.
  const restore = vi
    .spyOn(conversations, 'resolveBrowseCohorts')
    .mockImplementation(function* () {
      yield;
      return new Map([
        [
          itemId.slice(2),
          [{ address: replacement, members: ['message-1', 'message-2'] }],
        ],
      ]);
    });
  try {
    writer.migrate();
    referenceFixture(writer);
    const source =
      'Review the release notes. '.repeat(4) +
      '[old](accomplice://accounts/account-alex) checks the draft';
    writer.transaction((tx) => {
      addMessage(tx, 0, 'The displaced row must not be reused');
      addMessage(tx, 1, 'Unavailable original', {
        missing: true,
        place: 'CSECOND',
      });
      addMessage(tx, 2, source);
      tx.db.run(
        sql`UPDATE source_places SET type = 'dm', name = NULL, dm_peer = 'UALEX' WHERE id = 'place-room'`,
      );
      tx.db.run(
        sql`UPDATE views SET definition_json = json_set(definition_json, '$.rowProperties', json('["summary"]')) WHERE id = 'local-all'`,
      );
    });
    const row = restRow(writer);
    expect(row.itemRef.id).toBe('r-' + replacement);
    expect(row.fields).toMatchObject({
      title: expect.stringMatching(/^Review the release notes\..+…$/),
      placeLabel: 'Alex',
    });
    expect(row.properties).toEqual([
      {
        property: 'summary',
        state: 'pending',
        fallbackText:
          'Review the release notes. '.repeat(4) + '@Alex checks the draft',
      },
    ]);
  } finally {
    restore.mockRestore();
    writer.close();
  }
});

test('DM labels use proved peers and exact, unambiguous source handles; titles stay distinct', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    referenceFixture(writer);
    writer.transaction((tx) => {
      addMessage(tx, 0, 'Review the budget');
      addMessage(tx, 1, 'Second turn message');
      tx.db.run(sql`UPDATE source_places SET type = 'group-dm',
        name = 'mpdm-alex--other--juno--theo--owner-1' WHERE id = 'place-room'`);
      tx.db.run(sql`UPDATE source_accounts SET handle = CASE identifier
        WHEN 'UALEX' THEN 'alex' WHEN 'UOTHER' THEN 'other' ELSE 'denied' END`);
      tx.db
        .run(sql`INSERT INTO source_accounts (id, source_id, identifier, source_version, material_version, kind, name, handle)
        VALUES ('juno', ${fixtureSource}, 'UJUNO', '{}', 1, 'human', 'Juno', 'juno'),
          ('theo', ${fixtureSource}, 'UTHEO', '{}', 1, 'human', 'Theo', 'theo'),
          ('owner', ${fixtureSource}, ${fixtureViewer}, '{}', 1, 'human', 'Viewer', 'owner')`);
    });
    expect(restRow(writer).fields).toMatchObject({
      title: 'Review the budget',
      placeLabel: 'Alex, Other +2',
    });
    const first = renderPreview(writer).body;
    expect(first.place).toBe('Alex, Other +2');
    expect(first.messages.map(({ placeKey }) => placeKey)).toEqual([
      'place-room',
      'place-room',
    ]);
    writer.transaction(({ db }) => {
      db.run(
        sql`UPDATE source_accounts SET handle = 'other' WHERE id = 'account-unnamed'`,
      );
      db.run(sql`INSERT INTO source_account_access (account_id, viewer, visible, source_version)
        VALUES ('account-unnamed', ${fixtureViewer}, 0, '{}'), ('theo', ${fixtureViewer}, 0, '{}')`);
    });
    expect(restRow(writer).fields.placeLabel).toBe('Alex, Juno');
    writer.transaction(({ db }) =>
      db.run(
        sql`UPDATE source_places SET name = 'not-a-machine-name' WHERE id = 'place-room'`,
      ),
    );
    expect(restRow(writer).fields.placeLabel).toBe('Direct message');
    writer.transaction(({ db }) => {
      db.run(
        sql`UPDATE source_places SET type = 'dm', name = NULL, dm_peer = ${fixtureViewer} WHERE id = 'place-room'`,
      );
      db.run(
        sql`UPDATE source_message_bodies SET markdown = 'Pick a lunch spot' WHERE message_id = 'message-0'`,
      );
    });
    expect(restRow(writer).fields).toMatchObject({
      title: 'Pick a lunch spot',
      placeLabel: 'Note to self',
    });
  } finally {
    writer.close();
  }
});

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
          label: '#' + label,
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
        if (i === valueSize - 1)
          db.run(
            sql`INSERT INTO source_message_bodies VALUES (${id}, 'Accessible   title', '{}')`,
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
          {
            property: 'places',
            state: 'set',
            stale: false,
            value: refs,
            displayLabels: { names: ['#Place 159', '#Place 158'], more: 158 },
          },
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

test.each([
  'all-importing',
  'all-import-starts',
  'directory-prefix-import-starts',
  'access-while-parked',
  'same-head-access-at-admission',
  'snapshot',
  'preview',
  'emoji',
] as const)('guarded REST wait: %s', async (scenario) => {
  const folder = mkdtempSync(join(tmpdir(), 'view-rest-wait-'));
  const path = join(folder, 'views.sqlite');
  const writer = new ApplicationDatabase(path);
  writer.migrate();
  referenceFixture(writer);
  writer.transaction((tx) => {
    addMessage(tx, 0, 'Fresh synthetic message');
    tx.db.run(
      sql`UPDATE view_projection_state SET input_revision = input_revision + 1`,
    );
  });
  const reader = openCommittedReader(path);
  const settings = readSettings({});
  const bearer = Buffer.alloc(32, 31);
  const waiting = Promise.withResolvers<void>();
  const startImport = () =>
    writer.transaction(({ db }) =>
      db.run(sql`INSERT INTO slack_history_run
      (id, source_id, from_ms, to_ms, depth, phase, window_ms, window_to_ms, discovery_complete)
      VALUES ('fixture', ${fixtureSource}, 0, 1, 0, 'history', 1, 1, 1)`),
    );
  const settle = () =>
    writer.transaction(({ db }) =>
      db.run(
        sql`UPDATE view_projection_state SET applied_revision = input_revision`,
      ),
    );
  const closeAccess = () =>
    writer.transaction(({ db }) =>
      db.run(sql`INSERT INTO slack_live_state (source_id, binding, held)
      VALUES (${fixtureSource}, 'fixture', 1)`),
    );
  const debug = vi.fn();
  const transport = new LiveTransport(
    reader,
    new PublicationPermit(),
    new LiveProviders([
      {
        ...attentionLive,
        ...(scenario === 'directory-prefix-import-starts' && {
          restHandoff: (db) => ({
            databaseId: readLogHead(db).databaseId,
            publication: 'p-1',
            state: 'pending',
          }),
        }),
      },
    ]),
    1000,
    { debug, warn: vi.fn() },
    undefined,
    () => 0,
    {
      trace(event, reply) {
        if (event.kind === 'waiting') {
          expect(reply.raw.headersSent).toBe(false);
          waiting.resolve();
        }
      },
      afterPrepare() {
        if (scenario !== 'same-head-access-at-admission') return;
        const head = writer.read(readLogHead);
        closeAccess();
        expect(writer.read(readLogHead)).toEqual(head);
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
  const request = (url: string, emoji = false) =>
    app.inject({
      url,
      headers: {
        host: '127.0.0.1:' + settings.port,
        authorization: 'Bearer ' + bearer.toString('base64url'),
      },
      ...(emoji && {
        method: 'POST' as const,
        payload: {
          entries: [
            { messageId: 'message-0', emojiId: 'fixture-emoji', version: 1 },
          ],
        },
      }),
    });
  const all = '/v1/views/local-all/snapshot';
  const preview = '/v1/items/' + itemId + '/preview';
  try {
    if (scenario === 'all-importing') {
      startImport();
      const response = await request(all);
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('view_catching_up');
      expect(debug).not.toHaveBeenCalled();
      settle();
      const current = await request(all);
      expect(current.statusCode, current.body).toBe(200);
      expect(current.json()).toMatchObject({ catchingUp: true, count: 1 });
      return;
    }

    const response =
      scenario === 'snapshot' || scenario === 'all-import-starts'
        ? request(all)
        : scenario === 'preview'
          ? request(preview + '?view=local-all')
          : scenario === 'emoji'
            ? request(preview + '/emoji?view=local-all', true)
            : request('/v1/views');
    expect(await Promise.race([waiting.promise, response])).toBeUndefined();

    if (
      scenario === 'all-import-starts' ||
      scenario === 'directory-prefix-import-starts'
    )
      startImport();
    if (scenario === 'access-while-parked') closeAccess();
    transport.wake();
    if (scenario === 'directory-prefix-import-starts') {
      expect(debug).toHaveBeenCalledWith(
        { code: 'view_handoff_wait', route: 'directory' },
        expect.any(String),
      );
      // Keep the views behind until a probe observes the active import.
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (
      scenario !== 'all-import-starts' &&
      scenario !== 'access-while-parked'
    ) {
      settle();
      transport.wake();
    }
    const result = await response;
    if (scenario === 'all-import-starts') {
      expect(result.statusCode).toBe(409);
      expect(result.json().error.code).toBe('view_catching_up');
    } else if (
      scenario === 'access-while-parked' ||
      scenario === 'same-head-access-at-admission'
    ) {
      expect(result.statusCode).toBe(503);
      expect(result.json().error.code).toBe('storage_unavailable');
    } else {
      expect(result.statusCode, result.body).toBe(200);
      if (scenario === 'snapshot')
        expect(result.json()).toMatchObject({ count: 1 });
      if (scenario === 'preview')
        expect(result.json()).toMatchObject({
          title: 'Fresh synthetic message',
        });
      if (scenario === 'emoji') expect(result.json()).toEqual({ pictures: [] });
      if (scenario === 'directory-prefix-import-starts')
        expect(result.json().views).toContainEqual(
          expect.objectContaining({
            key: 'all',
            counts: { unread: 1, total: 1 },
          }),
        );
    }
  } finally {
    transport.closeStreams();
    await app.close();
    reader.close();
    writer.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test.each(['account', 'dm'] as const)(
  'preview retries when %s access is revoked after preparation',
  async (lost) => {
    const folder = mkdtempSync(join(tmpdir(), 'readable-preview-withdrawal-'));
    const path = join(folder, 'preview.sqlite');
    const writer = new ApplicationDatabase(path);
    writer.migrate();
    const { records } = referenceFixture(writer);
    writer.transaction((tx) => {
      tx.db
        .run(sql`UPDATE source_places SET type = 'dm', name = NULL, dm_peer = 'UALEX'
        WHERE id = 'place-room'`);
      tx.db
        .run(sql`UPDATE source_place_access SET source_version = '{"kind":"snapshot","sequence":1}'
        WHERE place = 'CROOM'`);
      addMessage(
        tx,
        0,
        '[stale](accomplice://accounts/account-alex) reads the draft',
      );
      addMessage(tx, 1, 'Retained channel message', { place: 'CSECOND' });
    });
    const reader = openCommittedReader(path);
    const debug = vi.fn();
    let revoke = false;
    const transport = new LiveTransport(
      reader,
      new PublicationPermit(),
      new LiveProviders([attentionLive]),
      1000,
      { debug, warn: vi.fn() },
      undefined,
      undefined,
      {
        trace() {},
        afterPrepare() {
          if (!revoke) return;
          revoke = false;
          const version = { kind: 'snapshot', sequence: 2 } as const;
          writer.transaction((tx) => {
            if (lost === 'account')
              records.accountAccess(
                tx,
                'account-alex',
                fixtureViewer,
                false,
                version,
              );
            else
              records.access(
                tx,
                {
                  place: { sourceId: fixtureSource, identifier: 'CROOM' },
                  viewer: fixtureViewer,
                  visible: false,
                  sourceVersion: version,
                },
                fixtureNow,
              );
          });
        },
      },
    );
    const settings = readSettings({});
    const bearer = Buffer.alloc(32, 31);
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
    const request = () =>
      app.inject({
        url: '/v1/items/' + itemId + '/preview?view=local-all',
        headers: {
          host: '127.0.0.1:' + settings.port,
          authorization: 'Bearer ' + bearer.toString('base64url'),
        },
      });
    try {
      const original = await request();
      expect(original.statusCode, original.body).toBe(200);
      expect(original.json()).toMatchObject({
        title: '@Alex reads the draft',
        place: 'Alex',
      });
      revoke = true;
      const response = await request();
      expect(response.statusCode, response.body).toBe(200);
      const body = routes.getItemPreview.responses[200].schema.parse(
        response.json(),
      );
      if (lost === 'account') {
        expect(body.title).toBe('@someone reads the draft');
        expect(body.place).toBe('Direct message');
        expect(response.body).not.toMatch(/Alex|account-alex/);
      } else {
        expect(body.title).toBe('Retained channel message');
        expect(body.place).toBe('#second');
        expect(response.body).not.toMatch(/reads the draft|place-room|CROOM/);
      }
      expect(debug.mock.calls.at(-1)?.[0]).toMatchObject({
        code: 'preview_admitted',
        restarts: 1,
      });
    } finally {
      transport.closeStreams();
      await app.close();
      reader.close();
      writer.close();
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

test('preview resolves 300 chronological slots with one containing-place query and retries a same-head edit', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'reference-preview-'));
  const path = join(folder, 'preview.sqlite');
  const writer = new ApplicationDatabase(path);
  let changeBeforeAdmission = false;
  let revokeBeforeAdmission = false;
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
        if (changeBeforeAdmission) {
          changeBeforeAdmission = false;
          writer.transaction(({ db }) => {
            db.run(
              sql`UPDATE source_message_bodies SET markdown = 'Edited ' || markdown WHERE message_id = 'message-299'`,
            );
          });
          expect(writer.changeLog.head()).toBe(originalHead);
        }
        if (revokeBeforeAdmission) {
          revokeBeforeAdmission = false;
          writer.transaction(({ db }) =>
            db.run(sql`
            UPDATE source_place_access SET visible = 0
            WHERE place IN ('CREFERENCE', 'CTHIRD') AND viewer = ${fixtureViewer}
          `),
          );
          expect(writer.changeLog.head()).toBe(originalHead);
        }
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
      for (let i = 1; i < 300; i++) {
        const day = Math.floor(i / 100);
        addMessage(tx, i, repeatedBody, {
          day,
          place: ['CROOM', 'CSECOND', 'CTHIRD'][day]!,
          speaker: {
            sourceId: fixtureSource,
            identifier: i % 2 ? 'UOTHER' : 'UALEX',
          },
        });
      }
      addMessage(tx, 300, 'denied place', { place: 'CDENIED', day: 3 });
      addMessage(tx, 301, 'deleted', { deleted: true, day: 3 });
      addMessage(tx, 302, 'source original missing', { missing: true, day: 3 });
    });
    const normal = await request();
    expect(normal.statusCode).toBe(200);
    expect(normal.json().messages).toHaveLength(300);
    const [oneSample, fullSample] = debug.mock.calls.map(([sample]) => sample);
    expect(fullSample).toMatchObject({
      code: 'preview_admitted',
      entries: 300,
      placeholders: 0,
      referenceSql: oneSample.referenceSql,
      referenceBatches: oneSample.referenceBatches + 1,
      containingPlaceSql: 1,
    });
    expect(oneSample.containingPlaceSql).toBe(0);
    changeBeforeAdmission = true;
    const response = await request();
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const { messages, places } =
      routes.getItemPreview.responses[200].schema.parse(response.json());
    expect(messages).toHaveLength(300);
    expect(new Set(places.map(({ key }) => key))).toEqual(
      new Set(['place-room', 'place-second', 'place-third', 'place-reference']),
    );
    for (const [i, message] of messages.entries()) {
      const day = Math.floor(i / 100);
      const at = fixtureNow + i * 1000 + day * 86_400_000;
      const place = ['CROOM', 'CSECOND', 'CTHIRD'][day]!;
      expect(message).toMatchObject({
        id: 'message-' + i,
        at,
        text: (i === 299 ? 'Edited ' : '') + 'Ask @Alex in #rollout :shipit:',
        author: i % 2 ? 'Other' : 'Alex',
        authorKey: i % 2 ? 'account-other' : 'account-alex',
        placeKey: ['place-room', 'place-second', 'place-third'][day],
        originalUrl: `https://app.slack.com/archives/${place}/p${(at / 1000).toFixed(6).replace('.', '')}`,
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
    writer.transaction(({ db }) =>
      db.run(sql`
      UPDATE source_message_bodies SET markdown = markdown ||
        ' [second](accomplice://places/place-second) [third](accomplice://places/place-third)'
      WHERE message_id = 'message-299'
    `),
    );
    expect((await request()).statusCode).toBe(200);
    expect(debug.mock.calls.at(-1)?.[0].containingPlaceSql).toBe(0);

    revokeBeforeAdmission = true;
    const revoked = await request();
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().messages).toHaveLength(200);
    expect(revoked.body).not.toMatch(
      /CREFERENCE|CTHIRD|place-reference|place-third|rollout/,
    );
    expect(debug.mock.calls.at(-1)?.[0].restarts).toBe(1);
  } finally {
    transport.closeStreams();
    await app.close();
    reader.close();
    writer.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

const renderPreview = (writer: ApplicationDatabase, cutoff = Infinity) =>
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
        return {
          body: routes.getItemPreview.responses[200].schema.parse(
            JSON.parse(block.value.toString()),
          ),
          stats: plan.preview!,
        };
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
    const complete = renderPreview(writer).body;
    expect(complete.messages[70]!.text).toMatch(
      /^Hello π .*Message shortened\.$/,
    );
    expect(complete.messages[70]!.resolvedMarkdown).not.toMatch(
      /private label|accomplice:/,
    );
    const partial = renderPreview(writer, 340).body;
    expect(partial.messages.map(({ id, at }) => ({ id, at }))).toEqual(
      complete.messages.map(({ id, at }) => ({ id, at })),
    );
    expect(partial.messages[0]).toMatchObject({
      text: 'Message unavailable.',
      author: null,
      resolvedMarkdown: null,
      authorKey: null,
      placeKey: null,
      originalUrl: null,
    });
    expect(partial.messages[1]).toMatchObject({
      text: '',
      resolvedMarkdown: '',
    });
    expect(partial.messages[2]).toMatchObject({
      text: 'Message not shown in this preview.',
      resolvedMarkdown: null,
      authorKey: null,
      placeKey: null,
      originalUrl: null,
    });
    expect(partial.messages[70]?.resolvedMarkdown).toContain(
      'Message shortened.',
    );
    expect(partial.messages[69]?.text).toBe('Ask @Alex in #rollout :shipit:');
  } finally {
    writer.close();
  }
});

test('containing places stay bounded and only named, used places can leave the read', () => {
  const writer = new ApplicationDatabase(':memory:');
  try {
    writer.migrate();
    referenceFixture(writer);
    writer.transaction((tx) => {
      tx.db.run(
        sql`UPDATE source_places SET name = ${'R'.repeat(200)} WHERE id = 'place-reference'`,
      );
      for (let i = 0; i < 300; i++) {
        const place = i === 1 ? 'not-canonical' : 'CBATCH' + i;
        const name = i === 0 ? ' ' : 'Batch';
        tx.db
          .run(sql`INSERT INTO source_places (id, source_id, identifier, source_version, material_version, type, name)
          VALUES (${'batch-' + i}, ${fixtureSource}, ${place}, '{}', 1, 'channel', ${name})`);
        tx.db
          .run(sql`INSERT INTO source_place_access (source_id, place, viewer, visible, source_version)
          VALUES (${fixtureSource}, ${place}, ${fixtureViewer}, 1, '{}')`);
        addMessage(
          tx,
          i,
          i === 2
            ? '\x60\x60\x60\n' + 'inside a long code block\n'.repeat(500)
            : i === 3
              ? '[x](accomplice://places/place-reference)\n\n' +
                'a'.repeat(7900)
              : '',
          {
            place,
            ...(i === 4 && {
              speaker: { sourceId: fixtureSource, identifier: 'UUNNAMED' },
            }),
          },
        );
      }
    });
    const { body, stats } = renderPreview(writer);
    expect(stats.containingPlaceSql).toBe(10);
    expect(body.messages).toHaveLength(300);
    expect(body.messages[0]).toMatchObject({
      authorKey: 'account-alex',
      placeKey: null,
      originalUrl: null,
      resolvedMarkdown: '',
    });
    expect(body.messages[1]).toMatchObject({
      placeKey: 'batch-1',
      originalUrl: null,
    });
    expect(body.places.find(({ key }) => key === 'batch-1')).toMatchObject({
      openable: false,
      openUrl: null,
    });
    expect(body.messages[2]).toMatchObject({
      text: 'Message shortened.',
      authorKey: 'account-alex',
      placeKey: 'batch-2',
    });
    expect(body.messages[3]?.resolvedMarkdown).not.toContain('accomplice://');
    expect(body.messages[3]?.text).toContain('Message shortened.');
    expect(body.messages[4]).toMatchObject({
      author: 'Unknown author',
      authorKey: null,
      placeKey: 'batch-4',
      originalUrl: expect.any(String),
    });
    expect(body.places).toHaveLength(299);
    expect(body.places.some(({ key }) => key === 'place-reference')).toBe(
      false,
    );
  } finally {
    writer.close();
  }
});
