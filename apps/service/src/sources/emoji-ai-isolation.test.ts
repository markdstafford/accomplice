import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { recipeRoute, resolveCheck, type AiFetch } from '@accomplice/ai';
import { conversationOutputBudget } from '@accomplice/conversations';
import {
  SlackEmojiJob,
  SlackSession,
  checkEmojiImage,
} from '@accomplice/source-slack';
import { trackPreviewContentChanges } from '@accomplice/store';
import { AiDispatchWriter, AiJobs } from '../ai-jobs.js';
import { broker } from '../ai-broker.js';
import { aiSetup } from '../ai-setup.test-support.js';
import { unblockCheck } from '../ai-writer.js';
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
const recipeFor = {
  'conversation-properties': 'properties',
  'conversation-summary': 'summary',
} as const;
const title = 'Ready to ship';
const summary = 'A release is ready.';
const model = 'claude-haiku-4-5-20251001';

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
  let reassemble = false;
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
      const dispatch = new AiDispatchWriter(db, jobs, unblockCheck(jobs));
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
          recipeFor[task],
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
            provider: result.provenance.provider,
            model: result.provenance.model,
            profileId: result.provenance.profileId,
            profileRevision: result.provenance.revisionNumber,
            identity: result.provenance.identity,
          },
        };
      };
    },
    undefined,
    {
      modelConfigured: () => true,
      selectRoute: (db, _job, task) => {
        const route = recipeRoute(db, recipeFor[task]);
        return route && reassemble ? { ...route, made: () => false } : route;
      },
    },
  );
  try {
    f.db.loadVectorExtension();
    const message = f.post(1);
    const setup = aiSetup(f.db, [model]);
    setup.key('imaginary-credential');
    setup.connect('fixture', model, {
      protocol: 'anthropic-messages',
      baseAddress: 'https://api.anthropic.com',
      credentialId: 'imaginary-credential',
      allowInsecureLoopback: false,
    });
    setup.configure({ main: 'fixture', enabled: true });
    f.db.transaction((tx) => {
      const { db } = tx;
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

      // Deliberately request assembly again, treating the saved answers as
      // another model's so the unchanged-input fingerprint does not apply. A
      // new revision gives the same input a fresh send budget.
      reassemble = true;
      const { id, ...value } = f.db.read(
        (db) => resolveCheck(db, 'summary').selected!.revision,
      );
      setup.edit({
        kind: 'profile',
        id: value.profileId,
        expectedRevisionId: id,
        value: {
          name: value.name,
          kind: 'language',
          model,
          target: {
            kind: 'remote',
            connectionId: setup.connection('fixture').id,
          },
          settings: {},
        },
      });
      f.db.transaction((tx) => {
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
      reassemble = false;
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
