import { and, eq, gt, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { TopicBasis, TopicTarget } from '@accomplice/contract';
import {
  PropertyAccessError,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import {
  evidenceMaterial,
  lastKnownPlaceAccess,
  placeAccessEvidence,
  placeMaterial,
  readSlackSource,
  sourceEvidence,
  sourceMessages,
  sourcePlaces,
  knownPlaceTypeWhere,
  knownPlaceType,
  sourceReferences,
  sources,
  sourceWorkItems,
  type RecordIdentity,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { TopicError, type Topic } from './catalog.js';
import { personalTopicMappings as mappings } from './schema/topics.js';

export type Message = typeof sourceMessages.$inferSelect;
export type MappingMessage = Pick<
  Message,
  'id' | 'sourceId' | 'identifier' | 'placeId' | 'deleted' | 'originalMissing'
>;
export type Fact = typeof sourceEvidence.$inferSelect;
export type Mapping = typeof mappings.$inferSelect;
export type SourceBinding = {
  sourceId: string;
  viewer: string;
  workspaceId: string;
};

export function binding(db: ReadDatabase): SourceBinding | undefined {
  const source = readSlackSource(db);
  if (source?.status === 'connected' && !source.health.accessIssue)
    return {
      sourceId: source.id,
      viewer: source.identity.slackUserId,
      workspaceId: source.identity.workspaceId,
    };
}

function sourceReadable(
  db: ReadDatabase,
  sourceId: string,
  live: SourceBinding,
) {
  if (live.sourceId === sourceId) return true;
  return (
    db
      .select({ status: sources.status })
      .from(sources)
      .where(eq(sources.id, sourceId))
      .get()?.status === 'connected'
  );
}

export const placeOf = (message: Pick<Message, 'sourceId' | 'placeId'>) => ({
  sourceId: message.sourceId,
  identifier: message.placeId,
});
const same = (a: RecordIdentity, b: RecordIdentity) =>
  a.sourceId === b.sourceId && a.identifier === b.identifier;
export function visiblePlace(
  db: ReadDatabase,
  place: RecordIdentity,
  live: SourceBinding,
) {
  return (
    sourceReadable(db, place.sourceId, live) &&
    placeAccessEvidence(db, place, live.viewer)?.visible === true
  );
}

export function permit(
  db: ReadDatabase,
  properties: Properties,
  refs: readonly string[],
): MaterialEvidence[] | undefined {
  try {
    return [...new Set(refs)].map((ref) =>
      properties.captureLastKnownEvidence(db, ref),
    );
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
  }
}

const targetOf = ({ kind, sourceId, targetId }: Mapping): TopicTarget => ({
  kind,
  sourceId,
  id: targetId,
});
const owned = (row: Topic) =>
  and(eq(mappings.viewer, row.viewer), eq(mappings.topicId, row.topicId));
const targetKey = ({ kind, sourceId, id }: TopicTarget) =>
  JSON.stringify([kind, sourceId, id]);
const sameTarget = (a: TopicTarget, b: TopicTarget) =>
  targetKey(a) === targetKey(b);
type VisibleTarget = { label: string; native: RecordIdentity; refs: string[] };

function visibleScope(
  db: ReadDatabase,
  visibility: Fact['visibility'] | null,
  live: SourceBinding,
) {
  return (
    visibility?.viewer === live.viewer &&
    (!visibility.place || visiblePlace(db, visibility.place, live))
  );
}

function visibilityRefs(visibility: Fact['visibility'] | null) {
  return visibility?.place ? [placeMaterial(visibility.place)] : [];
}

const refOf = (f: Fact): RecordIdentity => ({
  sourceId: f.subjectSourceId,
  identifier: f.subjectIdentifier,
});
function allowedFact(db: ReadDatabase, f: Fact, live: SourceBinding) {
  return (
    f.current &&
    f.assertion.state === 'asserted' &&
    sourceReadable(db, f.sourceId, live) &&
    sourceReadable(db, f.subjectSourceId, live) &&
    visibleScope(db, f.visibility, live)
  );
}
const factRefs = (f: Fact) => [
  evidenceMaterial(f.id),
  ...visibilityRefs(f.visibility),
];

function itemByNative(
  db: ReadDatabase,
  live: SourceBinding,
  native: RecordIdentity,
) {
  const item = db
    .select()
    .from(sourceWorkItems)
    .where(
      and(
        eq(sourceWorkItems.sourceId, native.sourceId),
        eq(sourceWorkItems.identifier, native.identifier),
      ),
    )
    .get();
  return item &&
    sourceReadable(db, item.sourceId, live) &&
    visibleScope(db, item.visibility, live)
    ? item
    : undefined;
}

export function readTarget(
  db: ReadDatabase,
  target: TopicTarget,
  live = binding(db),
): VisibleTarget | undefined {
  if (!live || !sourceReadable(db, target.sourceId, live)) return;
  if (target.kind === 'place') {
    const row = db
      .select()
      .from(sourcePlaces)
      .where(
        and(
          eq(sourcePlaces.id, target.id),
          eq(sourcePlaces.sourceId, target.sourceId),
          eq(sourcePlaces.removed, false),
          knownPlaceTypeWhere(),
        ),
      )
      .get();
    if (!row || !visiblePlace(db, row, live)) return;
    return {
      label: row.name ?? 'Conversation place',
      native: row,
      refs: [placeMaterial(row)],
    };
  }
  if (target.kind === 'work_item') {
    const item = db
      .select()
      .from(sourceWorkItems)
      .where(
        and(
          eq(sourceWorkItems.id, target.id),
          eq(sourceWorkItems.sourceId, target.sourceId),
        ),
      )
      .get();
    if (!item || !visibleScope(db, item.visibility, live)) return;
    return {
      label: item.title,
      native: item,
      refs: ['source-work-item:' + item.id, ...visibilityRefs(item.visibility)],
    };
  }
  // The first observation supplies an opaque stable selector; use the current
  // fact with the same source/subject/key rather than caching its old label.
  const seed = db
    .select()
    .from(sourceEvidence)
    .where(
      and(
        eq(sourceEvidence.id, target.id),
        eq(sourceEvidence.subjectSourceId, target.sourceId),
        eq(sourceEvidence.subjectKind, 'grouping'),
      ),
    )
    .get();
  if (!seed) return;
  const f = db
    .select()
    .from(sourceEvidence)
    .where(
      and(
        eq(sourceEvidence.sourceId, seed.sourceId),
        eq(sourceEvidence.subjectSourceId, seed.subjectSourceId),
        eq(sourceEvidence.subjectIdentifier, seed.subjectIdentifier),
        eq(sourceEvidence.subjectKind, 'grouping'),
        eq(sourceEvidence.factKey, seed.factKey),
        eq(sourceEvidence.current, true),
      ),
    )
    .get();
  if (
    !f ||
    !allowedFact(db, f, live) ||
    f.assertion.state !== 'asserted' ||
    f.assertion.value.kind !== 'topic-grouping'
  )
    return;
  return { label: f.assertion.value.name, native: refOf(f), refs: factRefs(f) };
}

export function picker(
  db: ReadDatabase,
  after: string,
  limit: number,
  search?: string,
) {
  const live = binding(db);
  if (!live) return [];
  return db
    .select({ id: sourcePlaces.id, name: sourcePlaces.name })
    .from(sourcePlaces)
    .where(
      and(
        eq(sourcePlaces.sourceId, live.sourceId),
        eq(sourcePlaces.removed, false),
        knownPlaceTypeWhere(),
        inArray(sourcePlaces.type, ['channel', 'private-channel']),
        gt(sourcePlaces.id, after),
        search
          ? sql`instr(lower(coalesce(${sourcePlaces.name}, '')), lower(${search.replace(/^#/, '')})) > 0`
          : undefined,
        sql`EXISTS (SELECT 1 FROM source_place_access a WHERE a.source_id = ${sourcePlaces.sourceId}
        AND a.place = ${sourcePlaces.identifier} AND a.viewer = ${live.viewer} AND a.visible = 1)`,
      ),
    )
    .orderBy(sourcePlaces.id)
    .limit(limit)
    .all()
    .map(({ id, name }) => ({
      target: { kind: 'place' as const, id, sourceId: live.sourceId },
      label: name ?? 'Slack channel',
    }));
}

export function mappingView(db: ReadDatabase, m: Mapping) {
  const target = targetOf(m);
  const visible = readTarget(db, target);
  return visible
    ? { id: m.id, available: true as const, target, label: visible.label }
    : { id: m.id, available: false as const };
}

export function mappingRows(db: ReadDatabase, topic: Topic) {
  return db
    .select()
    .from(mappings)
    .where(owned(topic))
    .orderBy(mappings.id)
    .all();
}

export function mappingById(db: ReadDatabase, topic: Topic, id: string) {
  const row = db
    .select()
    .from(mappings)
    .where(and(owned(topic), eq(mappings.id, id)))
    .get();
  return row && mappingView(db, row);
}

export function mappingList(db: ReadDatabase, topic: Topic) {
  const seen = new Set<string>();
  return mappingRows(db, topic)
    .filter((entry) => {
      const k = targetKey(targetOf(entry));
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .map((m) => mappingView(db, m));
}

export function putMapping(
  tx: DatabaseTransaction,
  topic: Topic,
  target: TopicTarget,
  id?: string,
) {
  if (!readTarget(tx.db, target)) throw new TopicError('not_found');
  const all = mappingRows(tx.db, topic);
  const row = id === undefined ? undefined : all.find((m) => m.id === id);
  if (id && !row) throw new TopicError('not_found');
  const duplicate = all.find((m) => sameTarget(targetOf(m), target));
  if (row && sameTarget(targetOf(row), target)) return { row, changed: false };
  if (duplicate) {
    if (id) throw new TopicError('topic_conflict');
    return { row: duplicate, changed: false };
  }
  const fields = {
    kind: target.kind,
    sourceId: target.sourceId,
    targetId: target.id,
  };
  if (row) {
    // The collapsed UI entry represents the typed target, so editing it
    // replaces all carried copies but keeps their individual lineage.
    for (const old of all.filter((m) => sameTarget(targetOf(m), targetOf(row))))
      tx.db
        .update(mappings)
        .set({ ...fields, revision: old.revision + 1 })
        .where(and(owned(topic), eq(mappings.id, old.id)))
        .run();
    return {
      row: { ...row, ...fields, revision: row.revision + 1 },
      changed: true,
    };
  }
  return {
    row: tx.db
      .insert(mappings)
      .values({
        viewer: topic.viewer,
        topicId: topic.topicId,
        id: randomUUID(),
        originalTopicId: topic.topicId,
        ...fields,
      })
      .returning()
      .get(),
    changed: true,
  };
}

export function dropMapping(tx: DatabaseTransaction, topic: Topic, id: string) {
  const all = mappingRows(tx.db, topic);
  const row = all.find((m) => m.id === id);
  if (!row) throw new TopicError('not_found');
  tx.db
    .delete(mappings)
    .where(
      and(
        owned(topic),
        eq(mappings.sourceId, row.sourceId),
        eq(mappings.targetId, row.targetId),
        eq(mappings.kind, row.kind),
      ),
    )
    .run();
}

type MappingInput = {
  key: string;
  basis: TopicBasis;
  refs: string[];
};

type MappingProof = {
  key: string;
  basis: TopicBasis;
  support: MaterialEvidence[];
};
export function mappingProofs(
  db: ReadDatabase,
  properties: Properties,
  mappings: readonly Mapping[],
  messages: readonly Message[],
  live: SourceBinding,
) {
  const eligible = messages.filter((m) => !m.deleted && !m.originalMissing);
  if (!eligible.length) return [];
  const workMappings = mappings.some((m) => m.kind !== 'place');
  const paths = workMappings ? workItemPaths(db, eligible, live) : [];
  return mappings.flatMap((m) => {
    const target = readTarget(db, targetOf(m), live);
    if (!target) return [];
    return mappingInputs(
      m,
      target,
      eligible,
      paths,
      (native) => itemFacts(db, native, live),
      (native) => itemByNative(db, live, native),
    ).flatMap(({ refs, ...input }): MappingProof[] => {
      const support = permit(db, properties, refs);
      return support ? [{ ...input, support }] : [];
    });
  });
}

function mappingInputs(
  m: Mapping,
  target: VisibleTarget,
  eligible: readonly MappingMessage[],
  paths: ReturnType<typeof workItemPaths>,
  facts: (
    native: RecordIdentity,
    kind: TopicTarget['kind'],
    target: RecordIdentity,
  ) => readonly Fact[],
  item: (native: RecordIdentity) => ReturnType<typeof itemByNative>,
) {
  const result: MappingInput[] = [];
  const add = (
    path: string,
    message: MappingMessage,
    refs: string[],
    reason: string,
  ) => {
    result.push({
      key: m.id + ':' + path + ':' + message.id,
      refs: [
        'source-message:' + message.id,
        placeMaterial(placeOf(message)),
        ...target.refs,
        ...refs,
      ],
      basis: {
        kind: 'mapping',
        positive: true,
        stale: false,
        reason,
        originalTopicId: m.originalTopicId,
        coveredMessageIds: [message.id],
        citedMessageIds: [message.id],
        provenance: { origin: 'rule', version: 1 },
      },
    });
  };
  if (m.kind === 'place') {
    for (const message of eligible)
      if (same(placeOf(message), target.native))
        add('place', message, [], 'Mapped Slack channel');
    return result;
  }
  for (const path of paths) {
    if (m.kind === 'work_item' && same(path.native, target.native))
      add(path.fact.id, path.message, path.refs, 'Mapped work item');
    const links: readonly Fact[] = facts(path.native, m.kind, target.native);
    for (const link of links) {
      if (
        link.assertion.state !== 'asserted' ||
        link.assertion.value.kind !== 'work-item-topic-link'
      )
        continue;
      const rule = link.assertion.value;
      if (rule.targetKind !== m.kind || !same(rule.target, target.native))
        continue;
      const ticket = rule.throughTicket && item(rule.throughTicket);
      if (rule.throughTicket) {
        if (m.kind !== 'grouping' || !ticket) continue;
        // Follow exactly the ticket/account proof asserted by the source;
        // neither a generic reference nor a chain of unrelated facts qualifies.
        for (const ticketLink of facts(ticket, m.kind, target.native)) {
          if (ticketLink.assertion.state !== 'asserted') continue;
          const t = ticketLink.assertion.value;
          if (
            t.kind !== 'work-item-topic-link' ||
            t.targetKind !== 'grouping' ||
            t.throughTicket ||
            !same(t.target, target.native)
          )
            continue;
          add(
            path.fact.id + ':' + link.id + ':' + ticketLink.id,
            path.message,
            [
              ...path.refs,
              ...factRefs(link),
              ...factRefs(ticketLink),
              'source-work-item:' + ticket.id,
              ...visibilityRefs(ticket.visibility),
            ],
            'Confirmed ticket and account relationship',
          );
        }
      } else
        add(
          path.fact.id + ':' + link.id,
          path.message,
          [...path.refs, ...factRefs(link)],
          'Confirmed source relationship',
        );
    }
  }
  return result;
}

function itemFacts(
  db: ReadDatabase,
  native: RecordIdentity,
  live: SourceBinding,
) {
  return db
    .select()
    .from(sourceEvidence)
    .where(
      and(
        eq(sourceEvidence.subjectKind, 'work-item'),
        eq(sourceEvidence.subjectSourceId, native.sourceId),
        eq(sourceEvidence.subjectIdentifier, native.identifier),
        eq(sourceEvidence.current, true),
      ),
    )
    .orderBy(sourceEvidence.id)
    .all()
    .filter((f) => allowedFact(db, f, live));
}

function workItemPaths(
  db: ReadDatabase,
  messages: readonly Message[],
  live: SourceBinding,
) {
  return pathsFromInputs(
    messages,
    (message) => {
      return db
        .select()
        .from(sourceEvidence)
        .where(
          and(
            eq(sourceEvidence.subjectKind, 'work-item'),
            eq(sourceEvidence.current, true),
            sql`(
        (json_extract(${sourceEvidence.assertion}, '$.value.message.sourceId') = ${message.sourceId}
          AND json_extract(${sourceEvidence.assertion}, '$.value.message.identifier') = ${message.identifier})
        OR (json_extract(${sourceEvidence.assertion}, '$.value.place.sourceId') = ${message.sourceId}
          AND json_extract(${sourceEvidence.assertion}, '$.value.place.identifier') = ${message.placeId})
      )`,
          ),
        )
        .orderBy(sourceEvidence.id)
        .all();
    },
    (fact) => allowedFact(db, fact, live),
    (native) => itemByNative(db, live, native),
    (message, position) =>
      db
        .select()
        .from(sourceReferences)
        .where(
          and(
            eq(sourceReferences.messageId, message.id),
            eq(sourceReferences.position, position),
          ),
        )
        .get(),
  );
}

function pathsFromInputs(
  messages: readonly MappingMessage[],
  lookup: (message: MappingMessage) => readonly Fact[],
  allowed: (fact: Fact) => boolean,
  workItem: (native: RecordIdentity) => ReturnType<typeof itemByNative>,
  referenceAt: (
    message: MappingMessage,
    position: number,
  ) => typeof sourceReferences.$inferSelect | undefined,
) {
  const paths: {
    native: RecordIdentity;
    message: MappingMessage;
    fact: Fact;
    refs: string[];
  }[] = [];
  for (const message of messages) {
    for (const fact of lookup(message)) {
      if (!allowed(fact) || fact.assertion.state !== 'asserted') continue;
      const value = fact.assertion.value;
      if (value.kind === 'resolved-work-item-reference') {
        if (!same(value.message, message)) continue;
        const reference = referenceAt(message, value.position);
        if (
          !reference ||
          reference.identifier !== value.reference.identifier ||
          reference.namespace !== value.reference.namespace
        )
          continue;
      } else if (value.kind === 'work-item-discussion') {
        if (!same(value.place, placeOf(message))) continue;
      } else continue;
      const native = refOf(fact);
      const item = workItem(native);
      if (!item) continue;
      paths.push({
        native,
        message,
        fact,
        refs: [
          ...factRefs(fact),
          'source-work-item:' + item.id,
          ...visibilityRefs(item.visibility),
        ],
      });
    }
  }
  return paths;
}

const nativeKey = ({ sourceId, identifier }: RecordIdentity) =>
  JSON.stringify([sourceId, identifier]);
const typedKey = (kind: TopicTarget['kind'], native: RecordIdentity) =>
  JSON.stringify([kind, native.sourceId, native.identifier]);

function append<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const group = map.get(key) ?? [];
  group.push(value);
  map.set(key, group);
}

/** Build the target and typed-proof indexes once for the selected topic. */
export function mappingReader(
  db: ReadDatabase,
  topic: Topic,
  live: SourceBinding,
) {
  const mapped = mappingRows(db, topic);
  const targets = new Map<
    string,
    { mapping: Mapping; target: VisibleTarget }[]
  >();
  const ids = (kind: Mapping['kind']) =>
    mapped.filter((m) => m.kind === kind).map((m) => m.targetId);
  const chunks = <T>(keys: string[], load: (part: string[]) => T[]): T[] => {
    const result: T[] = [];
    for (let i = 0; i < keys.length; i += 512)
      result.push(...load(keys.slice(i, i + 512)));
    return result;
  };
  const places = new Map(
    chunks(ids('place'), (keys) =>
      db
        .select()
        .from(sourcePlaces)
        .where(
          and(
            inArray(sourcePlaces.id, keys),
            eq(sourcePlaces.removed, false),
            knownPlaceTypeWhere(),
          ),
        )
        .all(),
    ).map((row) => [row.id, row]),
  );
  const hasWork = mapped.some((m) => m.kind !== 'place');
  const work = hasWork ? db.select().from(sourceWorkItems).all() : [];
  const workById = new Map(work.map((row) => [row.id, row]));
  const workByNative = new Map(work.map((row) => [nativeKey(row), row]));
  const groupingSeeds = new Map(
    chunks(ids('grouping'), (keys) =>
      db
        .select()
        .from(sourceEvidence)
        .where(
          and(
            eq(sourceEvidence.subjectKind, 'grouping'),
            inArray(sourceEvidence.id, keys),
          ),
        )
        .all(),
    ).map((row) => [row.id, row]),
  );
  const facts = hasWork
    ? db
        .select()
        .from(sourceEvidence)
        .where(
          and(
            eq(sourceEvidence.current, true),
            inArray(
              sourceEvidence.subjectKind,
              groupingSeeds.size ? ['work-item', 'grouping'] : ['work-item'],
            ),
          ),
        )
        .orderBy(sourceEvidence.id)
        .all()
    : [];
  const factKey = (row: Fact) =>
    JSON.stringify([
      row.sourceId,
      row.subjectSourceId,
      row.subjectIdentifier,
      row.factKey,
    ]);
  const factByKey = new Map(
    facts
      .filter((row) => row.subjectKind === 'grouping')
      .map((row) => [factKey(row), row]),
  );
  const sourcesRead = new Set([live.sourceId]);
  const sourcesNeeded = new Set(
    [
      ...mapped.map((row) => row.sourceId),
      ...work.flatMap((row) => [row.sourceId, row.visibility?.place?.sourceId]),
      ...facts.flatMap((row) => [
        row.sourceId,
        row.subjectSourceId,
        row.visibility.place?.sourceId,
      ]),
    ].filter((id): id is string => id !== undefined && id !== live.sourceId),
  );
  for (const { id } of chunks([...sourcesNeeded], (keys) =>
    db
      .select({ id: sources.id })
      .from(sources)
      .where(and(inArray(sources.id, keys), eq(sources.status, 'connected')))
      .all(),
  ))
    sourcesRead.add(id);
  const visiblePlace = lastKnownPlaceAccess(db, [
    ...[...places.values()].map((place) => ({ place, viewer: live.viewer })),
    ...[...work, ...facts].flatMap(({ visibility }) =>
      visibility?.viewer === live.viewer && visibility.place
        ? [{ place: visibility.place, viewer: live.viewer }]
        : [],
    ),
  ]);
  const visible = (scope: Fact['visibility'] | null) =>
    scope?.viewer === live.viewer &&
    (!scope.place ||
      (sourcesRead.has(scope.place.sourceId) &&
        visiblePlace(scope.place, live.viewer)));
  const readable = (f: Fact) =>
    f.current &&
    f.assertion.state === 'asserted' &&
    sourcesRead.has(f.sourceId) &&
    sourcesRead.has(f.subjectSourceId) &&
    visible(f.visibility);
  const item = (native: RecordIdentity) => {
    const row = workByNative.get(nativeKey(native));
    return row && sourcesRead.has(row.sourceId) && visible(row.visibility)
      ? row
      : undefined;
  };
  for (const m of mapped) {
    if (!sourcesRead.has(m.sourceId)) continue;
    let target: VisibleTarget | undefined;
    if (m.kind === 'place') {
      const row = places.get(m.targetId);
      if (
        row?.sourceId === m.sourceId &&
        knownPlaceType(row) &&
        visiblePlace(row, live.viewer)
      )
        target = {
          native: row,
          label: row.name ?? 'Conversation place',
          refs: [placeMaterial(row)],
        };
    } else if (m.kind === 'work_item') {
      const row = workById.get(m.targetId);
      if (row?.sourceId === m.sourceId && visible(row.visibility))
        target = {
          native: row,
          label: row.title,
          refs: [
            'source-work-item:' + row.id,
            ...visibilityRefs(row.visibility),
          ],
        };
    } else {
      const seed = groupingSeeds.get(m.targetId);
      const row =
        seed?.subjectSourceId === m.sourceId && factByKey.get(factKey(seed));
      if (
        row &&
        readable(row) &&
        row.assertion.state === 'asserted' &&
        row.assertion.value.kind === 'topic-grouping'
      )
        target = {
          native: refOf(row),
          label: row.assertion.value.name,
          refs: factRefs(row),
        };
    }
    if (target)
      append(targets, typedKey(m.kind, target.native), { mapping: m, target });
  }
  const links = new Map<string, Map<string, Fact[]>>();
  const messageFacts = new Map<string, Fact[]>();
  const placeFacts = new Map<string, Fact[]>();
  for (const f of facts) {
    if (
      f.subjectKind !== 'work-item' ||
      !readable(f) ||
      f.assertion.state !== 'asserted'
    )
      continue;
    const value = f.assertion.value;
    if (value.kind === 'resolved-work-item-reference')
      append(messageFacts, nativeKey(value.message), f);
    if (value.kind === 'work-item-discussion')
      append(placeFacts, nativeKey(value.place), f);
    if (value.kind === 'work-item-topic-link') {
      const key = nativeKey(refOf(f));
      const typed = links.get(key) ?? new Map<string, Fact[]>();
      append(typed, typedKey(value.targetKind, value.target), f);
      links.set(key, typed);
    }
  }
  const lookup = (
    native: RecordIdentity,
    kind: TopicTarget['kind'],
    target: RecordIdentity,
  ) => links.get(nativeKey(native))?.get(typedKey(kind, target)) ?? [];
  return (byAddress: ReadonlyMap<string, MappingMessage[]>) => {
    const references = new Map<string, typeof sourceReferences.$inferSelect>();
    const keys = [
      ...new Set(
        [...byAddress.values()].flatMap((messages) =>
          messages
            .filter((m) => messageFacts.has(nativeKey(m)))
            .map(({ id }) => id),
        ),
      ),
    ];
    for (const row of chunks(keys, (ids) =>
      db
        .select()
        .from(sourceReferences)
        .where(inArray(sourceReferences.messageId, ids))
        .all(),
    ))
      references.set(row.messageId + ':' + row.position, row);
    const result = new Map<string, MappingInput[]>();
    for (const [address, messages] of byAddress) {
      const eligible = messages.filter((m) => !m.deleted && !m.originalMissing);
      const byPlace = new Map<string, MappingMessage[]>();
      for (const message of eligible) {
        const key = typedKey('place', placeOf(message));
        if (targets.has(key)) append(byPlace, key, message);
      }
      const paths = pathsFromInputs(
        eligible,
        (message) =>
          [
            ...(messageFacts.get(nativeKey(message)) ?? []),
            ...(placeFacts.get(nativeKey(placeOf(message))) ?? []),
          ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
        () => true,
        item,
        (message, position) => references.get(message.id + ':' + position),
      );
      const byTarget = new Map<string, typeof paths>();
      for (const path of paths) {
        const keys = new Set([typedKey('work_item', path.native)]);
        for (const key of links.get(nativeKey(path.native))?.keys() ?? [])
          keys.add(key);
        for (const key of keys)
          if (targets.has(key)) append(byTarget, key, path);
      }
      const inputs: { id: string; proofs: MappingInput[] }[] = [];
      for (const key of [...byPlace.keys(), ...byTarget.keys()])
        for (const { mapping, target } of targets.get(key) ?? [])
          inputs.push({
            id: mapping.id,
            proofs: mappingInputs(
              mapping,
              target,
              byPlace.get(key) ?? [],
              byTarget.get(key) ?? [],
              lookup,
              item,
            ),
          });
      result.set(
        address,
        inputs
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .flatMap(({ proofs }) => proofs),
      );
    }
    return result;
  };
}
