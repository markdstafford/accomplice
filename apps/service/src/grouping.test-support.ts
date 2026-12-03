import { identityKey, type AiFetch } from '@accomplice/ai';
import type { DatabaseTransaction } from '@accomplice/store';
import { sql } from 'drizzle-orm';

export function installGroupingRoute(
  tx: DatabaseTransaction,
  dimensions?: number,
) {
  const target = {
    kind: 'remote',
    endpointId: 'scripted-grouping',
    protocol: 'openai-compatible',
    baseAddress: 'http://127.0.0.1:9999/v1',
    credentialId: null,
    allowInsecureLoopback: true,
  } as const;
  tx.db
    .run(sql`INSERT INTO ai_endpoints (id, name, protocol, base_address, allow_insecure_loopback, status)
    VALUES (${target.endpointId}, 'Scripted grouping', ${target.protocol}, ${target.baseAddress}, 1, 'valid')`);
  tx.db
    .run(sql`INSERT INTO ai_profile_revisions (id, profile_id, revision_number, name, created_at_ms, model, settings, target, endpoint_id)
    VALUES ('fast:2', 'fast', 2, 'Scripted fast', 1, 'scripted-model', '{}', ${JSON.stringify(target)}, ${target.endpointId})`);
  tx.db.run(
    sql`UPDATE ai_profiles SET current_revision_id = 'fast:2' WHERE id = 'fast'`,
  );
  tx.db
    .run(sql`INSERT INTO ai_target_checks (revision_id, endpoint_version, checked_at_ms, status)
    VALUES ('fast:2', 1, 1, 'valid')`);
  if (dimensions) {
    const model = 'scripted-vectors';
    const settings = {
      dimension: dimensions,
      unitRecipeId: 'unit:v1',
      topicRecipeId: 'topic:v1',
    };
    tx.db.run(sql`INSERT INTO ai_profile_revisions
      (id, profile_id, revision_number, name, created_at_ms, model, settings, target, endpoint_id)
      VALUES ('local:3', 'local', 3, 'Scripted vectors', 1, ${model}, ${JSON.stringify(settings)}, ${JSON.stringify(target)}, ${target.endpointId})`);
    tx.db.run(
      sql`UPDATE ai_profiles SET current_revision_id = 'local:3' WHERE id = 'local'`,
    );
    tx.db
      .run(sql`INSERT INTO ai_target_checks (revision_id, endpoint_version, checked_at_ms, status)
      VALUES ('local:3', 1, 1, 'valid')`);
    tx.db.run(
      sql`UPDATE embedding_spaces SET status = 'discarded' WHERE status IN ('serving', 'building')`,
    );
    tx.db
      .run(sql`INSERT INTO embedding_spaces (id, identity_key, defining_revision_id, created_at_ms, status)
      VALUES ('space:scripted', ${identityKey({ model, settings, target })}, 'local:3', 1, 'serving')`);
    tx.db.run(sql`INSERT INTO ai_embedding_space_members (revision_id, space_id)
      VALUES ('local:3', 'space:scripted')`);
  }
}

export type ShownMessage = { id: string; text: string };
export type ModelTurn =
  | { kind: 'pair'; left: ShownMessage[]; right: ShownMessage[] }
  | { kind: 'split'; messages: ShownMessage[] };

export type OutcomeTurn = {
  entries: (ShownMessage & { kind: 'message' | 'activity'; at: number })[];
};

export type AskTurn = {
  messages: (Omit<ShownMessage, 'text'> & {
    text: string | null;
    author: string | null;
    own: boolean;
    deleted: boolean;
    version: number;
  })[];
  prior: {
    id: string;
    kind: string;
    status: string;
    introducingMessageId: string;
    handlingNeedsReview: boolean;
    text: string | null;
  }[];
  self: string | null;
  manager: string | null;
  triggeringReply: string | null;
};

export type TopicTurn = {
  topics: {
    id: string;
    name: string;
    description?: string;
    people: string[];
  }[];
  conversation: string;
  messageIds: string[];
};

export type PolicyTurn = {
  rules: { id: string; askIds: (string | null)[] }[];
  asks: { id: string; need: string }[] | null;
  messages: ShownMessage[];
};

export function groupingTransport(
  decide: (turn: ModelTurn) => unknown | Promise<unknown>,
  vector?: (text: string) => number[],
  outcome?: (turn: OutcomeTurn) => unknown | Promise<unknown>,
  asks?: (turn: AskTurn) => unknown | Promise<unknown>,
  topics?: (turn: TopicTurn) => unknown | Promise<unknown>,
  attention?: (turn: PolicyTurn) => unknown | Promise<unknown>,
): AiFetch {
  return async (request, init) => {
    const url = new URL(
      request instanceof Request ? request.url : String(request),
    );
    if (url.pathname.endsWith('/models'))
      return Response.json({
        object: 'list',
        data: [
          { id: 'scripted-model', capabilities: { chat: true } },
          { id: 'scripted-vectors', capabilities: { embeddings: true } },
        ],
        has_more: false,
      });
    const body = JSON.parse(String(init?.body)) as {
      input: string[];
      messages: { role: string; content: string }[];
    };
    if (url.pathname.endsWith('/embeddings') && vector) {
      return Response.json({
        data: body.input.map((text, index) => ({
          object: 'embedding',
          index,
          embedding: vector(text),
        })),
        usage: { prompt_tokens: 1, total_tokens: 1 },
      });
    }
    if (!url.pathname.endsWith('/chat/completions'))
      throw new Error('Unexpected grouping fixture endpoint');
    const prompt = body.messages.find(({ role }) => role === 'user')!.content;
    const reply = (content: unknown) =>
      Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: JSON.stringify(content) },
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 4 },
      });
    if (prompt.startsWith('Task asks /'))
      return reply(
        asks
          ? await asks(JSON.parse(prompt.split('\n').at(-1)!))
          : { outstanding: [], handled: [] },
      );
    if (prompt.startsWith('Assess these attention rules')) {
      const turn = JSON.parse(prompt.split('\n').at(-1)!) as PolicyTurn;
      return reply(
        attention
          ? await attention(turn)
          : {
              decisions: turn.rules.flatMap(({ id, askIds }) =>
                askIds.map((askId) => ({
                  ruleId: id,
                  askId,
                  matched: false,
                  messageIds: [],
                })),
              ),
            },
      );
    }
    if (topics && prompt.startsWith('Judge whether the conversation'))
      return reply(await topics(JSON.parse(prompt.split('\n').at(-1)!)));
    if (prompt.startsWith('Evaluate the latest evidence'))
      return reply(
        outcome
          ? await outcome(JSON.parse(prompt.split('\n').at(-1)!))
          : {
              verdict: 'unsettled',
              witnesses: [],
              reason: 'No confirmation',
            },
      );
    if (prompt.startsWith('Conversation task conversation-properties'))
      return reply({
        title: 'Fixture',
        state: 'Open',
        outcome: null,
        mover: [],
        progress: null,
      });
    let turn: ModelTurn;
    if (prompt.startsWith('grouping-pair:v1')) {
      const messages = (lines: string) =>
        lines
          .split('\n')
          .filter((line) => line.startsWith('{"id":'))
          .map((line) => JSON.parse(line) as ShownMessage);
      const [left, right] = prompt.split('\nSIDE A\n')[1]!.split('\nSIDE B\n');
      turn = { kind: 'pair', left: messages(left!), right: messages(right!) };
    } else if (prompt.startsWith('grouping-split:v1')) {
      turn = {
        kind: 'split',
        messages: JSON.parse(
          prompt.split('\nREVIEWED\n')[1]!.split('\n')[0]!,
        ) as ShownMessage[],
      };
    } else throw new Error('Unexpected grouping fixture prompt');
    return reply(await decide(turn));
  };
}

export function pairAnswer(
  turn: Extract<ModelTurn, { kind: 'pair' }>,
  relation: 'same' | 'related' | 'neither' = 'same',
  confidence: 'high' | 'low' = 'high',
) {
  return {
    relation,
    confidence,
    reason: 'Scripted outcome',
    supportingMessageIds:
      relation === 'neither' ? [] : [turn.left[0]!.id, turn.right[0]!.id],
  };
}

export function scriptedGrouping(
  visit: () => void,
  invalidFirst = false,
): AiFetch {
  let calls = 0;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.pathname.endsWith('/chat/completions'))
      throw new Error('Unexpected fixture endpoint');
    const data = JSON.parse(String(init?.body)) as {
      messages: { role: string; content: string }[];
    };
    const prompt = data.messages.find(
      (message) => message.role === 'user',
    )!.content;
    if (!prompt.startsWith('grouping-pair:v1'))
      throw new Error('Unexpected grouping prompt');
    const ids = [...prompt.matchAll(/"id":"([^"]+)","text":/gu)].map(
      (match) => match[1]!,
    );
    visit();
    const content = JSON.stringify({
      relation: 'same',
      confidence: 'high',
      reason: 'Scripted common outcome',
      supportingMessageIds: [
        ids[0],
        invalidFirst && calls++ === 0 ? 'unknown' : ids.at(-1),
      ],
    });
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content } }],
      usage: { prompt_tokens: 12, completion_tokens: 4 },
    });
  };
}
