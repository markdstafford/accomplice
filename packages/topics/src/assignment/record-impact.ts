import { and, eq, inArray, sql } from 'drizzle-orm';
import { conversationProjectedMembers as members } from '@accomplice/conversations';
import {
  evidenceMaterial,
  placeMaterial,
  sourceEvidence as facts,
  sourceMessages as messages,
  sourcePlaces as places,
  knownPlaceType,
  sourceWorkItems as items,
  type RecordIdentity,
  type RecordProjectionChange,
} from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import type { Fact, SourceBinding } from '../mappings.js';
import {
  personalTopicBasisSupport as support,
  personalTopicMappings as mappings,
} from '../schema/topics.js';

const identity = (f: Fact): RecordIdentity => ({
  sourceId: f.subjectSourceId,
  identifier: f.subjectIdentifier,
});
type Assertion = Fact['assertion'];
export function affectsTopicFacts(assertion: Assertion) {
  return (
    assertion.state === 'asserted' &&
    (assertion.value.kind === 'topic-grouping' ||
      assertion.value.kind === 'work-item-discussion' ||
      assertion.value.kind === 'resolved-work-item-reference' ||
      assertion.value.kind === 'work-item-topic-link')
  );
}

/** The reverse walk mirrors only the typed paths that mappingProofs can use. */
export function recordImpact(
  db: ReadDatabase,
  viewer: string,
  live: SourceBinding,
  changes: readonly RecordProjectionChange[],
) {
  const addresses = new Set<string>();
  const refs = new Set<string>();
  const directs = new Map<string, RecordIdentity>();
  const work = new Map<string, RecordIdentity>();
  const add = (set: Map<string, RecordIdentity>, key: RecordIdentity) =>
    set.set(JSON.stringify([key.sourceId, key.identifier]), key);
  const rowsForSource = (column: 'place' | 'message', key: RecordIdentity) => {
    if (key.sourceId !== live.sourceId) return;
    const anchors = db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.sourceId, key.sourceId),
          eq(
            column === 'place' ? messages.placeId : messages.identifier,
            key.identifier,
          ),
        ),
      );
    for (const { address } of db
      .select({ address: members.address })
      .from(members)
      .where(
        and(
          eq(members.viewer, live.viewer),
          inArray(members.messageId, anchors),
        ),
      )
      .groupBy(members.address)
      .all())
      addresses.add(address);
  };
  const mapped = (sourceId: string, kind: 'place' | 'work_item', id: string) =>
    !!db
      .select({ id: mappings.id })
      .from(mappings)
      .where(
        and(
          eq(mappings.viewer, viewer),
          eq(mappings.sourceId, sourceId),
          eq(mappings.kind, kind),
          eq(mappings.targetId, id),
        ),
      )
      .limit(1)
      .get();
  const workMappings = !!db
    .select({ id: mappings.id })
    .from(mappings)
    .where(
      and(
        eq(mappings.viewer, viewer),
        inArray(mappings.kind, ['work_item', 'grouping']),
      ),
    )
    .limit(1)
    .get();
  let invalidate = false;
  const reverseLinks = (
    endpoint: 'target' | 'throughTicket',
    key: RecordIdentity,
  ) => {
    // Use the JSON expression indexes for the exact typed endpoint. Never
    // traverse generic reference chains or recursively follow tickets.
    const match =
      endpoint === 'target'
        ? sql`json_extract(${facts.assertion}, '$.value.target.sourceId') = ${key.sourceId}
        AND json_extract(${facts.assertion}, '$.value.target.identifier') = ${key.identifier}`
        : sql`json_extract(${facts.assertion}, '$.value.throughTicket.sourceId') = ${key.sourceId}
        AND json_extract(${facts.assertion}, '$.value.throughTicket.identifier') = ${key.identifier}`;
    return db
      .select()
      .from(facts)
      .where(and(match, eq(facts.current, true)))
      .all()
      .flatMap((fact) =>
        fact.assertion.state === 'asserted' &&
        fact.assertion.value.kind === 'work-item-topic-link'
          ? [{ subject: identity(fact), value: fact.assertion.value }]
          : [],
      );
  };
  const groupChanged = (
    authority: string,
    key: RecordIdentity,
    factKey: string,
  ) => {
    const used = db
      .select({ id: mappings.id })
      .from(mappings)
      .innerJoin(facts, eq(facts.id, mappings.targetId))
      .where(
        and(
          eq(mappings.viewer, viewer),
          eq(mappings.sourceId, key.sourceId),
          eq(mappings.kind, 'grouping'),
          eq(facts.sourceId, authority),
          eq(facts.subjectIdentifier, key.identifier),
          eq(facts.factKey, factKey),
        ),
      )
      .limit(1)
      .get();
    if (!used) return;
    invalidate = true;
    for (const { subject, value } of reverseLinks('target', key)) {
      if (value.targetKind === 'grouping') add(work, subject);
    }
  };
  const observeFact = (
    assertion: Assertion,
    subject: RecordIdentity,
    authority: string,
    key: string,
  ) => {
    if (assertion.state !== 'asserted') return;
    const { value } = assertion;
    switch (value.kind) {
      case 'topic-grouping':
        groupChanged(authority, subject, key);
        break;
      case 'work-item-topic-link':
        add(work, subject);
        // This can be the confirming account link on a ticket.
        if (!value.throughTicket) add(directs, subject);
        break;
      case 'work-item-discussion':
        rowsForSource('place', value.place);
        break;
      case 'resolved-work-item-reference':
        rowsForSource('message', value.message);
        break;
    }
  };

  for (const change of changes) {
    if (change.kind === 'place' && change.change !== 'access-changed') {
      const place = db
        .select()
        .from(places)
        .where(eq(places.id, change.id))
        .get();
      if (
        !place ||
        !knownPlaceType(place) ||
        !mapped(place.sourceId, 'place', place.id)
      )
        continue;
      invalidate = true;
      // Names are mapping UI metadata, not judge inputs.
      if (change.change !== 'edited') {
        refs.add(placeMaterial(place));
        rowsForSource('place', place);
      }
    } else if (workMappings && change.kind === 'work-item') {
      const item = db.select().from(items).where(eq(items.id, change.id)).get();
      if (!item) continue;
      refs.add('source-work-item:' + item.id);
      if (mapped(item.sourceId, 'work_item', item.id)) invalidate = true;
      add(work, item);
      add(directs, item);
      for (const { subject, value } of reverseLinks('target', item)) {
        if (value.targetKind === 'work_item') add(work, subject);
      }
    } else if (workMappings && change.kind === 'evidence') {
      if (change.previous) refs.add(evidenceMaterial(change.previous));
      if (change.previousFact)
        observeFact(
          change.previousFact.assertion,
          identity(change.previousFact),
          change.previousFact.sourceId,
          change.previousFact.factKey,
        );
      observeFact(
        change.fact.assertion,
        change.fact.subject,
        change.fact.sourceId,
        change.fact.factKey,
      );
    }
  }
  for (const key of directs.values())
    for (const { subject } of reverseLinks('throughTicket', key))
      add(work, subject);
  for (const key of work.values()) {
    for (const { assertion } of db
      .select({ assertion: facts.assertion })
      .from(facts)
      .where(
        and(
          eq(facts.subjectSourceId, key.sourceId),
          eq(facts.subjectIdentifier, key.identifier),
          eq(facts.subjectKind, 'work-item'),
          eq(facts.current, true),
        ),
      )
      .all()) {
      if (assertion.state !== 'asserted') continue;
      if (assertion.value.kind === 'work-item-discussion')
        rowsForSource('place', assertion.value.place);
      if (assertion.value.kind === 'resolved-work-item-reference')
        rowsForSource('message', assertion.value.message);
    }
  }
  // Bound the SQL parameter count even on large native sync pages.
  const prior = [...refs];
  for (let i = 0; i < prior.length; i += 64)
    for (const { address } of db
      .select({ address: support.address })
      .from(support)
      .where(
        and(
          eq(support.viewer, viewer),
          inArray(support.ref, prior.slice(i, i + 64)),
        ),
      )
      .groupBy(support.address)
      .all())
      addresses.add(address);
  return { addresses, invalidate };
}
