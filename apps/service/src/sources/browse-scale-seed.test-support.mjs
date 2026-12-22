// Offline templates only. Use the real ledger append (including routing),
// serving projection and view writer without scheduling network intake.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import {
  Conversations,
  browseCoverage,
  certifyBrowseRouting,
  currentConversationBinding,
  currentConversationPublication,
  currentConversationAddress,
  registerConversationTuning,
  rowItemId,
} from '@accomplice/conversations';
import {
  fact,
  recordOperation,
} from '../../../../packages/conversations/dist/identity/storage.js';
import { project } from '../../../../packages/conversations/dist/visibility/replay.js';
import { cutPart } from '../../../../packages/conversations/dist/units/boundaries.js';
import { blocked, Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  placeMaterial,
  registerSourceChanges,
  sourceMessages,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
  readLogHead,
} from '@accomplice/store';
import { viewMembers, viewOwner, viewSettled } from '@accomplice/views';
import { attachConversationViews } from '../../dist/view-writer.js';
import { setTimeout as sleep } from 'node:timers/promises';

export const sourceId = 'synthetic-browse-scale';
export const viewer = 'UBROWSE';
export const privatePlace = 'CBROWSEPRIVATE';
export const privateText = 'Invented private diagnostic witness';
const all = 'local-all';
const small = 'local-catch-up';
const keyOf = (place) => JSON.stringify([sourceId, place]);
const gaps = (revision = 0) => ({
  kind: 'channel',
  runGapMs: 60_000 + (revision % 2) * 30_000,
  dmSegmentGapMs: 120_000,
});

function writer(path, now) {
  const db = new ApplicationDatabase(path);
  registerSourceChanges(db);
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs);
  properties.registerItemKind(
    'participant',
    ({ itemId }) => 'source-account:' + itemId,
  );
  const records = new CommonRecords(db, properties, jobs);
  const registry = new NamespaceRegistry();
  registerConversationTuning(registry);
  return {
    db,
    jobs,
    properties,
    records,
    attachViews() {
      const formation = new Conversations(
        db,
        jobs,
        records,
        properties,
        new ConfigurationStore(db, registry),
        () => undefined,
        () => now,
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
      properties.seal();
      return { formation, views };
    },
  };
}

export function recordAccess(records, tx, place, visible, sequence, now) {
  records.access(
    tx,
    {
      place: { sourceId, identifier: place },
      viewer,
      visible,
      sourceVersion: { kind: 'snapshot', sequence },
    },
    now,
  );
}

export async function makeTemplate(path, mode, setupDeadline) {
  const started = performance.now();
  const checkSetup = (step) =>
    assert.ok(performance.now() < setupDeadline, 'setup deadline: ' + step);
  const setupProgress = (phase) =>
    console.log(
      JSON.stringify({ phase, mode, elapsedMs: performance.now() - started }),
    );
  const now = Date.now();
  const controls = mode === 'padded' ? 1500 : mode === 'baseline' ? 1 : 0;
  const large = mode === 'large';
  const remote = large
    ? Array.from({ length: 24 }, (_, i) => 'CRETIRE' + i)
    : [];
  const { db, jobs, properties, records, attachViews } = writer(path, now);
  const messages = new Map();
  const bodies = new Map();
  const controlPairs = [];
  const visible = [];
  const append = (tx, kind, reason, delta) =>
    recordOperation(tx, kind, reason, now, [], delta);
  function place(tx, identifier, batches, secret = false, control = false) {
    const place = { sourceId, identifier };
    recordAccess(records, tx, identifier, true, 1, now);
    records.place(
      tx,
      {
        ...place,
        type: secret ? 'private-channel' : 'channel',
        name: secret ? privateText : 'Synthetic ' + identifier,
        link: null,
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
      now,
      viewer,
    );
    const groups = [];
    const settledInputs = [];
    for (const [prefix, count, start] of batches) {
      const members = [];
      for (let i = 0; i < count; i++) {
        const sourceTime = start + 1000 * i;
        const timestamp = (sourceTime / 1000).toFixed(6);
        const text = prefix + ' message ' + i;
        const address = identifier + '/' + timestamp;
        const sourceVersion = { kind: 'original', observation: 1 };
        let id;
        if (control && i !== 0) {
          id = randomUUID();
          settledInputs.push({
            id,
            sourceId,
            identifier: address,
            placeId: identifier,
            timestamp,
            sourceTime,
            sourceVersion,
            materialVersion: 1,
            observation: 1,
            deleted: false,
            text,
            mentions: [],
            links: [],
            reactions: [],
            attachmentNames: [],
          });
        } else {
          ({ id } = records.message(
            tx,
            {
              sourceId,
              place,
              identifier: address,
              timestamp,
              sourceTime,
              link: null,
              sourceVersion,
              markup: { text, links: [], mentions: [], references: [] },
              // Only the large case opens message previews. Supply a pair
              // through the normal writer for its synthetic plain text.
              ...(large && {
                body: {
                  original: { text },
                  normalize: (original) => ({
                    markdown: original.text,
                    translation: { occurrences: [] },
                    context: {},
                  }),
                },
              }),
            },
            now,
            viewer,
          ));
        }
        members.push(id);
        bodies.set(id, { id, text, at: sourceTime, author: null });
      }
      groups.push(members);
    }
    if (settledInputs.length) {
      // The control cohorts already have their source messages at setup time.
      // Keep both actual proof witnesses on the normal ingestion path and
      // bulk-load the remaining original records. The ledger, routing, views,
      // and all timed reads still run through the production paths.
      tx.db.insert(sourceMessages).values(settledInputs).run();
      const refs = settledInputs.map(({ id }) => `source-message:${id}`);
      const visibility = placeMaterial(place);
      for (const ref of refs) {
        properties.bindSourceMaterial(tx, ref, sourceId, visibility);
        properties.materialChanged(tx, ref, 1);
      }
      properties.materialAccessGained(tx, refs);
    }
    messages.set(identifier, groups);
  }
  function repeatTuning(places, batchSize = 32) {
    for (const [place, count] of places) {
      for (let start = 0; start < count; start += batchSize) {
        checkSetup('record ' + place + ' tuning ' + start);
        db.transaction((tx) => {
          for (let i = start; i < Math.min(start + batchSize, count); i++) {
            const value = gaps(i + 1);
            // One old merge/split at a real pause boundary. The next tuning
            // revision withdraws it, so final grouping alone cannot prove birth.
            if (place === 'CA' && i === count - 2) value.runGapMs = 120_000;
            append(tx, 'placement', 'tuning', {
              tuning: { key: keyOf(place), value },
            });
          }
        });
      }
    }
  }
  let original,
    merged,
    published,
    witness,
    selected,
    closureOperations,
    shape,
    beforeHead;
  try {
    db.migrate();
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'TBROWSE',
          workspaceName: 'Synthetic Browse',
          workspaceDomain: 'synthetic',
          slackUserId: viewer,
          slackUserDisplayName: null,
          appId: 'ABROWSE',
          grantedScopes: [],
        },
        now,
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(now), now);
      place(tx, 'CA', [
        ['Public A', 3, now - 7_200_000],
        ...(large
          ? [
              ['Busy place', 64, now - 6_000_000],
              ['Late busy run', 64, now - 5_830_000],
            ]
          : []),
      ]);
      place(tx, 'CB', [['Public B', 3, now - 3_600_000]]);
      place(tx, privatePlace, [[privateText, 1, now - 5_000]], true);
      for (const identifier of remote)
        place(tx, identifier, [
          ['Retired neighbor ' + identifier, 7, now - 5_400_000],
        ]);
      if (mode === 'padded') place(tx, 'CUNRELATED', []);
    });
    for (let start = 0; start < controls; start += 16) {
      checkSetup('source records ' + start);
      db.transaction((tx) => {
        for (let i = start; i < Math.min(start + 16, controls); i++)
          place(
            tx,
            'CCONTROL' + i,
            [
              ['Control left ' + i, 4, now - 10_800_000],
              [
                'Control right ' + i,
                3,
                i === 0 ? now - 2_000 : now - 9_000_000,
              ],
            ],
            false,
            true,
          );
      });
    }
    setupProgress('setup-source-records');
    const { formation, views } = attachViews();
    const structuralFacts = new Map();
    const placeIds = [...messages.keys()];
    for (let at = 0; at < placeIds.length; at += 32)
      db.transaction((tx) => {
        for (const id of placeIds.slice(at, at + 32))
          append(tx, 'visibility', 'place-access', {
            access: [{ key: keyOf(id), viewer, visible: true }],
          });
      });
    for (let at = 0; at < placeIds.length; at += 32) {
      checkSetup('record structural facts ' + at);
      db.transaction((tx) => {
        for (const place of placeIds.slice(at, at + 32)) {
          const groups = messages.get(place);
          const rows = tx.db
            .all(
              sql`
          SELECT id, source_id AS sourceId, place_id AS placeId, identifier,
            timestamp, parent_id AS parentId, material_version AS materialVersion,
            deleted, source_version AS sourceVersion
          FROM source_messages WHERE source_id = ${sourceId} AND place_id = ${place}
        `,
            )
            .map((row) =>
              fact(
                { ...row, sourceVersion: JSON.parse(row.sourceVersion) },
                null,
              ),
            );
          for (const row of rows) structuralFacts.set(row.id, row);
          for (let i = 0; i < rows.length || i === 0; i += 32)
            append(tx, 'placement', 'source-messages', {
              facts: rows.slice(i, i + 32),
              ...(i === 0 && { tuning: { key: keyOf(place), value: gaps() } }),
            });
          for (const group of groups)
            if (place !== privatePlace) visible.push(group);
        }
      });
    }
    setupProgress('setup-structural-facts');
    if (mode === 'padded') {
      // This creates an offline seed, so group more appends per transaction.
      // Keep each tuning change as its own routed ledger operation.
      repeatTuning([['CUNRELATED', 32_769]], 256);
    }
    witness = messages.get(privatePlace)[0][0];
    const [a, b] = ['CA', 'CB'].map((place) => messages.get(place)[0]);
    const proof = (tx, id) =>
      properties.captureLastKnownMaterial(tx, 'source-message:' + id);
    // Record closed edges and withdrawn multi-place model cuts through the
    // same ledger path as the writer. Keep all 24 historical links inactive at P.
    for (const [i, neighbor] of remote.entries()) {
      if (i === 18) {
        // Space the historical relations across the busy history. Six cut
        // withdrawals still follow the full prefix and require the genuine
        // replay path on both the setup writer and the cold reader.
        repeatTuning([['CA', 16_384], ...remote.map((id) => [id, 768])]);
      }
      const cohort = messages.get(neighbor)[0];
      const id = 'retired-relation-' + i;
      db.transaction((tx) => {
        const evidence = [[proof(tx, cohort[0])]];
        if (i < 12) {
          append(tx, 'merge', 'explicit-join', {
            opened: [{ id, left: a, right: cohort, proof: evidence }],
          });
          append(tx, 'split', 'explicit-split', { closed: [id] });
        } else {
          append(tx, 'split', 'grouping-cut', {
            cutVersion: 1,
            modelCuts: [{ id, cohort: [a[0], ...cohort], proof: evidence }],
            facts: [
              {
                ...structuralFacts.get(a[0]),
                part: cutPart(null, id + ':0', 0),
              },
              ...cohort.map((m) => ({
                ...structuralFacts.get(m),
                part: cutPart(null, id + ':0', 1),
              })),
            ],
          });
          append(tx, 'split', 'grouping-cut-withdrawn', {
            withdrawnCuts: [id],
            facts: [a[0], ...cohort].map((m) => structuralFacts.get(m)),
          });
        }
      });
    }
    setupProgress('setup-tuning-and-history');
    for (let at = 0; at < controls; at += 32) {
      checkSetup('record control joins ' + at);
      db.transaction((tx) => {
        for (let i = at; i < Math.min(at + 32, controls); i++) {
          const [left, right] = messages.get('CCONTROL' + i);
          controlPairs.push([...left, ...right]);
          append(tx, 'merge', 'explicit-join', {
            opened: [
              {
                id: 'control-' + i,
                left,
                right,
                proof: [[proof(tx, left[0])], [proof(tx, right[0])]],
              },
            ],
          });
        }
      });
    }
    const address = (db, message) => {
      const id = currentConversationAddress(
        db,
        currentConversationBinding(db),
        message,
      );
      assert.ok(id, 'expected a serving address');
      return rowItemId(id);
    };
    checkSetup('before projection');
    setupProgress('setup-projection');
    db.transaction((tx) => project(tx, viewer));
    original = db.readCommitted((db) =>
      [a, b].map((cohort) => ({
        ref: address(db, cohort[0]),
        members: cohort.map((id) => bodies.get(id)),
      })),
    );
    assert.notEqual(original[0].ref, original[1].ref);
    db.transaction((tx) => {
      append(tx, 'merge', 'explicit-join', {
        opened: [
          {
            id: 'diagnostic-edge',
            left: a,
            right: b,
            proof: [[proof(tx, witness)]],
          },
        ],
      });
      project(tx, viewer);
      views.sourceChanged(tx);
    });
    merged = db.readCommitted((db) => address(db, a[0]));
    assert.equal(merged, original[0].ref);
    assert.equal(
      db.readCommitted((db) => address(db, b[0])),
      merged,
    );
    published = db.readCommitted(currentConversationPublication);
    assert.equal(db.readCommitted(browseCoverage).through, published);
    shape = db.readCommitted((db) => ({
      messages: db.get(sql`SELECT count(*) AS n FROM source_messages`).n,
      unrelated: db.get(sql`
        SELECT count(DISTINCT sequence) AS n FROM browse_routing_entries WHERE place = ${keyOf('CUNRELATED')}
      `).n,
      links: db.get(sql`SELECT count(*) AS n FROM browse_routing_links`).n,
      controlJoins: db.get(sql`
        SELECT count(*) AS n FROM conversation_history
        WHERE kind = 'merge' AND json_array_length(delta, '$.opened[0].proof') = 2
      `).n,
    }));
    assert.equal(shape.controlJoins, controls);
    if (mode === 'padded') {
      assert.ok(shape.messages >= 10_507);
      assert.ok(shape.unrelated > 32_768);
    }
    if (large) {
      assert.equal(shape.links, 50);
      const structuralByPlace = db.readCommitted(
        (db) =>
          new Map(
            db
              .all(
                sql`
        SELECT place, count(DISTINCT sequence) AS operations FROM browse_routing_entries
        WHERE kind IN ('tuning', 'facts', 'opened', 'closed', 'modelCuts', 'withdrawnCuts')
        GROUP BY place
      `,
              )
              .map(({ place, operations }) => [place, operations]),
          ),
      );
      assert.ok(structuralByPlace.get(keyOf('CA')) >= 16_384);
      for (const id of remote)
        assert.ok(structuralByPlace.get(keyOf(id)) >= 768);
      closureOperations = db.readCommitted(
        (db) =>
          db.get(sql`
        SELECT count(DISTINCT sequence) AS n FROM browse_routing_entries
        WHERE kind IN ('tuning', 'facts', 'opened', 'closed', 'modelCuts', 'withdrawnCuts')
           AND place <> ${keyOf(privatePlace)}
      `).n,
      );
      assert.ok(closureOperations >= 34_816);
    }
    setupProgress('setup-view-reconciliation');
    jobs.start();
    const settled = async (db, description) => {
      while (!db.readCommitted((db) => viewSettled(db, viewOwner))) {
        checkSetup(description);
        await sleep(10);
      }
    };
    await settled(db, 'scale view reconciliation');
    setupProgress('setup-views-settled');
    if (controls) {
      selected = db.readCommitted((db) => address(db, controlPairs[0][0]));
      db.transaction((tx) => {
        assert.ok(formation.materializeViewRules(tx, selected.slice(2)));
        const filter = JSON.stringify({
          match: 'allOf',
          conditions: [
            {
              property: 'lastActivityAt',
              operator: 'after',
              operands: [now - 2_001],
            },
          ],
        });
        tx.db.run(
          sql`UPDATE views SET definition_json = json_set(definition_json, '$.filter', json(${filter})) WHERE id = ${small}`,
        );
        assert.equal(
          views.patch(tx, small, { rowProperties: ['title', 'lastActivityAt'] })
            .kind,
          'saved',
        );
      });
      await settled(db, 'scale view reconciliation');
      assert.deepEqual(
        db.readCommitted((db) =>
          viewMembers(db, small).map(({ itemId }) => itemId),
        ),
        [selected],
      );
    }
    const before = db.readCommitted((db) =>
      viewMembers(db, all).map(({ itemId }) => itemId),
    );
    assert.equal(before.length, controls + remote.length + (large ? 4 : 2));
    // The held run is a fixture barrier; placement and access are real. There
    // is no writer in the HTTP probes that could complete the parked replay.
    db.transaction((tx) => {
      tx.db.run(sql`INSERT INTO slack_history_run
        (id, source_id, from_ms, to_ms, depth, phase, window_ms, window_to_ms, discovery_complete)
        VALUES ('scale-held', ${sourceId}, 0, 10, 30, 'history', 0, 10, 1)`);
    });
    checkSetup('joined template');
    await jobs.stop();
    beforeHead = db.readCommitted(readLogHead).head;
    db.close();
    copyFileSync(path, path + '.before');

    const held = writer(path, now);
    try {
      held.attachViews();
      held.db.transaction((tx) =>
        recordAccess(held.records, tx, privatePlace, false, 2, now),
      );
      held.jobs.start();
      await settled(held.db, 'held view reconciliation');
      assert.equal(
        held.db.readCommitted(currentConversationPublication),
        published,
      );
      held.db.transaction(certifyBrowseRouting);
    } finally {
      await held.jobs.stop();
      held.db.close();
    }

    setupProgress('setup-oracle');
    copyFileSync(path, path + '.oracle');
    const oracle = writer(path + '.oracle', now);
    let refs;
    try {
      oracle.attachViews();
      const rows = oracle.db.transaction((tx) => project(tx, viewer));
      const joinedMembers = new Set(controlPairs.flat());
      const expected = [
        ...visible.filter((group) => !joinedMembers.has(group[0])),
        ...controlPairs,
      ];
      const cohorts = (items) =>
        items.map((members) => [...members].sort().join(',')).sort();
      assert.deepEqual(
        cohorts(rows.map((row) => row.members)),
        cohorts(expected),
      );
      refs = rows.map(({ id }) => rowItemId(id)).sort();
      for (const { ref, members } of original)
        assert.equal(
          oracle.db.readCommitted((db) => address(db, members[0].id)),
          ref,
        );
      for (const place of remote)
        assert.ok(
          refs.includes(
            oracle.db.readCommitted((db) =>
              address(db, messages.get(place)[0][0]),
            ),
          ),
        );
    } finally {
      oracle.db.close();
    }
    checkSetup('full replay oracle');
    console.log(
      JSON.stringify({
        phase: 'setup',
        mode,
        ...shape,
        closureOperations,
        elapsedMs: performance.now() - started,
      }),
    );
    const fence = new ApplicationDatabase(path, Date.now, { readonly: true });
    try {
      return {
        refs,
        original,
        before,
        beforeHead,
        merged,
        published,
        witness,
        selected,
        places: remote.length + 2,
        closureOperations,
        now,
        head: fence.readCommitted(readLogHead).head,
      };
    } finally {
      fence.close();
    }
  } finally {
    await jobs.stop();
    db.close();
  }
}
