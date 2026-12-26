import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { selectRevision, type AiFetch } from '@accomplice/ai';
import { conversationOutputBudget } from '@accomplice/conversations';
import {
  SlackEmojiJob,
  SlackSession,
  checkEmojiImage,
} from '@accomplice/source-slack';
import {
  trackPreviewContentChanges,
  type DatabaseTransaction,
} from '@accomplice/store';
import { AiDispatchWriter, AiJobs } from '../ai-jobs.js';
import { broker } from '../ai-broker.js';
import { generatedReferenceFixture } from './generated-references.test-support.js';

const asset = 'https://emoji.slack-edge.com/made-up/shipit.gif';
const changedAsset = 'https://emoji.slack-edge.com/made-up/shipit-v2.gif';
const gif = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
  'base64',
);
const replacement = Buffer.from(gif);
replacement[13] = 128; // A different color in the same valid raster.
const tasks = ['conversation-properties', 'conversation-summary'] as const;
const title = 'Ready to ship';
const summary = 'A release is ready.';
const model = 'claude-haiku-4-5-20251001';
const credential = 'imaginary-credential';
const target = {
  kind: 'remote',
  endpointId: 'anthropic-default',
  protocol: 'anthropic-messages',
  credentialId: credential,
  allowInsecureLoopback: false,
  baseAddress: 'https://api.anthropic.com',
};

function selectProfile({ db }: DatabaseTransaction, number: number) {
  const revision = 'fast:' + number;
  db.run(sql`INSERT INTO ai_profile_revisions
    (id, profile_id, revision_number, name, created_at_ms, model, settings, target, endpoint_id)
    VALUES (${revision}, 'fast', ${number}, 'Fixture', 1, ${model}, '{}', ${JSON.stringify(target)}, ${target.endpointId})`);
  db.run(sql`INSERT INTO ai_target_checks
    (revision_id, endpoint_version, credential_version, checked_at_ms, status, model_verified)
    VALUES (${revision}, 1, 1, 1, 'valid', 1)`);
  db.run(
    sql`UPDATE ai_profiles SET current_revision_id=${revision} WHERE id='fast'`,
  );
}

test('emoji publication and replacement leave provider input, estimate and settled model state unchanged', async () => {
  const wire: { task: (typeof tasks)[number]; bytes: string }[] = [];
  const fetch = vi.fn<AiFetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    expect(url.href).toBe('https://api.anthropic.com/v1/messages');
    const bytes = String(init?.body);
    const body = JSON.parse(bytes);
    const prompt = body.messages[0].content as string;
    const task = prompt.startsWith('Conversation task conversation-summary')
      ? 'conversation-summary'
      : 'conversation-properties';
    expect(prompt).toContain('Conversation task ' + task);
    wire.push({ task, bytes });
    const answer =
      task === 'conversation-summary'
        ? { summary }
        : { title, state: 'Ready', outcome: null, progress: null, mover: [] };
    return Response.json({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(answer) }],
      // A deterministic fake meter derived from the actual provider input.
      // AiJobs computes and records the ordinary Anthropic list-price estimate.
      usage: {
        input_tokens: Buffer.byteLength(bytes),
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    });
  });
  let addressInCatalog: string | undefined;
  let emoji!: SlackEmojiJob;
  const f = generatedReferenceFixture(
    (db, jobs) => {
      jobs.defineDestination('slack.emoji.list', {
        ratePerSecond: 0.25,
        burst: 1,
        maxInFlight: 1,
      });
      emoji = new SlackEmojiJob(
        new SlackSession(
          db,
          () => 'fixture-slot',
          async () => ({
            kind: 'page',
            page: {
              method: 'emoji.list',
              names: addressInCatalog ? { shipit: addressInCatalog } : {},
            },
          }),
          Date.now,
        ),
        jobs,
        async (address) => ({
          kind: 'picture',
          image: checkEmojiImage(address === asset ? gif : replacement)!,
          validators: { etag: null, modified: null },
        }),
      );
      const dispatch = new AiDispatchWriter(db, jobs);
      const ai = new AiJobs(
        db,
        jobs,
        broker(
          {
            aiInspect: async (request) => dispatch.inspect(request),
            aiBegin: async (request) => dispatch.begin(request),
          },
          { readAi: async () => 'fake-provider-secret' },
          fetch,
        ),
        dispatch,
      );
      return async (job, task, prompt, schema, guards, payload) => {
        const result = await ai.generateStructured(
          job,
          task,
          prompt,
          schema,
          guards,
          payload,
          undefined,
          conversationOutputBudget,
        );
        if (result.kind !== 'result') return result;
        return {
          ...result,
          provenance: {
            task,
            provider: target.protocol,
            model: result.provenance.model,
            profileId: result.provenance.profileId,
            profileRevision: result.provenance.revisionNumber,
          },
        };
      };
    },
    undefined,
    {
      modelConfigured: () => true,
      selectRoute: (db, job, task) => {
        const revision = selectRevision(db, job, task).revision;
        return (
          revision && {
            profileId: revision.profileId,
            profileRevision: revision.revisionNumber,
          }
        );
      },
    },
  );
  try {
    f.db.loadVectorExtension();
    const message = f.post(1);
    f.db.transaction((tx) => {
      const { db } = tx;
      db.run(sql`INSERT INTO ai_credentials (id, name, secret_ref, key_present, status)
        VALUES (${credential}, 'Fixture', 'ai:fixture', 1, 'valid')`);
      db.run(sql`UPDATE ai_endpoints SET credential_id=${credential}, status='valid'
        WHERE id=${target.endpointId}`);
      db.run(
        sql`UPDATE ai_routes SET profile_id='fast' WHERE task='conversation-summary'`,
      );
      selectProfile(tx, 2);
      db.run(
        sql`UPDATE slack_connections SET granted_scopes='["emoji:read"]' WHERE source_id=${f.sourceId}`,
      );
      db.run(
        sql`UPDATE source_places SET externally_shared=0 WHERE source_id=${f.sourceId}`,
      );
      db.run(
        sql`INSERT INTO source_emoji (id, shortcode, workspace_id) VALUES ('shipit-anchor', 'shipit', 'T1')`,
      );
      db.run(sql`UPDATE source_message_bodies SET
        markdown='Ready ![:shipit:](accomplice://emoji/shipit-anchor)',
        evidence=json_set(evidence, '$.context', json(${JSON.stringify({
          sourceId: f.sourceId,
          workspaceId: 'T1',
          placeId: 'C1',
          place: { is_ext_shared: false },
        })}), '$.translation.occurrences', json(${JSON.stringify([
          {
            kind: 'emoji',
            shortcode: 'shipit',
            target: { kind: 'emoji', id: 'shipit-anchor' },
          },
        ])}))
        WHERE message_id=${message}`);
    });

    trackPreviewContentChanges(f.db, [], () => []);
    const address = f.address(message);
    const item = { itemKind: 'conversation', itemId: 'r-' + address };
    f.jobs.start();
    await vi.advanceTimersByTimeAsync(6_000);

    // Populate an actual persisted vector for this unit; an empty vector
    // table would only show that publication did not create a new embedding.
    const vector = Buffer.alloc(4096);
    vector.writeFloatLE(1);
    const space = f.db.readCommitted((db) =>
      db.get<{ id: string; revision: string }>(sql`
        SELECT id, defining_revision_id AS revision FROM embedding_spaces WHERE status='building'`)!,
    );
    const vectorTable = sql.identifier(
      'embed_vec_' + Buffer.from(space.id, 'utf16le').toString('hex'),
    );
    f.db.transaction(({ db }) => {
      const unit = db.get<{ id: string }>(
        sql`SELECT id FROM conversation_units`,
      )!;
      db.run(sql`CREATE VIRTUAL TABLE ${vectorTable} USING vec0(
        entry_id INTEGER PRIMARY KEY, embedding FLOAT[1024] distance_metric=cosine)`);
      db.run(sql`INSERT INTO embedding_entries
        (entry_id, space_id, input_kind, input_id, input_version, has_vector, computed_at_ms, profile_revision_id)
        VALUES (1, ${space.id}, 'unit', ${unit.id}, 1, 1, 1, ${space.revision})`);
      db.run(
        sql`INSERT INTO ${vectorTable} (entry_id, embedding) VALUES (1, ${vector})`,
      );
    });

    const state = () =>
      f.db.readCommitted((db) => ({
        title: f.properties.readValue(db, item, 'title'),
        summary: f.properties.readValue(db, item, 'summary'),
        grouping: db.all(
          sql`SELECT * FROM conversation_membership ORDER BY unit_id`,
        ),
        entries: db.all(sql`SELECT * FROM embedding_entries ORDER BY entry_id`),
        vectors: db.all(
          sql`SELECT entry_id, embedding FROM ${vectorTable} ORDER BY entry_id`,
        ),
        jobs: db.all(
          sql`SELECT * FROM jobs WHERE type <> 'slack.emoji' ORDER BY id`,
        ),
        attempts: db.all(sql`SELECT attempt.* FROM job_attempts AS attempt
          JOIN jobs ON jobs.id=attempt.job_id WHERE jobs.type <> 'slack.emoji' ORDER BY attempt.id`),
        checks: db.all(
          sql`SELECT * FROM ai_target_checks ORDER BY revision_id`,
        ),
        usage:
          db.all(sql`SELECT input_tokens, output_tokens, amount_millionths, cost_kind, outcome, task
        FROM ai_usage ORDER BY started_at_ms, task`),
      }));
    const pictures = () =>
      f.db.readCommitted((db) =>
        db.all(
          sql`SELECT asset_key AS address, version, original FROM slack_emoji_picture`,
        ),
      );
    expect(pictures()).toEqual([]);
    const sortedWire = () =>
      wire.slice(-2).sort((a, b) => a.task.localeCompare(b.task));
    expect(fetch).toHaveBeenCalledTimes(2);
    const baseline = state();
    const before = sortedWire();
    expect(before.map(({ task }) => task)).toEqual([...tasks]);
    expect(baseline.title).toMatchObject({
      state: 'set',
      stale: false,
      value: title,
    });
    expect(baseline.summary).toMatchObject({
      state: 'set',
      stale: false,
      value: summary,
    });
    expect(baseline.grouping).not.toHaveLength(0);
    expect(baseline.vectors).toEqual([{ entry_id: 1, embedding: vector }]);
    for (const [i, { task, bytes }] of before.entries()) {
      expect(bytes).toContain(':shipit:');
      for (const artwork of [
        asset,
        changedAsset,
        'shipit-anchor',
        gif.toString('base64'),
        replacement.toString('base64'),
        'encodedBytes',
        'originalBase64',
      ])
        expect(bytes).not.toContain(artwork);
      const measured = Buffer.byteLength(bytes);
      expect(baseline.usage[i]).toEqual({
        task,
        input_tokens: measured,
        output_tokens: 5,
        amount_millionths: measured + 25,
        cost_kind: 'estimate',
        outcome: 'success',
      });
    }
    expect(baseline.usage).toHaveLength(2);

    for (const [i, entry] of [
      { address: asset, version: 1, original: gif },
      { address: changedAsset, version: 2, original: replacement },
    ].entries()) {
      const settled = state();
      addressInCatalog = entry.address;
      f.db.transaction((tx) => emoji.configure(tx, 'recheck'));
      await f.turn();
      expect(pictures()).toEqual([entry]);
      // Publication alone, before any deliberate probe, produces no new
      // non-artwork queue row/attempt, freshness change, readiness check or call.
      expect(state()).toEqual(settled);
      expect(fetch).toHaveBeenCalledTimes((i + 1) * 2);

      // Deliberately request assembly again. A new revision with identical
      // provider settings bypasses the valid unchanged-input fingerprint.
      f.db.transaction((tx) => {
        selectProfile(tx, 3 + i);
        for (const task of tasks) {
          const type = 'conversations.' + task;
          f.jobs.enqueue(tx, {
            type,
            key: type + ':' + address,
            payload: { address },
          });
        }
      });
      await vi.advanceTimersByTimeAsync(6_000);
      expect(fetch).toHaveBeenCalledTimes((i + 2) * 2);
      expect(sortedWire()).toEqual(before);
      const probed = state();
      expect(probed.usage.slice(-2)).toEqual(baseline.usage);
      expect(probed.title).toMatchObject({
        state: 'set',
        stale: false,
        value: title,
      });
      expect(probed.summary).toMatchObject({
        state: 'set',
        stale: false,
        value: summary,
      });
      expect(probed.grouping).toEqual(baseline.grouping);
      expect(probed.entries).toEqual(baseline.entries);
      expect(probed.vectors).toEqual(baseline.vectors);
    }
  } finally {
    await f.stop();
  }
});
