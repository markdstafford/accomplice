import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { AttentionEvidence, AttentionMatch } from '@accomplice/contract';
import type { ConversationBinding } from '@accomplice/conversations';
import type { MaterialEvidence } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { evidenceKey } from '../policy/combine.js';
import { rowKey, rowScope } from './scopes.js';
import {
  attentionReplySpans as spans,
  type ReplySnapshot,
  type Snapshot,
} from './schema.js';

type Kind = typeof spans.$inferSelect.kind;
type Values = Map<Kind, Set<string>>;
const kinds = [
  'support',
  'match',
  'importance',
  'evidence',
  'importance-evidence',
] as const;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Only additions and removals write rows; unchanged entries span arbitrarily
// many batches. A reappearing entry starts a new span, never widens an old one.
function writeSpans(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  itemId: string,
  sequence: number,
  next: Values,
) {
  const current = tx.db
    .select({ id: spans.id, kind: spans.kind, value: spans.value })
    .from(spans)
    .where(
      and(
        rowScope(spans, binding, itemId),
        isNull(spans.until),
        inArray(spans.kind, [...next.keys()]),
      ),
    )
    .all();
  const end = tx.db
    .update(spans)
    .set({ until: sequence })
    .where(eq(spans.id, sql.placeholder('id')))
    .prepare();
  for (const entry of current)
    if (!next.get(entry.kind)!.delete(entry.value)) end.run({ id: entry.id });
  const insert = tx.db
    .insert(spans)
    .values({
      ...rowKey(binding, itemId),
      from: sequence,
      kind: sql.placeholder('kind'),
      value: sql.placeholder('value'),
    })
    .prepare();
  for (const [kind, values] of next)
    for (const value of values) insert.run({ kind, value });
}

export function recordReplyMembers(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  itemId: string,
  sequence: number,
  ids: readonly string[],
) {
  writeSpans(
    tx,
    binding,
    itemId,
    sequence,
    new Map([['member', new Set(ids)]]),
  );
}

function matchKey({ ruleId, askId }: Pick<AttentionMatch, 'ruleId' | 'askId'>) {
  return JSON.stringify([ruleId, askId]);
}

export function recordReplyJudgment(
  tx: DatabaseTransaction,
  binding: ConversationBinding,
  sequence: number,
  { itemId, detail, support }: Snapshot,
): ReplySnapshot {
  const values: Values = new Map(kinds.map((kind) => [kind, new Set()]));
  for (const edge of support) values.get('support')!.add(JSON.stringify(edge));
  function capture(
    matches: AttentionMatch[],
    kind: 'match' | 'importance',
    cites: 'evidence' | 'importance-evidence',
  ) {
    const order = new Set<string>();
    for (const { evidence, ...match } of matches) {
      order.add(match.ruleId);
      values.get(kind)!.add(JSON.stringify(match));
      const key = matchKey(match);
      for (const entry of evidence)
        values.get(cites)!.add(JSON.stringify([key, entry]));
    }
    return [...order];
  }
  const result: ReplySnapshot = { detail, rules: [], importanceRules: [] };
  if (detail.state !== 'pending') {
    const { matches, importanceMatches, ...why } = detail.why;
    result.rules = capture(matches, 'match', 'evidence');
    if (importanceMatches)
      result.importanceRules = capture(
        importanceMatches,
        'importance',
        'importance-evidence',
      );
    result.detail = {
      ...detail,
      why: { ...why, matches: [], importanceMatches: importanceMatches && [] },
    };
  }
  writeSpans(tx, binding, itemId, sequence, values);
  return result;
}

export function expandReply(
  db: ReadDatabase,
  binding: ConversationBinding,
  itemId: string,
  sequence: number,
  { detail, rules, importanceRules }: ReplySnapshot,
): Snapshot {
  const entries = db
    .select({ kind: spans.kind, value: spans.value })
    .from(spans)
    .where(
      and(
        rowScope(spans, binding, itemId),
        lte(spans.from, sequence),
        or(isNull(spans.until), gt(spans.until, sequence)),
      ),
    )
    .all();
  const members: string[] = [];
  const support: MaterialEvidence[] = [];
  const matches: Omit<AttentionMatch, 'evidence'>[] = [];
  const importance: typeof matches = [];
  const evidence = new Map<string, AttentionEvidence[]>();
  const importanceEvidence = new Map<string, AttentionEvidence[]>();
  for (const { kind, value } of entries) {
    switch (kind) {
      case 'member':
        members.push(value);
        break;
      case 'support':
        support.push(JSON.parse(value) as MaterialEvidence);
        break;
      case 'match':
        matches.push(JSON.parse(value) as (typeof matches)[number]);
        break;
      case 'importance':
        importance.push(JSON.parse(value) as (typeof matches)[number]);
        break;
      default: {
        const [key, citation] = JSON.parse(value) as [
          string,
          AttentionEvidence,
        ];
        const target = kind === 'evidence' ? evidence : importanceEvidence;
        const list = target.get(key) ?? [];
        list.push(citation);
        target.set(key, list);
      }
    }
  }
  function restore(
    list: typeof matches,
    citations: typeof evidence,
    order: string[],
  ) {
    // combine emits matches by policy order, then ask ID, and canonical citations.
    const positions = new Map(order.map((rule, index) => [rule, index]));
    return list
      .sort(
        (a, b) =>
          positions.get(a.ruleId)! - positions.get(b.ruleId)! ||
          compare(a.askId ?? '', b.askId ?? ''),
      )
      .map((match) => ({
        ...match,
        evidence: (citations.get(matchKey(match)) ?? []).sort((a, b) =>
          compare(evidenceKey(a), evidenceKey(b)),
        ),
      }));
  }
  return {
    itemId,
    members: members.sort(),
    support,
    detail:
      detail.state === 'pending'
        ? detail
        : {
            ...detail,
            why: {
              ...detail.why,
              matches: restore(matches, evidence, rules),
              importanceMatches:
                detail.why.importanceMatches &&
                restore(importance, importanceEvidence, importanceRules),
            },
          },
  };
}
