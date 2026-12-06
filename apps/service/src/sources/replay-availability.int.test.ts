import {
  defaultGaps,
  prepareReplaySnapshot,
  rowMaterial,
} from '@accomplice/conversations';
import { ApiError } from '@accomplice/sdk';
import {
  initialHealth,
  placeMaterial,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import { builtinDefinition, builtinKeys, viewOwner } from '@accomplice/views';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { waitFor } from '../wait-for.test-support.js';
import { fixture, launchHistory, query } from './sources.test-support.js';

const viewer = 'UOWNER';
const replacementViewer = 'UREPLACEMENT';
const sourceId = 'fixture-replay-availability';
const places = Array.from({ length: 12 }, (_, i) => 'FIXTURE' + i);
const conversationCount = 1_500;
const messageCount = 10_000;
const releaseWarmRebuild = 'action-during-warm-rebuild';

/** Seed an installed workspace, not admitted import pages. All readiness
 * checks that follow use the authenticated client and real emitted workers. */
function installedWorkspace(filename: string, switchViewer = false) {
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
        if (switchViewer)
          tx.db.run(sql`INSERT INTO source_place_access
            (source_id,place,viewer,visible,source_version)
            VALUES (${sourceId},${place},${replacementViewer},1,'{"kind":"snapshot","sequence":1}')`);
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
      access: (switchViewer ? [viewer, replacementViewer] : [viewer]).flatMap(
        (owner) =>
          places.map((place) => ({
            key: key(place),
            viewer: owner,
            visible: true,
          })),
      ),
    });
    // A large, one-operation cohort across all twelve places exercises
    // normalization and the committed in-operation replay subcursors.
    for (const [i, place] of places.entries())
      append(2 + i, 'placement', {
        tuning: { key: key(place), value: { kind: 'channel', ...defaultGaps } },
      });
    const cutoff = places.length + 2;
    append(cutoff, 'placement', { facts });
    if (switchViewer)
      db.transaction((tx) =>
        tx.db.run(sql`CREATE TRIGGER hold_authority_bootstrap
        BEFORE UPDATE ON conversation_replay_build
        WHEN OLD.viewer='UREPLACEMENT' AND OLD.phase<>'abandon' AND NEW.phase<>'abandon'
        AND NOT EXISTS (
          SELECT 1 FROM source_place_access WHERE viewer='UREPLACEMENT' AND place='FIXTURE0'
          AND json_extract(source_version,'$.sequence')=2
        ) BEGIN SELECT RAISE(ABORT, 'fixture holds replacement viewer'); END`),
      );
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
    const revokedPlace = places[0]!;
    const revokedMessages = new Set(
      facts
        .filter(({ placeId }) => placeId === revokedPlace)
        .map(({ id }) => id),
    );
    const revoked = legacy.rows.filter(({ members }) =>
      revokedMessages.has(members[0]!),
    );
    const unaffected = legacy.rows.filter(
      ({ members }) => !revokedMessages.has(members[0]!),
    );
    return {
      cutoff,
      address: legacy.rows[0]!.id,
      rebuild: {
        revokedPlace,
        revoked: revoked.map(({ id }) => 'r-' + id),
        unaffected: unaffected.map(({ id }) => 'r-' + id),
      },
      installLegacy(rebuild = false) {
        const installed = new ApplicationDatabase(filename);
        try {
          installed.transaction((tx) => {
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
            // Legacy rows include their permission witnesses; the action
            // guard must not infer ownership from the placement alone.
            tx.db
              .run(sql`INSERT INTO material_state(material_ref,current_version,accessible,source_id)
              VALUES (${'conversation-source-access:' + sourceId},1,1,${sourceId})`);
            tx.db
              .run(sql`INSERT INTO material_state(material_ref,current_version,accessible,source_id)
              SELECT value,1,1,${sourceId}
              FROM json_each(${JSON.stringify(legacy.rows.map(({ id }) => rowMaterial('r-' + id)))})`);
            // #86 persisted these indexes independently of its replay blob.
            // With no evaluation or opened state, only All has members.
            for (const key of builtinKeys) {
              const { id, ownerId, ...definition } = builtinDefinition(
                viewOwner,
                key,
              );
              tx.db
                .run(sql`INSERT INTO views(id,owner_id,builtin_key,definition_json)
                VALUES (${id},${ownerId},${key},${JSON.stringify(definition)})`);
              tx.db
                .run(sql`INSERT INTO view_projection_state(view_id,ready,input_revision,applied_revision)
                VALUES (${id},1,1,1)`);
              if (key === 'all')
                tx.db
                  .run(sql`INSERT INTO view_membership(view_id,item_kind,item_id,ordinal,unread)
                  SELECT ${id},'conversation','r-' || value,key,0
                  FROM json_each(${JSON.stringify(legacy.rows.map(({ id }) => id).sort())})`);
            }
            tx.db
              .run(sql`CREATE TRIGGER hold_upgrade_conversion BEFORE UPDATE ON conversation_replay_build
          WHEN OLD.phase <> 'abandon' AND NEW.phase <> 'abandon'
          ${
            rebuild
              ? sql`AND (
            (OLD.id=1 AND OLD.phase='stage' AND json_extract(nullif(OLD.after,''),'$.offset')>0)
            OR (OLD.id<>1 AND NOT EXISTS (SELECT 1 FROM action_requests WHERE identity='action-during-warm-rebuild'))
          )`
              : sql``
          }
          BEGIN SELECT RAISE(ABORT, 'fixture holds generation conversion'); END`);
          });
        } finally {
          installed.close();
        }
      },
    };
  } finally {
    db.close();
  }
}

function replayHead(filename: string, owner = viewer) {
  return query<{
    serving: number;
    position: number;
    retainsLegacy: number;
    activeBuild: number | null;
    action: number;
  }>(
    filename,
    `SELECT serving, position, retains_legacy AS retainsLegacy,
      active_build AS activeBuild, action_position AS action
      FROM conversation_viewer_head WHERE viewer=?`,
    owner,
  )[0];
}

function availability(client: Awaited<ReturnType<typeof launchHistory>>) {
  const browse = () =>
    client.sdk.getViewSnapshot({
      params: { viewId: 'local-all' },
      signal: AbortSignal.timeout(5_000),
    });
  const detail = (id: string) =>
    client.sdk.getItemAttention({
      params: { id },
      query: { includeChoiceState: 'true' },
      signal: AbortSignal.timeout(5_000),
    });
  const markDone = async (id: string) => {
    const start = performance.now();
    const done = await client.sdk.markItemDone({
      params: { id },
      body: { scopeVersion: (await detail(id)).scopeVersion },
      signal: AbortSignal.timeout(5_000),
    });
    expect(done.items[0]?.itemId).toBe(id);
    expect(performance.now() - start).toBeLessThanOrEqual(5_000);
  };
  return { browse, detail, markDone };
}

for (const mode of ['warm', 'cold'] as const)
  test.runIf(process.env.ACCOMPLICE_TEST_REPLAY_AVAILABILITY === '1')(
    mode +
      ' upgrade serves a 1,500-conversation installed workspace through authenticated Browse and actions',
    async () => {
      const f = await fixture(true);
      const warm = mode === 'warm';
      const {
        cutoff,
        address: known,
        installLegacy,
      } = installedWorkspace(f.filename);
      if (warm) installLegacy();
      const client = await launchHistory(f);
      const readyAt = performance.now();
      const head = () => replayHead(f.filename);
      const { browse, markDone } = availability(client);
      try {
        if (warm) {
          await waitFor(
            () => {
              const state = head();
              return state?.retainsLegacy && state.activeBuild
                ? state
                : undefined;
            },
            {
              description: 'generation-zero registration with conversion held',
              deadlineMs: 5_000,
              intervalMs: 10,
            },
          );
          expect(head()).toMatchObject({
            serving: 0,
            position: cutoff,
            retainsLegacy: 1,
            activeBuild: expect.any(Number),
          });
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
        const logBeforeBrowse =
          query<{ head: number }>(
            f.filename,
            'SELECT max(position) AS head FROM change_log',
          )[0]?.head ?? 0;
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
                mode +
                  ' Browse rejected: ' +
                  client.snapshotWarnings.join(', ') +
                  '; commits: ' +
                  JSON.stringify(
                    query(
                      f.filename,
                      `SELECT kind, count(*) AS entries FROM change_log
                     WHERE position>? GROUP BY kind`,
                      logBeforeBrowse,
                    ),
                  ),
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
        if (warm) expect(snapshot.items).toHaveLength(conversationCount);
        await markDone(warm ? 'r-' + known : snapshot.items[0]!.itemRef.id);
        expect(client.storageUnavailable).toEqual([]);
        if (warm)
          expect(head()).toMatchObject({ serving: 0, retainsLegacy: 1 });
      } finally {
        await client.stop();
      }
    },
    45_000,
  );

test.runIf(process.env.ACCOMPLICE_TEST_REPLAY_AVAILABILITY === '1')(
  'a concurrent revocation fences a held generation and preserves unaffected Browse and actions during warm rebuild',
  async () => {
    const f = await fixture(true);
    const { cutoff, installLegacy, rebuild } = installedWorkspace(f.filename);
    installLegacy(true);
    const client = await launchHistory(f);
    const head = () => replayHead(f.filename);
    const { browse, detail } = availability(client);
    const choose = (id: string, scopeVersion: string, identity: string) =>
      client.request(
        '/v1/items/' + id + '/done',
        'POST',
        { scopeVersion },
        identity,
      );
    const gone = rebuild.revoked[0]!;
    const kept = rebuild.unaffected[0]!;
    try {
      await waitFor(
        () =>
          head()?.activeBuild === 1 &&
          query(
            f.filename,
            'SELECT 1 FROM conversation_versioned_facts WHERE from_generation=1 LIMIT 1',
          ).length
            ? true
            : undefined,
        {
          description:
            'the original conversion to commit a private output page',
          deadlineMs: 5_000,
          intervalMs: 10,
        },
      );
      const revokedToken = (await detail(gone)).scopeVersion;
      const keptToken = (await detail(kept)).scopeVersion;
      const revokedAt = performance.now();
      await client.applyPlaceAccess({
        place: { sourceId, identifier: rebuild.revokedPlace },
        viewer,
        visible: false,
        sourceVersion: { kind: 'snapshot', sequence: 2 },
      });
      const snapshot = await browse();
      expect(performance.now() - revokedAt).toBeLessThanOrEqual(5_000);
      expect(snapshot.items.map(({ itemRef }) => itemRef.id).sort()).toEqual(
        [...rebuild.unaffected].sort(),
      );
      const replacement = await waitFor(
        () => {
          const build = head()?.activeBuild;
          return build && build > 1 ? build : undefined;
        },
        {
          description:
            'the abandoned conversion to hand over to a fenced rebuild',
          deadlineMs: 5_000,
          intervalMs: 10,
        },
      );
      expect(head()).toMatchObject({
        serving: 0,
        position: cutoff,
        activeBuild: replacement,
      });
      const deniedID = 'withdrawn-scope-does-not-get-a-receipt';
      expect([404, 409]).toContain(
        (await choose(gone, revokedToken, deniedID)).status,
      );
      expect(
        query(
          f.filename,
          'SELECT identity FROM action_requests WHERE identity=?',
          deniedID,
        ),
      ).toEqual([]);
      expect(head()).toMatchObject({ serving: 0, activeBuild: replacement });
      const actionAt = performance.now();
      expect(await choose(kept, keptToken, releaseWarmRebuild)).toMatchObject({
        status: 200,
      });
      expect(performance.now() - actionAt).toBeLessThanOrEqual(5_000);
      expect(
        query(
          f.filename,
          'SELECT identity FROM action_requests WHERE identity=?',
          releaseWarmRebuild,
        ),
      ).toEqual([{ identity: releaseWarmRebuild }]);
      // The valid receipt releases the synthetic barrier. Measure from
      // invalidation, not the point at which the rebuild becomes runnable.
      await waitFor(
        () => {
          const state = head();
          return state &&
            state.serving >= replacement &&
            state.position > cutoff
            ? state
            : undefined;
        },
        {
          description: 'the replacement at newer authority to promote',
          deadlineMs: 30_000 - (performance.now() - revokedAt),
          intervalMs: 20,
        },
      );
      expect(performance.now() - revokedAt).toBeLessThanOrEqual(30_000);
      expect(
        query<{ id: string }>(
          f.filename,
          "SELECT 'r-' || address AS id FROM conversation_serving_rows ORDER BY address",
        ).map(({ id }) => id),
      ).toEqual([...rebuild.unaffected].sort());
      expect(client.storageUnavailable).toEqual([]);
    } finally {
      await client.stop();
    }
  },
  45_000,
);

test.runIf(process.env.ACCOMPLICE_TEST_REPLAY_AVAILABILITY === '1')(
  'a viewer replacement enters cold rebuild after promotion and never serves the prior binding',
  async () => {
    const f = await fixture(true);
    const { rebuild } = installedWorkspace(f.filename, true);
    const client = await launchHistory(f);
    const head = (owner: string) => replayHead(f.filename, owner);
    const { browse, detail, markDone } = availability(client);
    try {
      await waitFor(() => head(viewer)?.serving || undefined, {
        description: 'the original viewer to have a serving cut',
        deadlineMs: 30_000,
        intervalMs: 20,
      });
      const nonemptyBrowse = (description: string) =>
        waitFor(
          async () => {
            try {
              const snapshot = await browse();
              return snapshot.items.length ? snapshot : undefined;
            } catch (error) {
              if (
                error instanceof ApiError &&
                error.code === 'view_catching_up'
              )
                return;
              throw error;
            }
          },
          { description, deadlineMs: 5_000, intervalMs: 20 },
        );
      const before = await nonemptyBrowse(
        'the original viewer to serve Browse',
      );
      const oldItem = before.items[0]!.itemRef.id;
      const token = (await detail(oldItem)).scopeVersion;
      const invalidatedAt = performance.now();
      await client.replaceViewer(replacementViewer);
      await expect(browse()).rejects.toMatchObject({
        code: 'view_catching_up',
      });
      const identity = 'old-scope-has-no-cold-rebuild-receipt';
      expect(
        await client.request(
          '/v1/items/' + oldItem + '/done',
          'POST',
          { scopeVersion: token },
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
      // Release the test barrier with a same-permission observation. It does
      // not advance the replay ledger or restart the invalidation timer.
      await client.applyPlaceAccess({
        place: { sourceId, identifier: places[0]! },
        viewer: replacementViewer,
        visible: true,
        sourceVersion: { kind: 'snapshot', sequence: 2 },
      });
      await waitFor(() => head(replacementViewer)?.serving || undefined, {
        description: 'the replacement viewer to leave cold rebuild',
        deadlineMs: 30_000 - (performance.now() - invalidatedAt),
        intervalMs: 20,
      });
      expect(performance.now() - invalidatedAt).toBeLessThanOrEqual(30_000);
      const browseAt = performance.now();
      const after = await nonemptyBrowse(
        'the new binding to serve Browse after promotion',
      );
      expect(performance.now() - browseAt).toBeLessThanOrEqual(5_000);
      const prior = new Set([...rebuild.unaffected, ...rebuild.revoked]);
      expect(after.items.every(({ itemRef }) => !prior.has(itemRef.id))).toBe(
        true,
      );
      await markDone(after.items[0]!.itemRef.id);
      expect(client.storageUnavailable).toEqual([]);
    } finally {
      await client.stop();
    }
  },
  75_000,
);
