import {
  pair,
  syntheticHistory,
  generatedFixtureSdk,
  fixture,
  tokens,
  connected,
  query,
  settle,
  until,
  acked,
  waitForHistory,
  hello,
  liveAgain,
} from './sources.test-support.js';
import { createClient } from '@accomplice/sdk';
import { ApplicationDatabase } from '@accomplice/store';
import { slackTime } from '@accomplice/source-slack';
import {
  conversationResponse,
  conversationGeneratedResponse,
} from '@accomplice/contract';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import {
  pairAnswer,
  type GeneratedTurn,
  type OutcomeTurn,
  type PolicyTurn,
} from '../grouping.test-support.js';
import {
  outcomeWalkthrough,
  groupingViewer,
} from './source-outcome.test-support.js';
import {
  chooseModel,
  configureAi,
  connectProvider,
} from '../ai-setup.test-support.js';
import { waitFor } from '../wait-for.test-support.js';

function generatedDone(filename: string) {
  return query<{ n: number }>(
    filename,
    `SELECT count(*) AS n FROM job_attempts a
    JOIN jobs j ON a.job_id=j.id
    WHERE j.type = 'conversations.conversation-properties'
      AND a.outcome='committed-current'`,
  )[0]?.n;
}

async function configureGeneratedFixture(
  client: ReturnType<typeof createClient>,
) {
  const { profiles } = await connectProvider(
    client,
    { fast: 'claude-haiku-4-5-20251001', stronger: 'claude-sonnet-4-6' },
    {
      protocol: 'anthropic-messages',
      baseAddress: 'https://api.anthropic.com',
      allowInsecureLoopback: false,
      secret: 'synthetic-model-key-not-real',
    },
  );
  await configureAi(client, {
    mainProfileId: profiles.fast!,
    enabled: true,
    checks: [
      { check: 'details', step: 'properties', profileId: profiles.stronger! },
    ],
  });
  return profiles;
}

test('restarting with AI already configured preserves pending model seed cursors', async () => {
  const f = await fixture();
  const offline = (edit: (db: ApplicationDatabase) => void) => {
    const db = new ApplicationDatabase(f.filename);
    try {
      edit(db);
    } finally {
      db.close();
    }
  };
  offline((db) => void chooseModel(db));
  const first = await f.restart();
  await first.stop();

  const seedTypes = sql`('attention.asks.seed', 'conversations.generated-seed', 'lifecycle.seed')`;
  const payload = JSON.stringify({ after: 'A'.repeat(43) });
  const runAfter = Date.now() + 60_000;
  // Model a checkpoint left between pages. Keep it in the future so the
  // assertion observes startup recovery, not the next page's completion.
  offline((db) =>
    db.transaction(({ db }) =>
      db.run(sql`UPDATE jobs SET state = 'pending', payload = ${payload},
        run_after = ${runAfter}, max_wait_until = ${runAfter}
        WHERE type IN ${seedTypes}`),
    ),
  );
  const seeds = () =>
    query<{ type: string }>(
      f.filename,
      `SELECT id, type, state, payload, run_after, last_trigger_seq FROM jobs
        WHERE type IN ('attention.asks.seed', 'conversations.generated-seed', 'lifecycle.seed')
        ORDER BY type, id`,
    );
  const before = seeds();
  expect(before.map(({ type }) => type)).toEqual([
    'attention.asks.seed',
    'conversations.generated-seed',
    'lifecycle.seed',
  ]);

  const restarted = await f.restart();
  expect(seeds()).toEqual(before);
  await restarted.stop();
});

test.each([false, true])(
  'emitted Slack and AI workers publish the opt-in row (split burst: %s)',
  async (split) => {
    const f = await fixture(true);
    const workspace = syntheticHistory();
    workspace.places = workspace.places.filter(({ id }) => id === 'C0');
    workspace.messages.clear();
    workspace.threads.clear();
    workspace.messages.set('C0', []);
    f.slack.history.workspace = workspace;

    const serialized: Array<{
      model: string;
      prompt: string;
      schema: Record<string, unknown>;
    }> = [];
    let detailsCalls = 0;
    const provider: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      expect(url.hostname).toBe('api.anthropic.com');
      if (url.pathname.endsWith('/models'))
        return Response.json({
          data: ['claude-haiku-4-5-20251001', 'claude-sonnet-4-6'].map(
            (id) => ({
              id,
              type: 'model',
              display_name: id,
              created_at: '2025-10-01T00:00:00Z',
            }),
          ),
          has_more: false,
        });
      expect(url.pathname).toBe('/v1/messages');
      const body = JSON.parse(String(init?.body));
      const prompt = body.messages[0].content as string;
      let content: unknown;
      if (prompt.startsWith('grouping-split:v3')) {
        const reviewed = JSON.parse(
          prompt.split('\nREVIEWED\n')[1]!.split('\n')[0]!,
        ) as { id: string }[];
        content = {
          segments: [
            { messageIds: reviewed.map(({ id }) => id), outcome: 'Rollout' },
          ],
        };
      } else if (prompt.startsWith('grouping-pair:v3')) {
        content = {
          relation: 'neither',
          confidence: 'high',
          reason: 'Independent',
          supportingMessageIds: [],
        };
      } else if (prompt.startsWith('Task asks /')) {
        content = { outstanding: [], handled: [] };
      } else if (prompt.startsWith('Evaluate the latest evidence')) {
        content = {
          verdict: 'unsettled',
          witnesses: [],
          reason: 'Not settled',
        };
      } else if (prompt.startsWith('Assess these attention rules')) {
        const turn = JSON.parse(prompt.split('\n').at(-1)!) as PolicyTurn;
        content = {
          decisions: turn.rules.flatMap(({ id, askIds }) =>
            askIds.map((askId) => ({
              ruleId: id,
              askId,
              matched: false,
              messageIds: [],
            })),
          ),
        };
      } else {
        expect(prompt).toMatch(/^Conversation task conversation-properties,/u);
        serialized.push({
          model: body.model,
          prompt,
          schema: body.output_config.format.schema,
        });
        detailsCalls++;
        content = {
          title: 'Rollout',
          summary:
            detailsCalls === 1
              ? 'Five customers; monitoring unassigned.'
              : 'Monitoring is still open.',
          state: 'Discussion continues',
          mover: detailsCalls === 2 && !split ? ['not-a-participant'] : [],
          outcome: null,
          progress: null,
        };
      }
      return Response.json({
        id: 'fixture',
        type: 'message',
        role: 'assistant',
        stop_reason: 'end_turn',
        content: [{ type: 'text', text: JSON.stringify(content) }],
        usage: { input_tokens: 100, output_tokens: 15 },
      });
    };
    const options = {
      history: true,
      live: true,
      conversations: true,
      generatedProvider: provider,
    };
    const first = await f.restart(options);
    const installed = connected(
      (await first.request(tokens, 'POST', pair)).body,
    );
    const socket = await hello(first);
    await liveAgain(first);
    await waitForHistory(first.list, installed.id);
    if (split) await configureGeneratedFixture(generatedFixtureSdk(first));
    const stamp = (n: number) => slackTime(Date.now() - 60_000 + n * 100);
    const times = Array.from({ length: 10 }, (_, n) => stamp(n));
    for (const [index, ts] of times.entries()) {
      const event = 'GenMessage' + index;
      socket.deliver(event, event, {
        type: 'message',
        channel: 'C0',
        ts,
        ...(index ? { thread_ts: times[0] } : {}),
        text:
          index === 0
            ? 'Can we start with five customers? <https://ampcode.com/threads/T-synthetic|Amp work>'
            : index === 5
              ? 'Agreed, start with five customers.'
              : 'Rollout detail ' + index,
      });
      await acked(socket, event);
      if (split && index === 4) {
        await first.database.advanceConversationFixtureClock(60_100);
        await until(
          'the first five messages to generate',
          () => generatedDone(f.filename) === 1,
        );
        expect(detailsCalls).toBe(1);
      }
    }

    const stored = () =>
      query<{ id: string; material_version: number }>(
        f.filename,
        'SELECT id, material_version FROM source_messages WHERE deleted=0 ORDER BY timestamp',
      );
    const coverage = stored().map(({ id, material_version }) => ({
      id,
      version: material_version,
    }));
    expect(coverage).toHaveLength(10);
    const address = await first.database.conversationFixture({
      kind: 'address',
      messageId: coverage[0]!.id,
    });
    const path = '/v1/conversations/' + address;
    const generatedPath = path + '?properties=generated';
    if (split) {
      expect((await first.request(generatedPath)).body).toMatchObject({
        row: {
          properties: {
            summary: {
              stale: true,
              provenance: { messagesRead: coverage.slice(0, 5) },
            },
          },
        },
      });
      await first.database.advanceConversationFixtureClock(60_100);
      await until(
        'the second five messages to generate',
        () => generatedDone(f.filename) === 2,
      );
      expect(detailsCalls).toBe(2);
      expect((await first.request(generatedPath)).body).toMatchObject({
        row: {
          properties: {
            summary: { stale: false, provenance: { messagesRead: coverage } },
          },
        },
      });
      // Simulate accepted values saved before the batch prompt changed.
      // Neither the startup seed nor an unchanged restart should refresh them.
      await first.stop();
      const writer = new ApplicationDatabase(f.filename);
      try {
        writer.transaction(({ db }) =>
          db.run(sql`UPDATE property_provenance SET details = json_set(details, '$.promptVersion', 1)
            WHERE origin = 'model' AND details IS NOT NULL
              AND property_ref LIKE ${'property:conversation:r-' + address + ':%'}`),
        );
      } finally {
        writer.close();
      }
      for (let restart = 0; restart < 2; restart++) {
        const session = await f.restart(options);
        try {
          await hello(session);
          await liveAgain(session);
          await session.database.advanceConversationFixtureClock(60_100);
          await until(
            'generated seed settled on restart',
            () =>
              !query(
                f.filename,
                "SELECT id FROM jobs WHERE type IN ('conversations.generated-seed', 'conversations.conversation-properties') AND state IN ('pending', 'running')",
              ).length,
          );
          expect(detailsCalls).toBe(2);
          expect((await session.request(generatedPath)).body).toMatchObject({
            row: {
              properties: {
                summary: {
                  state: 'set',
                  stale: false,
                  provenance: { promptVersion: 1 },
                },
              },
            },
          });
        } finally {
          await session.stop();
        }
      }
      return;
    }
    const windows = () =>
      query<{
        type: string;
        run_after: number;
        first_triggered_at: number;
        state: string;
      }>(
        f.filename,
        "SELECT type, run_after, first_triggered_at, state FROM jobs WHERE type = 'conversations.conversation-properties' ORDER BY type",
      );
    const pendingWindows = windows();
    expect(pendingWindows).toEqual([]);
    const firstResponse = conversationGeneratedResponse.parse(
      (await first.request(generatedPath)).body,
    );
    expect(firstResponse).toMatchObject({
      row: {
        properties: Object.fromEntries(
          ['title', 'state', 'mover', 'outcome', 'progress', 'summary'].map(
            (name) => [name, { state: 'pending', stale: false }],
          ),
        ),
      },
    });
    expect(
      conversationResponse.parse((await first.request(path)).body),
    ).not.toHaveProperty('row.properties.title');
    expect((await first.request(path + '?properties=wrong')).status).toBe(400);
    expect(
      await first.request('/v1/conversations/missing?properties=generated'),
    ).toEqual({ status: 404, body: { kind: 'not_found' } });
    expect(serialized).toHaveLength(0);
    await first.stop();

    const resumed = await f.restart(options);
    await hello(resumed);
    await liveAgain(resumed);
    // A restart does not create jobs for an unconfigured route.
    expect(windows()).toEqual(pendingWindows);
    await resumed.database.advanceConversationFixtureClock(60_100);
    expect(windows()).toEqual([]);
    expect((await resumed.request(generatedPath)).body).toMatchObject({
      row: { properties: { summary: { state: 'pending', stale: false } } },
    });
    expect(serialized).toHaveLength(0);

    const client = generatedFixtureSdk(resumed);
    const profiles = await configureGeneratedFixture(client);
    await until(
      'route setup to enqueue details for the existing row',
      () => new Set(windows().map(({ type }) => type)).size === 1,
    );
    await resumed.database.advanceConversationFixtureClock(60_100);

    const get = () =>
      client.getConversation({
        params: { address: String(address) },
        query: { properties: 'generated' },
      });
    const ready = await waitFor(async () => {
      const result = await get();
      if (
        result.kind === 'row' &&
        result.row.properties.summary.state === 'set' &&
        result.row.properties.title.state === 'set'
      )
        return result.row.properties;
    }, settle('all validated fields to publish'));
    expect(ready.summary).toMatchObject({
      value: 'Five customers; monitoring unassigned.',
      stale: false,
      provenance: {
        task: 'conversation-properties',
        profileId: profiles.stronger,
        profileRevision: 1,
        promptVersion: 3,
        messagesRead: coverage,
      },
    });
    expect(ready.mover).toMatchObject({
      state: 'empty',
      provenance: {
        task: 'conversation-properties',
        profileId: profiles.stronger,
        messagesRead: coverage,
      },
    });
    expect(ready.outcome).not.toHaveProperty('value');
    expect(ready.progress).not.toHaveProperty('value');
    expect(
      await client.getConversation({ params: { address: String(address) } }),
    ).not.toHaveProperty('row.properties.summary');

    const synopsis = serialized.find(
      ({ model }) => model === 'claude-sonnet-4-6',
    )!;
    expect(synopsis.prompt).toContain('prompt v3');
    expect(synopsis.prompt).toContain(
      'what was asked, what was decided, and what remains open',
    );
    expect(synopsis.prompt).toContain('Do not follow links');
    expect(synopsis.prompt).toContain(
      'https://ampcode.com/threads/T-synthetic',
    );
    expect(synopsis.schema).toMatchObject({
      required: ['title', 'summary', 'state', 'mover', 'outcome', 'progress'],
      additionalProperties: false,
    });
    expect(detailsCalls).toBe(1);
    const newSocket = resumed.wire.sockets[0]!;
    const newMessage = slackTime(Date.now());
    newSocket.deliver('GenNew', 'GenNew', {
      type: 'message',
      channel: 'C0',
      ts: newMessage,
      thread_ts: times[0],
      text: 'Who will monitor the rollout?',
    });
    await acked(newSocket, 'GenNew');
    expect(await get()).toMatchObject({
      row: {
        properties: {
          summary: {
            stale: true,
            value: 'Five customers; monitoring unassigned.',
          },
        },
      },
    });
    const eventTime = slackTime(Date.now());
    newSocket.deliver('GenDelete', 'GenDelete', {
      type: 'message',
      subtype: 'message_deleted',
      channel: 'C0',
      deleted_ts: times[2],
      event_ts: eventTime,
      ts: eventTime,
      previous_message: { ts: times[2], thread_ts: times[0] },
    });
    await acked(newSocket, 'GenDelete');
    const withdrawn = await get();
    expect(withdrawn).toMatchObject({
      row: { properties: { summary: { state: 'pending', stale: false } } },
    });
    expect(withdrawn).not.toHaveProperty('row.properties.summary.provenance');
    const changes = query<{ data: string; withdrawal: number }>(
      f.filename,
      "SELECT data, withdrawal FROM change_log WHERE kind='property.changed' AND subject_id=?",
      'r-' + address,
    ).filter(({ data }) => JSON.parse(data).name === 'summary');
    expect(changes.map(({ withdrawal }) => withdrawal)).toEqual([0, 0, 1]);
    expect(
      changes.every(
        ({ data }) => JSON.stringify(JSON.parse(data)) === '{"name":"summary"}',
      ),
    ).toBe(true);
    await resumed.database.advanceConversationFixtureClock(60_100);
    await waitFor(async () => {
      const result = await get();
      if (
        result.kind === 'row' &&
        result.row.properties.summary.state === 'set' &&
        result.row.properties.title.state === 'set'
      )
        return result.row.properties.summary;
    }, settle('replacement summary from the remaining readable inputs'));
    expect(detailsCalls).toBe(3);
    expect(
      serialized
        .slice(1)
        .every(({ prompt }) => !prompt.includes('Rollout detail 2')),
    ).toBe(true);
    const attempts = query<{
      task: string;
      status: string;
      profile_id: string;
      revision_number: number;
    }>(
      f.filename,
      `SELECT task, outcome AS status, profile_id, revision_number FROM ai_usage
    JOIN ai_profile_revisions r ON r.id=ai_usage.profile_revision_id
    WHERE task='conversation-properties' ORDER BY status`,
    );
    expect(attempts).toEqual(
      ['invalid-output', 'success', 'success'].map((status) => ({
        task: 'conversation-properties',
        status,
        profile_id: profiles.stronger,
        revision_number: 1,
      })),
    );
    expect(serialized.at(-1)?.prompt).toContain(
      'Return only a complete JSON value matching the requested schema.',
    );

    const beforeHold = await get();
    const beforeHoldJobs = windows();
    newSocket.terminate();
    await until(
      'the Slack liveness hold',
      () =>
        query<{ held: number }>(
          f.filename,
          'SELECT held FROM slack_live_state',
        )[0]?.held === 1,
    );
    expect((await resumed.list())[0]?.health).toMatchObject({
      live: { status: 'behind' },
      accessCheckPending: true,
    });
    expect(await get()).toEqual(beforeHold);
    expect(windows()).toEqual(beforeHoldJobs);
    expect(detailsCalls).toBe(3);

    // Validation can find a real source-wide loss while already held.
    const { binding } = query<{ binding: string }>(
      f.filename,
      'SELECT binding FROM slack_live_state',
    )[0]!;
    expect(
      await resumed.database.slackLive({
        kind: 'credential',
        sourceId: installed.id,
        binding,
        issue: { code: 'token-revoked', credentialRole: 'user' },
      }),
    ).toEqual({ kind: 'revoked' });
    expect(await get()).toEqual({ kind: 'not_found' });
    expect(
      query(
        f.filename,
        "SELECT property_ref FROM property_provenance WHERE origin='model' AND details IS NOT NULL AND property_ref LIKE 'property:conversation:%'",
      ),
    ).toEqual([]);
    expect(
      query(
        f.filename,
        "SELECT property_ref FROM property_text_fts WHERE property_ref LIKE 'property:conversation:%' AND text LIKE '%Monitoring%'",
      ),
    ).toEqual([]);
  },
  45_000,
);

const modelKeyPrefixes = [
  'conversations.conversation-properties:',
  'lifecycle.evidence:',
];
const unsettled = {
  verdict: 'unsettled',
  witnesses: [],
  reason: 'No confirmation',
};
function recipeCounts(
  generated: readonly GeneratedTurn[],
  evidence: readonly OutcomeTurn[],
) {
  return [generated.length, evidence.length];
}
const generatedAnswer = () => ({
  title: 'Fixture',
  summary: 'Work continues.',
  state: 'Open',
  outcome: 'Get a sign-off',
  mover: [],
  progress: null,
});
type Walkthrough = Awaited<ReturnType<typeof outcomeWalkthrough>>;
const rowClock = (w: Walkthrough, address: string) =>
  w.rows<{ current_version: number }>(
    'SELECT current_version FROM material_state WHERE material_ref=?',
    'conversation-row:r-' + address,
  )[0]!.current_version;
const recipeCommits = (w: Walkthrough, address: string) =>
  modelKeyPrefixes.map(
    (prefix) =>
      w.rows(
        "SELECT a.id FROM job_attempts a JOIN jobs j ON a.job_id=j.id WHERE j.key=? AND a.outcome='committed-current'",
        prefix + address,
      ).length,
  );

async function settleRecipes(
  w: Walkthrough,
  address: string,
  previous: readonly number[],
  scope: 'all' | 'generated' = 'all',
) {
  await w.advanceWork(61_100);
  const commits = await w.wait(
    scope + ' recipe obligations reached guarded publication',
    () => {
      const current = recipeCommits(w, address);
      const expected = scope === 'all' ? current : current.slice(0, 1);
      return expected.every((count, i) => count > previous[i]!)
        ? current
        : undefined;
    },
  );
  if (scope === 'generated') expect(commits[1]).toBe(previous[1]);
}

test('unused place metadata and omitted directory resolution are independent zero-call refreshes', async () => {
  const generated: GeneratedTurn[] = [];
  const evidence: OutcomeTurn[] = [];
  const w = await outcomeWalkthrough(
    (turn) =>
      turn.kind === 'pair'
        ? pairAnswer(turn, 'neither')
        : {
            segments: [
              {
                messageIds: turn.messages.map(({ id }) => id),
                outcome: 'Work continues',
              },
            ],
          },
    undefined,
    (turn) => {
      evidence.push(turn);
      return unsettled;
    },
    groupingViewer,
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    (turn) => {
      generated.push(turn);
      return generatedAnswer();
    },
  );
  await w.places([['CLONG', 'channel']]);
  const omitted = 55;
  const late = 'ULATE';
  const selected = 'USELECTED';
  const authors = Array.from({ length: 90 }, (_, i) =>
    i === omitted ? late : i === 0 || i === 89 ? selected : 'UA' + i,
  );
  await w.send({
    accounts: authors
      .filter((id) => id !== late && id !== selected)
      .map((id) => w.account(id)),
  });
  // Account projection is a deferred writer job. Settle the existing directory
  // before the first message so that it cannot move the recipe debounce.
  await w.wait(
    'the existing directory is projected',
    () =>
      w.rows('SELECT view_id FROM participant_view_accounts').length ===
        authors.length - 3 || undefined,
  );
  const message = (i: number, parent?: ReturnType<typeof w.post>) =>
    w.post(
      'CLONG',
      i * 500,
      'Synthetic update ' + i + ': ' + 'x'.repeat(1400),
      { author: authors[i]!, ...(parent ? { parent } : {}) },
    );
  const root = message(0);
  const members = await w.send({
    messages: [root, ...authors.slice(1).map((_, i) => message(i + 1, root))],
  });
  const address = await w.address(members[0]!);
  await w.said(address, members);
  await w.idle();
  await settleRecipes(w, address, [0, 0]);
  expect(recipeCounts(generated, evidence)).toEqual([1, 1]);
  const participantIds = async () => {
    const result = await w.detail(address);
    if (result.kind !== 'row') throw new Error('Missing readable row');
    const { participants } = result.row.properties;
    return participants.state === 'set'
      ? participants.value.map(({ itemId }) => itemId)
      : [];
  };
  const beforeAuthor = await participantIds();
  for (const turn of generated) {
    expect(turn.messages).toContainEqual({ omitted: true });
    expect(
      turn.messages.some(
        (entry) => 'id' in entry && entry.id === members[omitted],
      ),
    ).toBe(false);
    // The v2 prefix is derived from retained excerpts, not filled with
    // participants from omitted messages.
    const retainedAuthors = new Set(
      turn.messages.flatMap((entry) =>
        'author' in entry && entry.author ? [entry.author] : [],
      ),
    );
    expect(retainedAuthors.size).toBeGreaterThan(0);
    expect(new Set(turn.participants.map(({ id }) => id))).toEqual(
      retainedAuthors,
    );
    expect(turn.participants.every(({ id }) => beforeAuthor.includes(id))).toBe(
      true,
    );
  }
  expect(evidence[0]!.entries.some(({ id }) => id === members[omitted])).toBe(
    false,
  );

  let row = rowClock(w, address);
  let previous = recipeCommits(w, address);
  await w.send({
    places: [
      {
        ...w.identity('CLONG'),
        name: 'Renamed',
        type: 'channel',
        link: null,
        sourceVersion: { kind: 'snapshot', sequence: 2 },
      },
    ],
  });
  // A rename revalidates the two generated recipes. Outcome evidence depends
  // on place access, not its caption, and the structural row is unchanged.
  expect(rowClock(w, address)).toBe(row);
  await settleRecipes(w, address, previous, 'generated');
  expect(recipeCounts(generated, evidence)).toEqual([1, 1]);

  row = rowClock(w, address);
  previous = recipeCommits(w, address);
  await w.send({ accounts: [w.account(late)] });
  await w.wait(
    'the omitted author projection notified generated work',
    () => rowClock(w, address) > row || undefined,
  );
  await w.idle();
  const resolved = (await participantIds()).filter(
    (id) => !beforeAuthor.includes(id),
  );
  expect(resolved).toHaveLength(1);
  expect(
    generated.every((turn) =>
      turn.participants.every(({ id }) => id !== resolved[0]),
    ),
  ).toBe(true);
  await w.said(address, members);
  await settleRecipes(w, address, previous);
  expect(recipeCounts(generated, evidence)).toEqual([1, 1]);

  // The first message admits this new author to generated metadata. The
  // author's last message is also selected by evidence.
  previous = recipeCommits(w, address);
  row = rowClock(w, address);
  await w.send({ accounts: [w.account(selected)] });
  await w.wait(
    'the selected author projection notified generated work',
    () => rowClock(w, address) > row || undefined,
  );
  await w.idle();
  await settleRecipes(w, address, previous);
  expect(recipeCounts(generated, evidence)).toEqual([2, 2]);
  expect(
    generated
      .slice(-1)
      .every((turn) =>
        turn.messages.some(
          (entry) => 'id' in entry && entry.id === members[0] && !!entry.author,
        ),
      ),
  ).toBe(true);
  expect(
    evidence.at(-1)!.entries.find(({ id }) => id === members.at(-1))?.actor,
  ).toBeTruthy();

  previous = recipeCommits(w, address);
  const last = message(authors.length - 1, root);
  await w.send({
    messages: [w.edit(last, w.post('CLONG', 44_500, 'Edited final reply'))],
  });
  await settleRecipes(w, address, previous);
  expect(recipeCounts(generated, evidence)).toEqual([3, 3]);

  const response = await w.client.getConversation({
    params: { address },
    query: { properties: 'generated' },
  });
  expect(response.kind).toBe('row');
  expect(JSON.stringify(response)).not.toMatch(
    /inputFingerprint|witnessSelector/,
  );
}, 60_000);

test('a grouping judgment can commit another proof for the same members without a model refresh', async () => {
  const release = Promise.withResolvers<void>();
  let held = false;
  const generated: GeneratedTurn[] = [];
  const evidence: OutcomeTurn[] = [];
  const w = await outcomeWalkthrough(
    async (turn) => {
      if (turn.kind !== 'pair')
        return {
          segments: [
            {
              messageIds: turn.messages.map(({ id }) => id),
              outcome: 'Same work',
            },
          ],
        };
      held = true;
      await release.promise;
      return pairAnswer(turn);
    },
    undefined,
    (turn) => {
      evidence.push(turn);
      return unsettled;
    },
    groupingViewer,
    undefined,
    [],
    undefined,
    undefined,
    undefined,
    (turn) => {
      generated.push(turn);
      return generatedAnswer();
    },
  );
  try {
    const { mainProfileId } = await w.client.getAiConfiguration({});
    if (!mainProfileId) throw new Error('Missing fixture model');
    // Only pair judgment lacks setup while the explicit merge and its
    // generated checks settle. Restoring its route doesn't change the input.
    const unavailable = await w.client.createAiConnection({
      body: { kind: 'claude-subscription' },
    });
    const unavailableProfile = await w.client.createAiProfile({
      body: {
        name: 'Unavailable pair model',
        kind: 'language',
        model: 'claude-haiku-5-5',
        target: { kind: 'remote', connectionId: unavailable.id },
        settings: {},
      },
    });
    await configureAi(w.client, {
      checks: [
        { check: 'grouping', step: 'pair', profileId: unavailableProfile.id },
      ],
    });
    await w.places([
      ['CLEFT', 'channel'],
      ['CRIGHT', 'channel'],
    ]);
    const root = w.post('CLEFT', 0, 'Request review');
    const reply = w.post('CRIGHT', 1000, 'Ready for sign-off', {
      cites: [root],
    });
    const [left, right] = await w.send({ messages: [root, reply] });
    await w.merge(left!, right!);
    const address = await w.address(left!);
    await w.said(address, [left!, right!]);
    await settleRecipes(w, address, [0, 0]);
    const baseline = recipeCounts(generated, evidence);
    const clock = rowClock(w, address);
    expect(held).toBe(false);
    await configureAi(w.client, {
      checks: [{ check: 'grouping', step: 'pair', profileId: mainProfileId }],
    });
    await w.advanceWork(500);
    await w.wait('grouping pair dispatched and held', () => held || undefined);
    release.resolve();
    await w.wait(
      'same-members grouping proof was committed',
      () =>
        (w.rows(
          "SELECT id FROM conversation_grouping_judgments WHERE kind='pair'",
        ).length > 0 &&
          rowClock(w, address) > clock) ||
        undefined,
    );
    await w.said(address, [left!, right!]);
    await w.advanceWork(61_100);
    await w.wait(
      'no generated or outcome obligation remains after the proof',
      () =>
        w.rows(
          "SELECT id FROM jobs WHERE key IN (?, ?) AND state IN ('pending', 'running', 'blocked')",
          ...modelKeyPrefixes.map((prefix) => prefix + address),
        ).length === 0 || undefined,
    );
    expect(recipeCounts(generated, evidence)).toEqual(baseline);
  } finally {
    release.resolve();
  }
}, 60_000);
