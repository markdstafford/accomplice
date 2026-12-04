import type { AiFetch } from '@accomplice/ai';
import type { AskTurn } from './grouping.test-support.js';

export const modelNames = [
  'claude-haiku-4-5-20251001',
  'claude-sonnet-4-6',
] as const;
export const profileModel: AiFetch = async (request, init) => {
  const url = new URL(
    request instanceof Request ? request.url : String(request),
  );
  if (url.pathname.includes('/models'))
    return Response.json({
      data: modelNames.map((id) => ({ id })),
      has_more: false,
      object: 'list',
    });
  const requestBody = JSON.parse(
    String(
      init?.body ?? (request instanceof Request ? await request.text() : '{}'),
    ),
  );
  const prompt = String(requestBody.messages?.[0]?.content ?? '');
  const last = prompt.split('\n').at(-1) ?? '';
  let body: unknown;
  if (prompt.startsWith('Task asks / generate')) {
    const input = JSON.parse(last) as AskTurn;
    body = {
      outstanding: input.messages
        .filter(
          ({ text, author, own }) =>
            !own && author && text?.startsWith('Request: '),
        )
        .map(({ id, text, author }) => ({
          kind: 'decision',
          askerId: author,
          introducingMessageId: id,
          supportingMessageIds: [id],
          text: text!.slice(9),
          existingAskId:
            input.prior.find(
              ({ introducingMessageId }) => introducingMessageId === id,
            )?.id ?? null,
        })),
      handled: [],
    };
  } else if (prompt.startsWith('Task asks / check')) {
    const input = JSON.parse(last) as AskTurn;
    body = {
      decisions: input.prior
        .filter(({ status }) => status === 'outstanding')
        .map(({ id }) => ({ status: 'kept', askId: id })),
    };
  } else if (prompt.startsWith('Assess these attention rules')) {
    const input = JSON.parse(last) as {
      rules: { id: string; askIds: (string | null)[] }[];
      topics: { relationship: string }[] | null;
      messages: { id: string; text: string | null }[];
    };
    const rollout = input.messages.find(({ text }) =>
      text?.startsWith('Request: Approve'),
    );
    body = {
      decisions: input.rules.flatMap(({ id, askIds }) =>
        askIds.map((askId) => {
          const match =
            id === 'owned-decision' &&
            askId !== null &&
            rollout &&
            input.topics?.some(({ relationship }) => relationship === 'owner');
          return {
            ruleId: id,
            askId,
            matched: !!match,
            messageIds: match ? [rollout.id] : [],
          };
        }),
      ),
    };
  } else {
    const schema = requestBody.output_config?.format?.schema?.properties ?? {};
    if ('title' in schema)
      body = {
        title: 'Synthetic conversation',
        state: 'Open',
        outcome: null,
        mover: [],
        progress: null,
      };
    else if ('summary' in schema) body = { summary: 'Synthetic summary' };
    else if ('verdict' in schema)
      body = {
        verdict: 'unsettled',
        witnesses: [],
        reason: 'Unsettled in fixture',
      };
    else if ('judgments' in schema) {
      const input = JSON.parse(last) as {
        topics?: { id?: string; topicId?: string }[];
      };
      body = {
        judgments: (input.topics ?? []).map((topic) => ({
          topicId: topic.id ?? topic.topicId,
          belongs: false,
          reason: 'Not mapped',
          supportingMessageIds: [],
        })),
      };
    } else
      return Response.json(
        {
          error: {
            type: 'invalid_request_error',
            message: 'Fixture task unavailable',
          },
        },
        { status: 400 },
      );
  }
  return Response.json({
    id: 'fixture-turn',
    type: 'message',
    role: 'assistant',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify(body) }],
    usage: { input_tokens: 10, output_tokens: 5 },
  });
};
