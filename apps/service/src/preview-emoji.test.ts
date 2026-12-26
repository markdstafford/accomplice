import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  ApplicationDatabase,
  openCommittedReader,
  readViewReadFence,
  trackPreviewContentChanges,
  previewEmojiChange,
  type DatabaseTransaction,
} from '@accomplice/store';
import {
  referenceFixture,
  addMessage,
  itemId,
  sourceId,
  viewer,
  workspace,
} from './reference-resolution.test-support.js';
import { mapMessage, slackMessage } from '@accomplice/source-slack';
import { readSlackSource } from '@accomplice/sources';
import { projectModelBody } from '@accomplice/markdown';
import { attentionLive } from './attention-live.js';
import { buildApp } from './app.js';
import { LiveTransport } from './live/transport.js';
import { LiveProviders } from './live/providers.js';
import { PublicationPermit } from './live/permit.js';
import { readSettings } from './settings.js';

const asset = 'https://emoji.slack-edge.com/made-up/shipit.gif';
const marker = '![:shipit:](accomplice://emoji/emoji-id)';
const dmMarker = '![:shipit:](accomplice://emoji/dm-emoji)';
const gif = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
  'base64',
);
const wanted = (messageId: string, emojiId = 'emoji-id', version = 1) => ({
  messageId,
  emojiId,
  version,
});

function pair(
  tx: DatabaseTransaction,
  index: number,
  place: string,
  markdown: string,
  emojiId: string,
  sharing: boolean | null,
) {
  const { key } = addMessage(tx, index, markdown, { place });
  const evidence = {
    revision: { kind: 'snapshot', sequence: 1 },
    original: { text: ':shipit:' },
    context: {
      sourceId,
      workspaceId: workspace,
      placeId: place,
      place: { is_ext_shared: sharing },
    },
    translation: {
      occurrences: [
        {
          kind: 'emoji',
          shortcode: 'shipit',
          target: { kind: 'emoji', id: emojiId },
        },
      ],
    },
  };
  tx.db.run(
    sql`UPDATE source_message_bodies SET evidence = ${JSON.stringify(evidence)} WHERE message_id = ${key}`,
  );
}

test('authenticated preview and byte route prove exact stored occurrences, workspace and current same-workspace DMs', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'emoji-proof-'));
  const filename = join(folder, 'fixture.db');
  const writer = new ApplicationDatabase(filename);
  writer.migrate();
  referenceFixture(writer);
  trackPreviewContentChanges(writer, ['local-all'], () => []);
  writer.transaction((tx) => {
    const { db } = tx;
    db.run(sql`UPDATE slack_connections SET granted_scopes = '["emoji:read"]'`);
    db.run(
      sql`UPDATE source_places SET externally_shared = 0 WHERE identifier IN ('CROOM','CSECOND')`,
    );
    db.run(
      sql`UPDATE source_places SET type = 'group-dm' WHERE identifier='CSECOND'`,
    );
    db.run(
      sql`UPDATE source_places SET type = 'dm', dm_peer='UALEX' WHERE identifier='CTHIRD'`,
    );
    db.run(
      sql`UPDATE source_accounts SET home_workspace = ${workspace} WHERE identifier='UALEX'`,
    );
    db.run(sql`INSERT INTO source_accounts(id, source_id, identifier, source_version, material_version, kind, home_workspace)
      VALUES ('self', ${sourceId}, ${viewer}, '{}', 1, 'human', ${workspace})`);
    db.run(
      sql`INSERT INTO source_emoji (id, shortcode, source_id, place_identifier) VALUES ('dm-emoji', 'shipit', ${sourceId}, 'CTHIRD')`,
    );
    db.run(sql`INSERT INTO slack_emoji_refresh(source_id,binding,workspace,granted,usable_list)
      VALUES (${sourceId}, 'binding', ${workspace}, 1, 1)`);
    db.run(
      sql`INSERT INTO slack_emoji_catalog VALUES (${sourceId}, 'shipit', ${asset})`,
    );
    db.run(sql`INSERT INTO slack_emoji_picture(source_id,asset_key,version,media_type,original_size,original,outcome,try_again_after)
      VALUES (${sourceId}, ${asset}, 1, 'image/gif', ${gif.length}, ${gif}, 'picture', 0)`);
    pair(tx, 0, 'CROOM', marker + ' and ' + marker, 'emoji-id', false);
    pair(tx, 1, 'CSECOND', marker, 'emoji-id', false);
    pair(tx, 2, 'CTHIRD', dmMarker, 'dm-emoji', null);
    pair(tx, 3, 'CROOM', '`' + marker + '`', 'emoji-id', false);
    pair(
      tx,
      4,
      'CROOM',
      marker.replace(':shipit:', ':other:'),
      'emoji-id',
      false,
    );
    pair(
      tx,
      5,
      'CROOM',
      marker.replace('emoji-id', 'wrong-workspace'),
      'wrong-workspace',
      false,
    );
    addMessage(tx, 6, marker);
  });
  const settings = readSettings({});
  const bearer = Buffer.alloc(32, 17);
  const committed = openCommittedReader(filename);
  let between: (() => void) | undefined;
  const debug = vi.fn();
  const live = new LiveTransport(
    committed,
    new PublicationPermit(),
    new LiveProviders([attentionLive]),
    1000,
    { debug, warn: vi.fn() },
    undefined,
    undefined,
    {
      trace() {},
      afterPrepare: () => {
        const effect = between;
        between = undefined;
        effect?.();
      },
    },
  );
  const app = buildApp({
    settings,
    live,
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
  });
  const path = '/v1/items/' + itemId + '/preview';
  const headers = {
    host: '127.0.0.1:' + settings.port,
    authorization: 'Bearer ' + bearer.toString('base64url'),
  };
  const read = () => app.inject({ url: path + '?view=local-all', headers });
  const pictures = (
    entries: ReturnType<typeof wanted>[],
    view = 'local-all',
    url = path,
    headersForRequest: Record<string, string> = headers,
  ) =>
    app.inject({
      method: 'POST',
      url: url + '/emoji?view=' + view,
      headers: headersForRequest,
      payload: { entries },
    });
  try {
    const first = await read();
    expect(first.statusCode, first.body).toBe(200);
    expect(
      first.json().emoji.map((entry: { messageId: string }) => entry.messageId),
    ).toEqual(['message-2', 'message-1', 'message-0']);
    expect(first.json().messages[0].text).toBe(':shipit: and :shipit:');
    const authorized = await pictures([
      wanted('message-0'),
      wanted('message-2', 'dm-emoji'),
      wanted('message-3'),
      wanted('message-4'),
      wanted('message-5', 'wrong-workspace'),
      wanted('message-6'),
    ]);
    expect(authorized.statusCode, authorized.body).toBe(200);
    expect(authorized.headers['cache-control']).toBe('no-store');
    expect(authorized.json().pictures).toEqual([
      {
        ...wanted('message-0'),
        mediaType: 'image/gif',
        originalBase64: gif.toString('base64'),
      },
      {
        ...wanted('message-2', 'dm-emoji'),
        mediaType: 'image/gif',
        originalBase64: gif.toString('base64'),
      },
    ]);
    expect((await pictures([wanted('message-0')], 'missing')).statusCode).toBe(
      404,
    );
    expect(
      (
        await pictures([wanted('message-0')], 'local-all', path, {
          host: headers.host,
        })
      ).statusCode,
    ).toBe(401);
    expect(
      (await pictures([wanted('message-0'), wanted('message-0')])).statusCode,
    ).toBe(400);
    expect((await pictures([wanted('m'.repeat(9000))])).statusCode).toBe(413);
    expect(
      (await pictures([wanted('message-0', 'emoji-id', 3)])).json(),
    ).toEqual({ pictures: [] });

    // Private publication between turns may not invalidate All or valid
    // entries in either of the artwork reads.
    const fence = writer.readCommitted(readViewReadFence);
    between = () =>
      writer.transaction(({ db }) =>
        db.run(sql`INSERT INTO slack_emoji_catalog
      VALUES (${sourceId}, 'unrelated', 'https://a.slack-edge.com/unrelated')`),
      );
    expect(
      (await pictures([wanted('message-0')])).json().pictures,
    ).toHaveLength(1);
    expect(writer.readCommitted(readViewReadFence)).toEqual(fence);
    between = () =>
      writer.transaction(({ db }) =>
        db.run(sql`UPDATE slack_emoji_picture SET version=2`),
      );
    expect((await pictures([wanted('message-0')])).json()).toEqual({
      pictures: [],
    });
    expect(writer.readCommitted(readViewReadFence)).toEqual(fence);

    // These writes update neither the normalized pair nor the anchor.
    const body = () =>
      writer.readCommitted((db) =>
        db.all(sql`SELECT * FROM source_message_bodies ORDER BY message_id`),
      );
    const original = body();
    for (const [place, index, sharing] of [
      ['CROOM', 0, 1],
      ['CSECOND', 1, null],
    ] as const) {
      const head = writer.changeLog.head();
      between = () =>
        writer.transaction(({ db }) =>
          db.run(
            sql`UPDATE source_places SET externally_shared=${sharing} WHERE identifier=${place}`,
          ),
        );
      expect(
        (await pictures([wanted('message-' + index, 'emoji-id', 2)])).json(),
      ).toEqual({ pictures: [] });
      expect(
        writer.changeLog.readAfter(head, 20).map((change) => change.kind),
      ).toEqual([previewEmojiChange]);
    }
    writer.transaction(({ db }) =>
      db.run(
        sql`UPDATE source_accounts SET home_workspace=NULL WHERE identifier='UALEX'`,
      ),
    );
    expect((await read()).json().emoji).toBeUndefined();
    expect(
      (await pictures([wanted('message-2', 'dm-emoji', 2)])).json(),
    ).toEqual({ pictures: [] });
    expect(body()).toEqual(original);
    const beforeGain = writer.readCommitted(readViewReadFence);
    writer.transaction(({ db }) => {
      db.run(
        sql`UPDATE source_accounts SET home_workspace=${workspace} WHERE identifier='UALEX'`,
      );
      db.run(
        sql`UPDATE source_places SET externally_shared=0 WHERE identifier='CROOM'`,
      );
    });
    expect(writer.readCommitted(readViewReadFence)).toEqual(beforeGain);
    expect(
      (await read())
        .json()
        .emoji.map(({ messageId }: { messageId: string }) => messageId),
    ).toEqual(['message-2', 'message-0']);
    // Keep the selected body and its place-scoped anchor. Each missing or
    // conflicting fact must deny both a descriptor and a direct byte read.
    for (const [deny, restore] of [
      [
        sql`UPDATE source_places SET type='group-dm' WHERE identifier='CTHIRD'`,
        sql`UPDATE source_places SET type='dm' WHERE identifier='CTHIRD'`,
      ],
      [
        sql`UPDATE source_places SET externally_shared=1 WHERE identifier='CTHIRD'`,
        sql`UPDATE source_places SET externally_shared=NULL WHERE identifier='CTHIRD'`,
      ],
      [
        sql`DELETE FROM source_accounts WHERE id='self'`,
        sql`INSERT INTO source_accounts(id, source_id, identifier, source_version, material_version, kind, home_workspace)
          VALUES ('self', ${sourceId}, ${viewer}, '{}', 1, 'human', ${workspace})`,
      ],
      [
        sql`UPDATE source_accounts SET home_workspace='TOTHER' WHERE identifier='UALEX'`,
        sql`UPDATE source_accounts SET home_workspace=${workspace} WHERE identifier='UALEX'`,
      ],
    ] as const) {
      writer.transaction(({ db }) => db.run(deny));
      const denied = await read();
      expect(denied.statusCode, denied.body).toBe(200);
      expect(denied.json().messages).toContainEqual(
        expect.objectContaining({ id: 'message-2', text: ':shipit:' }),
      );
      expect(denied.json().emoji).toEqual([
        expect.objectContaining(wanted('message-0', 'emoji-id', 2)),
      ]);
      const bytes = await pictures([wanted('message-2', 'dm-emoji', 2)]);
      expect(bytes.statusCode, bytes.body).toBe(200);
      expect(bytes.json()).toEqual({ pictures: [] });
      writer.transaction(({ db }) => db.run(restore));
      expect(
        (await pictures([wanted('message-2', 'dm-emoji', 2)])).json().pictures,
      ).toHaveLength(1);
    }
    writer.transaction(({ db }) =>
      db.run(
        sql`UPDATE source_places SET dm_peer=${viewer} WHERE identifier='CTHIRD'`,
      ),
    );
    expect(
      (await pictures([wanted('message-2', 'dm-emoji', 2)])).json().pictures,
    ).toHaveLength(1);
    // Keep the same synthetic corpus for a control (no picture) and an
    // available picture, including private publication during All's read.
    writer.transaction((tx) => {
      for (let index = 7; index < 128; index++)
        pair(tx, index, 'CROOM', marker, 'emoji-id', false);
      for (let index = 128; index < 1127; index++) {
        const address = 'b' + index.toString(36).padStart(42, '0');
        const { key } = addMessage(tx, index, 'Synthetic release');
        tx.db
          .run(sql`UPDATE conversation_projected_members SET address=${address}, ordinal=0
          WHERE viewer=${viewer} AND message_id=${key}`);
        tx.db.run(
          sql`INSERT INTO conversation_projected_rows VALUES (${viewer}, ${address}, 1, '[]')`,
        );
        tx.db.run(
          sql`INSERT INTO view_membership VALUES ('local-all', 'conversation', ${'r-' + address}, ${index}, 1)`,
        );
      }
      tx.db.run(sql`DELETE FROM slack_emoji_picture`);
    });
    const list = () =>
      app.inject({ url: '/v1/views/local-all/snapshot', headers });
    const sample = () =>
      debug.mock.calls.at(-1)?.[0] as {
        restarts: number;
        responseMs: number;
        totalCpuMs?: number;
        turns: number;
      };
    const sizes = () => [
      statSync(filename).size,
      statSync(filename + '-wal').size,
    ];
    const beforeBytes = sizes();
    const controlPreview = await read();
    expect(controlPreview.statusCode).toBe(200);
    expect(controlPreview.json().messages).toHaveLength(128);
    expect(controlPreview.json().emoji).toBeUndefined();
    const previewWithout = sample();
    const allWithout = await list();
    expect(allWithout.statusCode, allWithout.body).toBe(200);
    expect(allWithout.json().count).toBe(1000);
    const listWithout = sample();
    const oldFence = writer.readCommitted(readViewReadFence);
    between = () => {
      for (let i = 0; i < 40; i++)
        writer.transaction(({ db }) =>
          db.run(sql`INSERT INTO slack_emoji_catalog
          VALUES (${sourceId}, ${'other-' + i}, ${asset})`),
        );
      writer.transaction(({ db }) =>
        db.run(sql`
        INSERT INTO slack_emoji_picture(source_id,asset_key,version,media_type,original_size,original,outcome,try_again_after)
        VALUES (${sourceId}, ${asset}, 3, 'image/gif', ${gif.length}, ${gif}, 'picture', 0)
      `),
      );
    };
    const allWith = await list();
    expect(allWith.body).toBe(allWithout.body);
    const listWith = sample();
    expect(listWith.restarts).toBe(0);
    expect(writer.readCommitted(readViewReadFence)).toEqual(oldFence);
    const withPreview = await read();
    expect(withPreview.statusCode, withPreview.body).toBe(200);
    expect(withPreview.json().emoji).toHaveLength(123);
    const previewWith = sample();
    if (process.env.ACCOMPLICE_EMOJI_MEASURE === '1')
      console.info(
        JSON.stringify({
          previewWithout,
          previewWith,
          listWithout,
          listWith,
          without: beforeBytes,
          with: sizes(),
          conversations: 1000,
          messages: 1127,
          pictureBytes: gif.length,
          privateCommits: 41,
        }),
      );

    writer.transaction(({ db }) =>
      db.run(sql`UPDATE slack_connections SET granted_scopes='[]'`),
    );
    expect(
      (await pictures([wanted('message-2', 'dm-emoji', 3)])).json(),
    ).toEqual({ pictures: [] });
  } finally {
    live.closeStreams();
    await app.close();
    committed.close();
    writer.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the import processor still commits the same selected text and anchors with a populated private cache', () => {
  const run = (artwork: boolean) => {
    const writer = new ApplicationDatabase(':memory:');
    try {
      writer.migrate();
      const { records, properties } = referenceFixture(writer);
      properties.seal();
      writer.transaction((tx) => {
        const { db } = tx;
        db.run(sql`DELETE FROM source_places WHERE identifier='CROOM'`);
        db.run(sql`DELETE FROM source_place_access WHERE place='CROOM'`);
        const place = { sourceId, identifier: 'CROOM' };
        const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
        records.access(tx, { place, viewer, visible: true, sourceVersion }, 1);
        records.place(
          tx,
          {
            ...place,
            type: 'channel',
            name: 'room',
            externallyShared: false,
            sourceVersion,
          },
          1,
          viewer,
        );
        if (artwork) {
          db.run(
            sql`UPDATE slack_connections SET granted_scopes='["emoji:read"]'`,
          );
          db.run(sql`INSERT INTO slack_emoji_refresh(source_id,binding,workspace,usable_list,granted)
            VALUES (${sourceId}, 'fixture', ${workspace}, 1, 1)`);
          db.run(
            sql`INSERT INTO slack_emoji_catalog VALUES (${sourceId},'shipit',${asset})`,
          );
          db.run(sql`INSERT INTO slack_emoji_picture(source_id,asset_key,version,media_type,original_size,original,outcome,try_again_after)
            VALUES (${sourceId}, ${asset}, 1, 'image/gif', ${gif.length}, ${gif}, 'picture', 0)`);
        }
      });
      const identity = writer.readCommitted(readSlackSource)!.identity;
      const before = process.cpuUsage();
      for (let batch = 0; batch < 8; batch++)
        writer.transaction((tx) => {
          for (let n = 0; n < 32; n++) {
            const at = 1_700_000_000_000 + (batch * 32 + n) * 1000;
            const raw = slackMessage.parse({
              ts: (at / 1000).toFixed(6),
              text: ':shipit:',
              user: viewer,
              blocks: [
                {
                  type: 'rich_text',
                  elements: [
                    {
                      type: 'rich_text_section',
                      elements: [{ type: 'emoji', name: 'shipit' }],
                    },
                  ],
                },
              ],
            });
            const mapped = mapMessage({ sourceId, identity }, 'CROOM', raw);
            if (mapped.kind !== 'message')
              throw new Error('Expected an invented message');
            records.message(tx, mapped.message, at, viewer);
          }
        });
      const { user, system } = process.cpuUsage(before);
      const wording = writer.readCommitted((db) =>
        db
          .all<{ markdown: string }>(
            sql`
        SELECT markdown FROM source_message_bodies ORDER BY markdown
      `,
          )
          .map(({ markdown }) => projectModelBody(markdown)),
      );
      return { wording, cpuMs: (user + system) / 1000 };
    } finally {
      writer.close();
    }
  };
  const baseline = run(false),
    cached = run(true);
  expect(baseline.wording).toHaveLength(256);
  expect(JSON.stringify(baseline.wording)).toContain(':shipit:');
  expect(cached.wording).toEqual(baseline.wording);
  if (process.env.ACCOMPLICE_EMOJI_MEASURE === '1')
    console.info(
      JSON.stringify({
        mappedAndStored: 256,
        processorWithoutMs: baseline.cpuMs,
        processorWithMs: cached.cpuMs,
      }),
    );
});
