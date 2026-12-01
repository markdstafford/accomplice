import { and, asc, eq, gt, gte, lte, ne, or } from 'drizzle-orm';
import { sourceMessages, sourceReferences } from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import {
  eventKey,
  qualifiesReference,
  referenceKey,
  type Citation,
  type Observation,
} from './signals.js';
import { slackTarget } from '../links/links.js';
import { conversationMembership } from '../schema/conversations.js';
import { groupingParts } from '../schema/grouping.js';
import type { GroupingTuning } from '../tuning.js';
import { capture, readable, unitParts, type Side } from '../grouping/inputs.js';
import { messageRef } from '../identity/proof.js';

type Ref = typeof sourceReferences.$inferSelect;
export const distinctTargets = (side: Side) =>
  new Map(side.references.map((r) => [referenceKey(r), r]));
export const isHub = (side: Side, tuning: GroupingTuning) =>
  distinctTargets(side).size >= tuning.hubTargetCount;
const crossTool = (r: Ref) => r.namespace !== 'slack';

type BucketCursor = { id: string; position: number };
export function* bucket(
  db: ReadDatabase,
  namespace: Ref['namespace'],
  identifier: string,
  from?: number,
  to?: number,
  after?: BucketCursor,
  nativeEvent?: string,
) {
  for (;;) {
    const page = db
      .select({
        ref: sourceReferences,
        message: sourceMessages,
        unit: conversationMembership.unitId,
      })
      .from(sourceReferences)
      .innerJoin(
        sourceMessages,
        eq(sourceMessages.id, sourceReferences.messageId),
      )
      .innerJoin(
        conversationMembership,
        eq(conversationMembership.messageId, sourceMessages.id),
      )
      .where(
        and(
          eq(sourceReferences.namespace, namespace),
          eq(sourceReferences.identifier, identifier),
          nativeEvent === undefined
            ? undefined
            : eq(sourceReferences.nativeEvent, nativeEvent),
          from === undefined ? undefined : gte(sourceMessages.sourceTime, from),
          to === undefined ? undefined : lte(sourceMessages.sourceTime, to),
          after &&
            or(
              gt(sourceReferences.messageId, after.id),
              and(
                eq(sourceReferences.messageId, after.id),
                gt(sourceReferences.position, after.position),
              ),
            ),
        ),
      )
      .orderBy(asc(sourceReferences.messageId), asc(sourceReferences.position))
      .limit(128)
      .all();
    yield* page;
    if (page.length < 128) return;
    const last = page.at(-1)!;
    after = { id: last.message.id, position: last.ref.position };
  }
}

export function resolveSlack(db: ReadDatabase, identifier: string) {
  const parsed = /^([^/]+)\/([^/]+)\/([^/]+)$/u.exec(identifier);
  if (!parsed) return;
  const rows = db
    .select()
    .from(sourceMessages)
    .where(
      and(
        eq(sourceMessages.placeId, parsed[2]!),
        eq(sourceMessages.timestamp, parsed[3]!),
      ),
    )
    .all();
  return rows.find((m) => slackTarget(db, m) === identifier);
}

export function explicitObservations(
  db: ReadDatabase,
  left: Side,
  right: Side,
  tuning: GroupingTuning,
  viewer: string,
) {
  const raw: Observation[] = [];
  const witnesses = new Set<string>();
  const leftHub = isHub(left, tuning),
    rightHub = isHub(right, tuning);
  for (const [a, b, outboundLeft, hub] of [
    [left, right, true, leftHub],
    [right, left, false, rightHub],
  ] as const) {
    const targets = new Map(
      b.rows.flatMap((m) => {
        const target = slackTarget(db, m);
        return target ? [[target, m.id] as const] : [];
      }),
    );
    for (const ref of a.references) {
      const target = ref.namespace === 'slack' && targets.get(ref.identifier);
      if (target)
        raw.push({
          code: 'slack_link',
          left: outboundLeft ? ref.messageId : target,
          right: outboundLeft ? target : ref.messageId,
          marker: ref.identifier,
          ...(outboundLeft ? { hubLeft: hub } : { hubRight: hub }),
        });
    }
  }
  const markers = new Set<string>();
  const at = new Map(
    [...left.rows, ...right.rows].map((m) => [m.id, m.sourceTime]),
  );
  const rightByTarget = new Map<string, Ref[]>();
  for (const r of right.references) {
    const key = referenceKey(r);
    const rows = rightByTarget.get(key) ?? [];
    rows.push(r);
    rightByTarget.set(key, rows);
  }
  for (const a of left.references)
    for (const b of rightByTarget.get(referenceKey(a)) ?? []) {
      const event = eventKey(a);
      if (event && event === eventKey(b))
        raw.push({
          code: 'relayed_event',
          left: a.messageId,
          right: b.messageId,
          marker: event,
        });
      if (!crossTool(a)) continue;
      markers.add(referenceKey(a));
      const timeA = at.get(a.messageId)!,
        timeB = at.get(b.messageId)!;
      const newer = Math.max(timeA, timeB);
      if (Math.abs(timeA - timeB) > tuning.referenceWindowMs) continue;
      const citations: Citation[] = [];
      for (const row of bucket(
        db,
        a.namespace,
        a.identifier,
        newer - tuning.referenceWindowMs,
        newer,
      )) {
        if (
          !readable(db, row.message, viewer) ||
          !capture(db, messageRef(row.message.id))
        )
          continue;
        witnesses.add(row.message.id);
        // The cap counts original structural units, not multiple slices of a unit.
        citations.push({
          message: row.message.id,
          unit: row.unit,
          at: row.message.sourceTime,
        });
      }
      if (
        qualifiesReference(
          { unit: '', message: a.messageId, at: timeA },
          { unit: '', message: b.messageId, at: timeB },
          citations,
          tuning,
        )
      )
        raw.push({
          code: 'shared_reference',
          left: a.messageId,
          right: b.messageId,
          marker: referenceKey(a),
          hubLeft: leftHub,
          hubRight: rightHub,
        });
    }
  return { raw, witnesses, markers };
}

export function candidateParts(
  db: ReadDatabase,
  side: Side,
  tuning: GroupingTuning,
  viewer: string,
  self: string,
  after: string,
  limit: number,
  similarity = true,
) {
  const units = new Set<string>();
  const addMessage = (message: typeof sourceMessages.$inferSelect) => {
    if (!readable(db, message, viewer)) return;
    const member = db
      .select()
      .from(conversationMembership)
      .where(eq(conversationMembership.messageId, message.id))
      .get();
    if (member) units.add(member.unitId);
  };
  const at = new Map(side.rows.map((row) => [row.id, row.sourceTime]));
  for (const ref of side.references) {
    if (ref.namespace === 'slack') {
      const target = resolveSlack(db, ref.identifier);
      if (target) addMessage(target);
    } else {
      const time = at.get(ref.messageId)!;
      for (const r of bucket(
        db,
        ref.namespace,
        ref.identifier,
        time - tuning.referenceWindowMs,
        time + tuning.referenceWindowMs,
      ))
        addMessage(r.message);
    }
    if (ref.nativeEvent) {
      for (const r of bucket(
        db,
        ref.namespace,
        ref.identifier,
        undefined,
        undefined,
        undefined,
        ref.nativeEvent,
      ))
        addMessage(r.message);
    }
  }
  for (const message of side.rows) {
    const target = slackTarget(db, message);
    if (!target) continue;
    for (const r of bucket(db, 'slack', target)) addMessage(r.message);
  }
  const keys = new Set<string>();
  for (const unit of units)
    for (const p of unitParts(db, unit))
      if (p.id > after && p.id !== self) keys.add(p.id);
  // Parts reached through a reference or link. The rest are time-window
  // neighbors, which only similarity can admit.
  const explicit = new Set(keys);
  // Time-window neighbors can only qualify through similarity. Without a
  // serving vector for this part they cannot produce a signal, so don't walk
  // them: its publication wakes this scan again.
  if (similarity) {
    const page = db
      .select({ id: groupingParts.id })
      .from(groupingParts)
      .where(
        and(
          gt(groupingParts.id, after),
          ne(groupingParts.id, self),
          gte(groupingParts.end, side.prompt.start - tuning.similarityWindowMs),
          lte(groupingParts.start, side.prompt.end + tuning.similarityWindowMs),
        ),
      )
      .orderBy(groupingParts.id)
      .limit(limit)
      .all();
    for (const row of page) keys.add(row.id);
  }
  return { ids: [...keys].sort().slice(0, limit), explicit };
}
