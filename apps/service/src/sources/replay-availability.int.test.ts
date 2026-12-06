import { defaultGaps, prepareReplaySnapshot } from '@accomplice/conversations';
import { ApiError } from '@accomplice/sdk';
import {
  initialHealth,
  placeMaterial,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { waitFor } from '../wait-for.test-support.js';
import { fixture, launchHistory, query } from './sources.test-support.js';

const viewer = 'UOWNER';
const sourceId = 'fixture-replay-availability';
const places = Array.from({ length: 12 }, (_, i) => 'FIXTURE' + i);
const conversationCount = 1_500;
const messageCount = 10_000;

/** Seed an installed workspace, not admitted import pages. All readiness
 * checks that follow use the authenticated client and real emitted workers. */
function installedWorkspace(filename: string, warm: boolean) {
  const db = new ApplicationDatabase(filename);
  const append = (sequence: number, kind: string, delta: object) =>
    db.transaction((tx) =>
      tx.db.run(sql`INSERT INTO conversation_history
        (sequence,id,log_position,time,kind,reason,affected,support,delta)
        VALUES (${sequence},${'fixture-availability-' + sequence},${1_000_000 + sequence},1,
          ${kind},'fixture','[]','[]',${JSON.stringify(delta)})`),
    );
  const key = (placeId: string) => JSON.stringify([sourceId, placeId]);
  const facts = Array.from({ length: conversationCount }, (_, index) => {
    const seconds = 1_780_000_000 + index * 3_600;
    return Array.from({ length: index < 1_000 ? 7 : 6 }, (_, ordinal) => ({
      id: `m-${index}-${ordinal}`,
      sourceId,
      placeId: places[index % places.length]!,
      identifier: `${seconds + ordinal}.000000`,
      timestamp: `${seconds + ordinal}.000000`,
      parentId: ordinal ? `${seconds}.000000` : null,
      part: null,
      deletion: 'none',
      version: 1,
    }));
  }).flat();
  expect(facts).toHaveLength(messageCount);
  try {
    registerSourceChanges(db);
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'TFIXTURE',
          workspaceName: 'Replay Fixture',
          workspaceDomain: 'fixture',
          slackUserId: viewer,
          slackUserDisplayName: 'Fixture Owner',
          appId: 'AFIXTURE',
          grantedScopes: [],
        },
        1,
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(1), 1);
      tx.db.run(sql`INSERT INTO conversation_maintenance
        (key,revision,seed_started,seed_finished,cursor_source,cursor_place,complete,seeded)
        VALUES ('slack',0,1,1,'','',1,1)`);
      for (const place of places) {
        tx.db.run(sql`INSERT INTO source_place_access
          (source_id,place,viewer,visible,source_version)
          VALUES (${sourceId},${place},${viewer},1,'{"kind":"snapshot","sequence":1}')`);
        tx.db.run(sql`INSERT INTO source_places
          (id,source_id,identifier,source_version,material_version,type,name)
          VALUES (${place},${sourceId},${place},'{"kind":"snapshot","sequence":1}',1,'channel',${place})`);
        tx.db
          .run(sql`INSERT INTO material_state(material_ref,current_version,accessible,source_id)
          VALUES (${placeMaterial({ sourceId, identifier: place })},1,1,${sourceId})`);
      }
      tx.db.run(sql`INSERT INTO source_messages
        (id,source_id,identifier,source_version,material_version,place_id,parent_id,timestamp,
         source_time_ms,text,mentions,links,reactions,attachment_names,deleted)
        SELECT json_extract(value,'$.id'),${sourceId},json_extract(value,'$.identifier'),
          '{"kind":"snapshot","sequence":1}',1,json_extract(value,'$.placeId'),
          json_extract(value,'$.parentId'),json_extract(value,'$.timestamp'),
          CAST(json_extract(value,'$.timestamp') AS INTEGER)*1000,
          'Synthetic installation message','[]','[]','[]','[]',0
        FROM json_each(${JSON.stringify(facts)})`);
      tx.db.run(sql`INSERT INTO material_state
        (material_ref,current_version,accessible,source_id,visibility_ref)
        SELECT 'source-message:' || id,1,1,source_id,
          'source-place-access:' || source_id || ':' || place_id
        FROM source_messages WHERE source_id=${sourceId}`);
    });
    append(1, 'visibility', {
      access: places.map((place) => ({
        key: key(place),
        viewer,
        visible: true,
      })),
    });
    // A large, one-operation cohort across all twelve places exercises
    // normalization and the committed in-operation replay subcursors.
    for (const [i, place] of places.entries())
      append(2 + i, 'placement', {
        tuning: { key: key(place), value: { kind: 'channel', ...defaultGaps } },
      });
    const cutoff = places.length + 2;
    append(cutoff, 'placement', { facts });
    const legacy = db.read((read) =>
      prepareReplaySnapshot(read, {
        viewer,
        sourceId,
        base: 0,
        authority: 0,
        through: cutoff,
        notify: false,
      }),
    )!;
    expect(legacy.rows).toHaveLength(conversationCount);
    if (warm)
      db.transaction((tx) => {
        // Install the actual legacy checkpoint, not an already-published
        // staged generation. Startup has to register the generation-zero bridge.
        tx.db
          .run(sql`INSERT INTO conversation_replay(viewer,position,rows,basis)
          VALUES (${viewer},${cutoff},${JSON.stringify(legacy.checkpoint!.rows)},
            ${JSON.stringify(legacy.checkpoint!.basis)})`);
        tx.db
          .run(sql`INSERT INTO conversation_projection_generation(viewer,position,permission,action_position)
          VALUES (${viewer},${cutoff},${legacy.projection!.permission},${cutoff})`);
        tx.db
          .run(sql`INSERT INTO conversation_projected_rows(viewer,address,born,explanations)
          SELECT ${viewer},json_extract(value,'$.id'),json_extract(value,'$.born'),
            json_extract(value,'$.explanations') FROM json_each(${JSON.stringify(legacy.rows)})`);
        tx.db
          .run(sql`INSERT INTO conversation_projected_members(viewer,message_id,address,ordinal)
          SELECT ${viewer},member.value,json_extract(row.value,'$.id'),member.key
          FROM json_each(${JSON.stringify(legacy.rows)}) row, json_each(row.value,'$.members') member`);
        tx.db
          .run(sql`INSERT INTO material_state(material_ref,current_version,accessible,source_id)
          SELECT 'conversation-row:r-' || address,1,1,${sourceId}
          FROM conversation_projected_rows WHERE viewer=${viewer}
          UNION ALL SELECT ${'conversation-source-access:' + sourceId},1,1,${sourceId}`);
        tx.db
          .run(sql`CREATE TRIGGER hold_upgrade_conversion BEFORE UPDATE ON conversation_replay_build
          WHEN OLD.phase <> 'abandon' AND NEW.phase <> 'abandon'
          BEGIN SELECT RAISE(ABORT, 'fixture holds generation conversion'); END`);
      });
    return legacy.rows[0]!.id;
  } finally {
    db.close();
  }
}

test
  .runIf(process.env.ACCOMPLICE_TEST_REPLAY_AVAILABILITY === '1')
  .each(['warm', 'cold'] as const)(
  '%s upgrade serves a 1,500-conversation installed workspace through authenticated Browse and actions',
  async (mode) => {
    const f = await fixture(true);
    const warm = mode === 'warm';
    const known = installedWorkspace(f.filename, warm);
    const client = await launchHistory(f);
    const readyAt = performance.now();
    const head = () =>
      query<{ serving: number; retainsLegacy: number; actionPosition: number }>(
        f.filename,
        'SELECT serving, retains_legacy AS retainsLegacy, action_position AS actionPosition FROM conversation_viewer_head',
      )[0];
    const browse = () =>
      client.sdk.getViewSnapshot({
        params: { viewId: 'local-all' },
        signal: AbortSignal.timeout(5_000),
      });
    const markDone = async (itemId: string) => {
      const actionStart = performance.now();
      const detail = await client.sdk.getItemAttention({
        params: { id: itemId },
        query: { includeChoiceState: 'true' },
        signal: AbortSignal.timeout(5_000),
      });
      const done = await client.sdk.markItemDone({
        params: { id: itemId },
        body: { scopeVersion: detail.scopeVersion },
        signal: AbortSignal.timeout(5_000),
      });
      expect(done.items[0]?.itemId).toBe(itemId);
      expect(performance.now() - actionStart).toBeLessThanOrEqual(5_000);
    };
    try {
      if (warm) {
        await waitFor(() => head()?.retainsLegacy || undefined, {
          description: 'generation-zero registration during upgrade',
          deadlineMs: 5_000,
          intervalMs: 10,
        });
        expect(head()).toMatchObject({ serving: 0, retainsLegacy: 1 });
        await markDone('r-' + known);
        expect(performance.now() - readyAt).toBeLessThanOrEqual(5_000);
      } else {
        await expect(browse()).rejects.toMatchObject({
          code: 'view_catching_up',
        });
        const identity = 'cold-upgrade-has-no-action-receipt';
        expect(
          await client.request(
            '/v1/items/r-' + known + '/done',
            'POST',
            { scopeVersion: 'x'.repeat(43) },
            identity,
          ),
        ).toMatchObject({
          status: 409,
          body: { error: { code: 'attention_scope_changed' } },
        });
        expect(
          query(
            f.filename,
            'SELECT identity FROM action_requests WHERE identity=?',
            identity,
          ),
        ).toEqual([]);
        await waitFor(() => head()?.serving || undefined, {
          description: 'cold installation promotes the first safe generation',
          deadlineMs: 30_000,
          intervalMs: 20,
        });
        expect(performance.now() - readyAt).toBeLessThanOrEqual(30_000);
      }
      const browseStart = warm ? readyAt : performance.now();
      const snapshot = await waitFor(
        async () => {
          try {
            const response = await browse();
            return response.items.length ? response : undefined;
          } catch (error) {
            if (
              !warm &&
              error instanceof ApiError &&
              error.code === 'view_catching_up'
            )
              return;
            throw new Error(
              mode + ' Browse rejected: ' + client.snapshotWarnings.join(', '),
              { cause: error },
            );
          }
        },
        {
          description: 'nonempty authenticated Browse',
          deadlineMs: 5_000,
          intervalMs: 20,
        },
      );
      expect(performance.now() - browseStart).toBeLessThanOrEqual(5_000);
      if (!warm) await markDone(snapshot.items[0]!.itemRef.id);
      expect(client.storageUnavailable).toEqual([]);
      if (warm) expect(head()).toMatchObject({ serving: 0, retainsLegacy: 1 });
    } finally {
      await client.stop();
    }
  },
  45_000,
);
