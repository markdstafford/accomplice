import {
  aiSubscriptionBindings,
  claudeCandidate,
  claudeRuntime as pinnedClaude,
  saveSubscription,
  subscription,
  subscriptionRecipes,
  type Binding,
  type RuntimeCheck,
} from '@accomplice/ai';
import type { ClaudeRuntime } from '../claude-runtime.js';
import {
  generatedFixtureSdk,
  renderBatch,
  LiveProviders,
  topicsLive,
  attentionLive,
  fixture,
  query,
} from './sources.test-support.js';
import { isDeepStrictEqual } from 'node:util';
import { sql } from 'drizzle-orm';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
  openCommittedReader,
  readLogHead,
  type ReadDatabase,
  type Synchronous,
} from '@accomplice/store';
import { registerConversationTuning } from '@accomplice/conversations';
import {
  initialHealth,
  lockSourceIdentity,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { slackTime } from '@accomplice/source-slack';
import {
  conversationResponse,
  streamEvent,
  type StreamEvent,
} from '@accomplice/contract';
import { expect } from 'vitest';
import {
  installGroupingRoute,
  groupingTransport,
  type ModelTurn,
  type OutcomeTurn,
  type AskTurn,
  type TopicTurn,
  type PolicyTurn,
  type GeneratedTurn,
} from '../grouping.test-support.js';
import type { ConversationFixture } from '../database-protocol.js';
import { waitFor } from '../wait-for.test-support.js';

type GroupingInputs = Extract<ConversationFixture, { kind: 'grouping-inputs' }>;
type FixtureMessage = NonNullable<GroupingInputs['messages']>[number];
const groupingSource = 'synthetic-outcomes';
const groupingViewer = 'UOWNER';

async function walkthrough(
  useTeam: boolean,
  decide: (turn: ModelTurn) => unknown | Promise<unknown>,
  vector?: (text: string) => number[],
  lifecycleScript?: (turn: OutcomeTurn) => unknown | Promise<unknown>,
  viewer = groupingViewer,
  topicJudge?: (turn: TopicTurn) => unknown | Promise<unknown>,
  extraSources: readonly string[] = [],
  askScript?: (turn: AskTurn) => unknown | Promise<unknown>,
  afterConversationRead?: () => Promise<void>,
  policyScript?: (turn: PolicyTurn) => unknown | Promise<unknown>,
  generatedScript?: (turn: GeneratedTurn) => unknown | Promise<unknown>,
) {
  const f = await fixture(true);
  const now = f.now();
  const binding: Binding = {
    ...pinnedClaude,
    revision: 1,
    identity: 'synthetic-team',
    label: 'Synthetic Team',
    model: claudeCandidate,
    plan: 'team',
  };
  const checked: RuntimeCheck = {
    ...pinnedClaude,
    identity: binding.identity,
    label: binding.label,
    models: [binding.model],
    isolation: true,
    sameContext: true,
    recipes: Object.fromEntries(
      Object.values(subscriptionRecipes)
        .flat()
        .map((recipe) => [
          recipe,
          {
            context: 131_072,
            completion: recipe === 'grouping-split' ? 16_384 : 8192,
          },
        ]),
    ),
  };
  const db = new ApplicationDatabase(f.filename);
  try {
    db.migrate();
    registerSourceChanges(db);
    const namespaces = new NamespaceRegistry();
    registerConversationTuning(namespaces);
    const config = new ConfigurationStore(db, namespaces);
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        groupingSource,
        {
          workspaceId: 'TACME',
          workspaceName: 'Synthetic outcomes',
          workspaceDomain: 'synthetic',
          slackUserId: viewer,
          slackUserDisplayName: null,
          appId: 'ASYNTHETIC',
          grantedScopes: [],
        },
        now,
        false,
      );
      writeSourceHealth(tx, groupingSource, initialHealth(now), now);
      lockSourceIdentity(tx, groupingSource);
      if (extraSources.length) {
        // Synthetic authorities provide work-item fixtures only. The shipped
        // connection registry still accepts Slack and has no other connector.
        tx.db.run(sql`PRAGMA ignore_check_constraints = ON`);
        for (const id of extraSources)
          tx.db
            .run(sql`INSERT INTO sources (id,kind,display_name,status,created_at_ms)
            VALUES (${id},${id},${id},'connected',${now})`);
        tx.db.run(sql`PRAGMA ignore_check_constraints = OFF`);
      }
      installGroupingRoute(tx, vector ? 4 : undefined);
      if (generatedScript)
        tx.db.run(
          sql`UPDATE ai_routes SET profile_id='fast' WHERE task='conversation-summary'`,
        );
      if (useTeam) {
        const target = JSON.stringify({
          kind: 'subscription',
          connectionId: 'claude-team',
          bindingRevision: binding.revision,
        });
        tx.db
          .insert(aiSubscriptionBindings)
          .values({ revision: binding.revision, binding })
          .run();
        tx.db.run(sql`INSERT INTO ai_profile_revisions
          (id, profile_id, revision_number, name, created_at_ms, model, settings, target)
          VALUES ('fast:3', 'fast', 3, 'Synthetic Team', ${now}, ${binding.model}, '{}', ${target}),
                 ('stronger:2', 'stronger', 2, 'Synthetic Team Summary', ${now}, ${binding.model}, '{}', ${target})`);
        tx.db.run(
          sql`UPDATE ai_profiles SET current_revision_id = 'fast:3' WHERE id = 'fast'`,
        );
        tx.db.run(
          sql`UPDATE ai_profiles SET current_revision_id = 'stronger:2' WHERE id = 'stronger'`,
        );
        const selections = Object.keys(subscriptionRecipes).map((key) => ({
          task: key as keyof typeof subscriptionRecipes,
          revisionId: key === 'conversation-summary' ? 'stronger:2' : 'fast:3',
          routeVersion: 1,
        }));
        saveSubscription(tx.db, {
          ...subscription(tx.db),
          version: 1,
          generation: 1,
          evidence: 1,
          binding,
          policy: {
            owner: 'owner',
            binding: binding.revision,
            permissionSource: 'workspace-admin',
            permissionObservedAt: now,
            expiresAt: now + 30 * 86400_000,
            source: 'workspace-admin',
            observedAt: now,
            permission: true,
            allowance: 'available',
            extraUsage: 'disabled',
            usesCredits: false,
          },
          check: { at: now, value: checked },
          grant: { binding: binding.revision, evidence: 1, selections },
          previouslyEnabled: selections,
        });
      }
      expect(
        config.putInTransaction(tx, 'conversations', 'groupingQuietMs', 20, now)
          .ok,
      ).toBe(true);
      expect(
        config.putInTransaction(
          tx,
          'conversations',
          'groupingMaxWaitMs',
          100,
          now,
        ).ok,
      ).toBe(true);
    });
  } finally {
    db.close();
  }

  const calls: ModelTurn[] = [];
  const provider = groupingTransport(
    (turn) => {
      calls.push(turn);
      return decide(turn);
    },
    vector,
    lifecycleScript,
    askScript,
    topicJudge,
    policyScript,
    generatedScript,
  );
  const teamRuntime: ClaudeRuntime = {
    async inspect() {
      return checked;
    },
    async prepare() {
      return {
        observation: checked,
        model: binding.model,
        async countInput(input) {
          return Buffer.byteLength(input.prompt, 'utf8') + 128;
        },
        async submit(input, signal) {
          const marker =
            '\nReturn one complete JSON value without Markdown. Match this schema:\n';
          const prompt = input.prompt.slice(
            0,
            input.prompt.lastIndexOf(marker),
          );
          if (input.recipe === 'summary')
            return {
              kind: 'complete',
              text: '{"summary":"Synthetic summary."}',
            };
          const response = await provider(
            'http://127.0.0.1:9999/v1/chat/completions',
            {
              signal,
              body: JSON.stringify({
                messages: [{ role: 'user', content: prompt }],
              }),
            },
          );
          const data = (await response.json()) as {
            choices: [{ message: { content: string } }];
          };
          return {
            kind: 'complete',
            text: data.choices[0].message.content,
            tokens: { input: 12, output: 4 },
          };
        },
        close() {},
      };
    },
  };
  const startClient = () =>
    f.restart({
      start: false,
      collect: false,
      conversations: true,
      ...(afterConversationRead ? { afterConversationRead } : {}),
      ...(lifecycleScript || askScript || generatedScript
        ? { generatedProvider: provider }
        : { groupingFetch: provider }),
      ...(useTeam && { teamRuntime }),
    });
  const client = await startClient();
  const { database, request } = client;
  const rows = <T>(sql: string, ...params: unknown[]) =>
    query<T>(f.filename, sql, ...params);
  const wait = <T>(
    description: string,
    read: () => T | undefined | Promise<T | undefined>,
  ) => waitFor(read, { description, deadlineMs: 10_000, intervalMs: 40 });
  await wait(
    'emitted worker completed structural seed',
    () =>
      rows<{ seeded: number }>('SELECT seeded FROM conversation_maintenance')[0]
        ?.seeded || undefined,
  );
  const send = async (input: Omit<GroupingInputs, 'kind'>) => {
    const ids = await database.conversationFixture({
      kind: 'grouping-inputs',
      ...input,
    });
    if (!Array.isArray(ids)) throw new Error('Missing writer intake result');
    return ids;
  };
  const snapshot = (sequence = 1) => ({ kind: 'snapshot', sequence }) as const;
  const identity = (identifier: string) => ({
    sourceId: groupingSource,
    identifier,
  });
  const post = (
    place: string,
    offset: number,
    text: string,
    options: {
      author?: string;
      parent?: FixtureMessage;
      cites?: FixtureMessage[];
      references?: string[];
    } = {},
  ): FixtureMessage => {
    const sourceTime = now - 60_000 + offset;
    const timestamp = slackTime(sourceTime);
    const targets = [
      ...(options.cites ?? []).map((row) => ({
        namespace: 'slack' as const,
        identifier: 'synthetic.slack.com/' + row.identifier,
      })),
      ...(options.references ?? []).map((identifier) => ({
        namespace: 'amp' as const,
        identifier,
      })),
    ];
    return {
      ...identity(place + '/' + timestamp),
      place: identity(place),
      link: null,
      timestamp,
      sourceTime,
      ...(options.author && { author: identity(options.author) }),
      ...(options.parent && { parent: identity(options.parent.identifier) }),
      sourceVersion: { kind: 'original', observation: 1 },
      ...((lifecycleScript || generatedScript || askScript || policyScript) && {
        normalizedMarkdown: text,
      }),
      markup: {
        text,
        mentions: [],
        links: [],
        references: targets.map((target, position) => ({
          ...target,
          position,
          label: null,
          resolution: 'unresolved',
          nativeEvent: null,
        })),
      },
    };
  };
  const edit = (
    previous: FixtureMessage,
    patch: FixtureMessage,
    revision = 2,
  ): FixtureMessage => ({
    ...previous,
    markup: patch.markup!,
    ...(patch.normalizedMarkdown !== undefined && {
      normalizedMarkdown: patch.normalizedMarkdown,
    }),
    sourceVersion: {
      kind: 'edited',
      edited: slackTime(now + revision),
      observation: revision,
    },
  });
  const places = async (
    entries: [string, 'channel' | 'private-channel' | 'group-dm' | 'dm'][],
  ) =>
    send({
      access: entries.map(([id]) => ({
        place: identity(id),
        viewer,
        visible: true,
        sourceVersion: snapshot(),
      })),
      places: entries.map(([id, type]) => ({
        ...identity(id),
        type,
        name: id,
        link: null,
        sourceVersion: snapshot(),
      })),
    });
  const access = (id: string, visible: boolean, sequence: number) =>
    send({
      access: [
        {
          place: identity(id),
          viewer,
          visible,
          sourceVersion: snapshot(sequence),
        },
      ],
    });
  const address = async (messageId: string) => {
    const result = await database.conversationFixture({
      kind: 'address',
      messageId,
    });
    if (typeof result !== 'string')
      throw new Error('Missing visible fixture address');
    return result;
  };
  // Temporary: `retries` tolerates a read refused because of unrelated saves.
  // Remove it with https://github.com/markdstafford/accomplice/issues/201.
  const detail = async (path: string, retries = 0) => {
    let reply = await request('/v1/conversations/' + path);
    for (; reply.status === 503 && retries > 0; retries--) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      reply = await request('/v1/conversations/' + path);
    }
    expect(reply.status).toBe(200);
    return conversationResponse.parse(reply.body);
  };
  const said = (
    addr: string,
    ids: string[],
    links: { kind: 'related' | 'mentioned_in'; address: string }[] = [],
  ) =>
    wait('authorized detail has settled membership and links', async () => {
      const result = await detail(addr);
      if (
        result.kind !== 'row' ||
        !isDeepStrictEqual(result.row.visibleMessageIds, ids) ||
        !isDeepStrictEqual(
          result.row.links.map(({ kind, address }) => ({ kind, address })),
          links,
        )
      )
        return;
      return result.row;
    });
  const idle = () =>
    wait(
      'grouping jobs have no queued or in-flight attempts',
      () =>
        rows(
          'SELECT id FROM jobs WHERE type LIKE ? AND state IN (?, ?)',
          'conversations.grouping.%',
          'pending',
          'running',
        ).length === 0 || undefined,
    );
  const component = (id: string) =>
    rows<{ conversation_id: string }>(
      'SELECT conversation_id FROM conversation_membership WHERE message_id = ?',
      id,
    )[0]!.conversation_id;
  const cutCount = () =>
    rows('SELECT id FROM conversation_grouping_cuts').length;
  const afterOutcome = (first: string, messages: string[]) =>
    database.conversationFixture({
      kind: 'after-outcome',
      conversationId: component(first),
      messages,
    });
  const hasVector = (id: string) =>
    !!rows(
      `SELECT 1 FROM embedding_entries e
    JOIN conversation_grouping_parts p ON p.id = e.input_id
    JOIN conversation_grouping_unit_versions u ON u.id = p.id AND u.position = e.input_version
    WHERE p.anchor_id = ? AND e.space_id = 'space:scripted' AND e.has_vector
      AND u.position = (SELECT max(v.position) FROM conversation_grouping_unit_versions v WHERE v.id = p.id)`,
      id,
    ).length;
  const guard = (
    a: string,
    b: string,
    code: string,
    signal: string | null = null,
  ) =>
    !!rows(
      `SELECT 1 FROM conversation_grouping_work w
    JOIN conversation_grouping_parts a ON a.id = json_extract(w.operands, '$.parts[0]')
    JOIN conversation_grouping_parts b ON b.id = json_extract(w.operands, '$.parts[1]')
    JOIN json_each(w.guards) g
    WHERE w.state = 'guarded' AND g.value = ?
      AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(w.raw) s WHERE json_extract(s.value, '$.code') = ?))
      AND ((a.anchor_id = ? AND b.anchor_id = ?) OR (a.anchor_id = ? AND b.anchor_id = ?))`,
      code,
      signal,
      signal,
      a,
      b,
      b,
      a,
    ).length;
  const signals = async (address: string, worker = database) =>
    (
      (await worker.conversationFixture({
        kind: 'topic-signals',
        address,
      })) as unknown as { body: unknown }
    ).body;
  const committed = <T>(fn: (db: ReadDatabase) => Synchronous<T>) => {
    const reader = openCommittedReader(f.filename);
    try {
      return reader.readCommitted(fn);
    } finally {
      reader.close();
    }
  };
  return {
    calls,
    send,
    post,
    edit,
    places,
    account: (id: string, kind: 'person' | 'bot' = 'person') => ({
      ...identity(id),
      kind,
      link: null,
      name: id,
      sourceVersion: snapshot(),
    }),
    address,
    detail,
    said,
    idle,
    component,
    merge: (left: string, right: string) =>
      database.conversationFixture({
        kind: 'merge',
        left: component(left),
        right: component(right),
        proof: left,
      }),
    cutCount,
    afterOutcome,
    hasVector,
    guard,
    access,
    rows,
    wait,
    request,
    startVectors: () => database.startEmbeddings(),
    advanceWork: (ms: number) => database.advanceConversationFixtureClock(ms),
    client: generatedFixtureSdk(client),
    holdTopics: (held: boolean) =>
      database.conversationFixture({ kind: 'topic-gate', held }),
    scanTopics: (history: boolean) =>
      database.conversationFixture({ kind: 'topic-scan', history }),
    retryTopic: (address: string) =>
      database.conversationFixture({ kind: 'topic-retry', address }),
    signals,
    checkpoint: () =>
      committed((db) => {
        const { databaseId, head } = readLogHead(db);
        return { databaseId, position: head };
      }),
    topicEvents: (
      checkpoint: import('../live/marker.js').Checkpoint,
    ): StreamEvent[] =>
      committed((db) => {
        const batch = renderBatch(
          db,
          // The providers boot.ts registers. A partial set rejects any
          // replay that crosses another kind's withdrawal.
          new LiveProviders([topicsLive, attentionLive]),
          new Set(['personal-topics']),
          checkpoint,
          false,
          1000,
          () => {},
        );
        return (
          batch.data
            .split('\n')
            .filter((line) => line.startsWith('data: '))
            .map((line) => streamEvent.parse(JSON.parse(line.slice(6))))
            // Conversation detail invalidations reach every stream. These
            // assertions are about topics, so leave those out.
            .filter(
              (event) =>
                !(
                  ('itemRef' in event &&
                    event.itemRef.kind === 'conversation') ||
                  ('itemRefs' in event &&
                    event.itemRefs.every(({ kind }) => kind === 'conversation'))
                ),
            )
        );
      }),
    sourceIssue: async () => {
      const state = (await database.slackState(f.now()))!;
      return database.commitSource({
        now: f.now(),
        effect: {
          kind: 'check',
          id: groupingSource,
          version: state.version,
          check: {
            outcome: 'needs-attention',
            issue: { code: 'token-revoked', credentialRole: 'user' },
          },
        },
      });
    },
    changeViewer: (viewer: string) =>
      database.conversationFixture({ kind: 'topic-binding', viewer }),
    restart: async () => {
      await client.stop();
      const restarted = await startClient();
      return {
        client: generatedFixtureSdk(restarted),
        advanceWork: (ms: number) =>
          restarted.database.advanceConversationFixtureClock(ms),
        signals: (address: string) => signals(address, restarted.database),
      };
    },
    split: (first: string, messages: string[]) =>
      database.conversationFixture({
        kind: 'split',
        conversationId: component(first),
        messages,
        proof: first,
      }),
    identity,
  };
}
type WalkthroughArgs =
  Parameters<typeof walkthrough> extends [boolean, ...infer Args]
    ? Args
    : never;
const outcomeWalkthrough = (...args: WalkthroughArgs) =>
  walkthrough(false, ...args);
const teamWalkthrough = (...args: WalkthroughArgs) =>
  walkthrough(true, ...args);

export {
  outcomeWalkthrough,
  teamWalkthrough,
  groupingSource,
  groupingViewer,
  type FixtureMessage,
};
