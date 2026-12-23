import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';
import { modelExcerpt, projectModelBody } from '@accomplice/markdown';
import { readModelBodies, sourceMessages } from '@accomplice/sources';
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
const unchecked = or(
  isNull(groupingReviewed.message),
  eq(groupingAfterOutcome.checked, false),
)!;
// Even an empty excerpt takes up JSON structure. Use a lower bound to
// rule out a full prompt before loading historical message bodies.
const minMessageChars = JSON.stringify({ id: '', text: '', time: 0 }).length;

function captureMessage(
  db: ReadDatabase,
  row: typeof sourceMessages.$inferSelect,
  viewer: string,
  bodies: ReadonlyMap<string, string>,
  maxChars = Infinity,
) {
  const evidence = readable(db, row, viewer) && capture(db, messageRef(row.id));
  if (!evidence) return;
  const markdown = row.originalMissing ? undefined : bodies.get(row.id);
  const message: PromptMessage = {
    id: row.id,
    time: row.sourceTime,
    text: markdown === undefined ? '' : modelExcerpt(markdown, maxChars),
    meaningful: markdown !== undefined && projectModelBody(markdown).meaningful,
  };
  return { row, evidence, message, missing: markdown === undefined };
}

function fullWindow(
  db: ReadDatabase,
  conversation: string,
  viewer: string,
  budget: number,
) {
  const min = db.get<{ chars: number }>(sql`
    SELECT coalesce(sum(chars), 0) AS chars FROM (
      SELECT ${minMessageChars} + length(${sourceMessages.id}) AS chars
      FROM ${conversationMembership}
      JOIN ${sourceMessages} ON ${sourceMessages.id} = ${conversationMembership.messageId}
      WHERE ${conversationMembership.conversationId} = ${conversation} AND NOT ${sourceMessages.deleted}
      LIMIT ${Math.floor(budget / minMessageChars) + 1}
    )`);
  if (!min?.chars || min.chars > budget) return;

  const rows = db
    .select({
      row: sourceMessages,
      unchecked: sql<boolean>`${unchecked}`.mapWith(Boolean),
    })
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
      ),
    )
    .orderBy(...sourceOrder.map(asc))
    .all();
  const fresh = rows.flatMap(({ row, unchecked }) =>
    unchecked ? [row.id] : [],
  );
  if (!fresh.length) return;
  if (rows.some(({ row }) => !readable(db, row, viewer))) return;
  const bodies = readModelBodies(
    db,
    rows.filter(({ row }) => !row.originalMissing).map(({ row }) => row.id),
  );
  const readSet = rows.map(({ row }) =>
    captureMessage(db, row, viewer, bodies),
  );
  if (readSet.some((item) => !item)) return;
  const reviewed = readSet.map((item) => item!.message);
  const context: PromptMessage[] = [];
  const prompt = buildSplitPrompt(reviewed, context, budget);
  if (!prompt || !reviewed.some((m) => m.meaningful)) return;
  return {
    prompt,
    context,
    reviewed,
    complete: true,
    full: true,
    overlap: undefined,
    fresh,
    manifest: readSet.map((item) => item!.evidence),
    rows: rows.map(({ row }) => row),
    missing: readSet.flatMap((item) => (item?.missing ? [item.row.id] : [])),
    citeable: reviewed.filter((m) => m.meaningful).map(({ id }) => id),
  };
}

// Match compareSource without converting fractions to REAL (Slack times can
// differ by less than a millisecond).
export function splitWindow(
  db: ReadDatabase,
  conversation: string,
  viewer: string,
  budget: number,
  continuing: boolean,
) {
  if (!continuing) {
    const full = fullWindow(db, conversation, viewer, budget);
    if (full) return full;
  }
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
        unchecked,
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
  const bodies = readModelBodies(
    db,
    [...preceding, ...pending.slice(0, maxWindowMessages)]
      .filter((m) => !m.originalMissing && readable(db, m, viewer))
      .map(({ id }) => id),
  );
  const before = preceding.flatMap(
    (row) =>
      captureMessage(
        db,
        row,
        viewer,
        bodies,
        Math.min(500, Math.floor(budget / 12)),
      ) ?? [],
  );
  const overlap = before.pop();
  const context = before.map(({ message }) => message);
  const reviewed = overlap ? [overlap.message] : [];
  const fresh: NonNullable<ReturnType<typeof captureMessage>>[] = [];
  let prompt: string | undefined;
  for (const row of pending.slice(0, maxWindowMessages)) {
    const item = captureMessage(
      db,
      row,
      viewer,
      bodies,
      Math.min(1800, Math.floor(budget / 4)),
    );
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
  if (!prompt || !reviewed.some((m) => m.meaningful)) return;
  const readSet = [...before, ...(overlap ? [overlap] : []), ...fresh];
  const complete = pending.length === fresh.length;
  return {
    prompt,
    context,
    reviewed,
    complete,
    full: false,
    overlap: overlap?.message.id,
    fresh: fresh.map(({ message }) => message.id),
    manifest: readSet.map(({ evidence }) => evidence),
    rows: readSet.map(({ row }) => row),
    missing: readSet.flatMap((item) => (item.missing ? [item.row.id] : [])),
    citeable: reviewed.filter((m) => m.meaningful).map(({ id }) => id),
  };
}
