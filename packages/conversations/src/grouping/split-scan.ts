import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { sourceMessages } from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import { messageRef } from '../identity/proof.js';
import { buildSplitPrompt, type PromptMessage } from '../judge/prompt.js';
import { conversationMembership } from '../schema/conversations.js';
import { groupingAfterOutcome, groupingReviewed } from '../schema/grouping.js';
import { capture, readable } from './inputs.js';

const maxWindowMessages = 128;
const seconds = sql`CAST(${sourceMessages.timestamp} AS INTEGER)`;
const fraction = sql`rtrim(substr(${sourceMessages.timestamp}, instr(${sourceMessages.timestamp}, '.') + 1), '0')`;
const sourceOrder = [
  seconds,
  fraction,
  sourceMessages.sourceId,
  sourceMessages.identifier,
] as const;

// Match compareSource without converting fractions to REAL (Slack times can
// differ by less than a millisecond).
export function splitWindow(
  db: ReadDatabase,
  conversation: string,
  viewer: string,
  budget: number,
) {
  const pending = db
    .select({ message: sourceMessages })
    .from(conversationMembership)
    .innerJoin(
      sourceMessages,
      eq(sourceMessages.id, conversationMembership.messageId),
    )
    .leftJoin(
      groupingReviewed,
      eq(groupingReviewed.message, conversationMembership.messageId),
    )
    .leftJoin(
      groupingAfterOutcome,
      eq(groupingAfterOutcome.message, conversationMembership.messageId),
    )
    .where(
      and(
        eq(conversationMembership.conversationId, conversation),
        eq(sourceMessages.deleted, false),
        or(
          isNull(groupingReviewed.message),
          eq(groupingAfterOutcome.checked, false),
        ),
      ),
    )
    .orderBy(...sourceOrder.map(asc))
    .limit(maxWindowMessages + 1)
    .all()
    .map(({ message }) => message);
  const first = pending[0];
  if (!first) return;
  const [whole, subsecond] = first.timestamp.split('.') as [string, string];
  const preceding = db
    .select({ message: sourceMessages })
    .from(conversationMembership)
    .innerJoin(
      sourceMessages,
      eq(sourceMessages.id, conversationMembership.messageId),
    )
    .where(
      and(
        eq(conversationMembership.conversationId, conversation),
        eq(sourceMessages.deleted, false),
        sql`(${sql.join([...sourceOrder], sql`, `)}) < (${Number(whole)}, ${subsecond.replace(/0+$/u, '')}, ${first.sourceId}, ${first.identifier})`,
      ),
    )
    .orderBy(...sourceOrder.map(desc))
    .limit(3)
    .all()
    .map(({ message }) => message)
    .reverse();
  const read = (row: typeof first, maxChars: number) => {
    const evidence =
      readable(db, row, viewer) && capture(db, messageRef(row.id));
    if (!evidence) return;
    const text = row.text ?? '';
    const message: PromptMessage = {
      id: row.id,
      time: row.sourceTime,
      text: text.length > maxChars ? text.slice(0, maxChars) + '…' : text,
    };
    return { row, evidence, message };
  };
  const before = preceding.flatMap(
    (row) => read(row, Math.min(500, Math.floor(budget / 12))) ?? [],
  );
  const overlap = before.pop();
  const context = before.map(({ message }) => message);
  const reviewed = overlap ? [overlap.message] : [];
  const fresh: NonNullable<ReturnType<typeof read>>[] = [];
  let prompt: string | undefined;
  for (const row of pending.slice(0, maxWindowMessages)) {
    const item = read(row, Math.min(1800, Math.floor(budget / 4)));
    if (!item) break;
    reviewed.push(item.message);
    const next = buildSplitPrompt(
      reviewed,
      context,
      budget,
      overlap?.message.id,
    );
    if (!next) {
      reviewed.pop();
      break;
    }
    fresh.push(item);
    prompt = next;
  }
  if (!prompt) return;
  const readSet = [...before, ...(overlap ? [overlap] : []), ...fresh];
  const complete = pending.length === fresh.length;
  const full =
    complete &&
    !preceding.length &&
    db.get<{ total: number }>(sql`
    SELECT count(*) AS total FROM ${conversationMembership}
    JOIN ${sourceMessages} ON ${sourceMessages.id} = ${conversationMembership.messageId}
    WHERE ${conversationMembership.conversationId} = ${conversation} AND NOT ${sourceMessages.deleted}
  `)?.total === fresh.length;
  return {
    prompt,
    context,
    reviewed,
    complete,
    full,
    overlap: overlap?.message.id,
    fresh: fresh.map(({ message }) => message.id),
    manifest: readSet.map(({ evidence }) => evidence),
    rows: readSet.map(({ row }) => row),
  };
}
