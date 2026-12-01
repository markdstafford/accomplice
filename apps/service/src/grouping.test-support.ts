import type { AiFetch } from '@accomplice/ai';
import type { DatabaseTransaction } from '@accomplice/store';
import { sql } from 'drizzle-orm';

export function installGroupingRoute(tx: DatabaseTransaction) {
  const target = {
    kind: 'remote',
    endpointId: 'scripted-grouping',
    protocol: 'openai-compatible',
    baseAddress: 'http://127.0.0.1:9999/v1',
    credentialId: null,
    allowInsecureLoopback: true,
  };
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
