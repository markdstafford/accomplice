import { modelExcerpt, projectModelBody } from '@accomplice/markdown';
import { and, eq, sql } from 'drizzle-orm';
import {
  conversationProjectedMembers as members,
  type AuthorLookup,
} from '@accomplice/conversations';
import {
  PropertyAccessError,
  readMaterialEvidence,
  type MaterialEvidence,
  type Properties,
} from '@accomplice/properties';
import {
  evidenceMaterial,
  placeAccessEvidence,
  placeMaterial,
  readModelBodies,
  sourceActivities,
  sourceEvidence,
  sourceMessages,
  sourcePlaces,
  knownPlaceTypeWhere,
  sourceReactionOrder,
  sourceWorkItems,
  type RecordIdentity,
  type recordVisibility,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { z } from 'zod';
import { lifecycleDefaults } from './tuning.js';
import type { Entry } from './recipe.js';

export type Binding = { sourceId: string; viewer: string };
export const timestampMs = (value: string) => {
  const [seconds, micros = ''] = value.split('.');
  return Number(seconds) * 1000 + Number(micros.padEnd(3, '0').slice(0, 3));
};
export function visibleMessages(
  db: ReadDatabase,
  binding: Binding,
  address: string,
) {
  return db
    .select({ message: sourceMessages })
    .from(members)
    .innerJoin(sourceMessages, eq(members.messageId, sourceMessages.id))
    .where(
      and(
        eq(members.viewer, binding.viewer),
        eq(members.address, address),
        eq(sourceMessages.sourceId, binding.sourceId),
      ),
    )
    .orderBy(members.ordinal)
    .all()
    .map(({ message }) => message)
    .filter(
      ({ sourceId, placeId }) =>
        placeAccessEvidence(
          db,
          { sourceId, identifier: placeId },
          binding.viewer,
        )?.visible,
    );
}

export function permitted(
  scope: DatabaseTransaction | ReadDatabase,
  properties: Properties,
  ...refs: string[]
): MaterialEvidence[] | undefined {
  const db = 'db' in scope ? scope.db : scope;
  try {
    return refs.map((ref) => properties.captureLastKnownEvidence(db, ref));
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
  }
}

export function placeSupport(
  scope: DatabaseTransaction | ReadDatabase,
  properties: Properties,
  place: RecordIdentity,
) {
  const db = 'db' in scope ? scope.db : scope;
  const row = db
    .select({ id: sourcePlaces.id })
    .from(sourcePlaces)
    .where(
      and(
        eq(sourcePlaces.sourceId, place.sourceId),
        eq(sourcePlaces.identifier, place.identifier),
        knownPlaceTypeWhere(),
      ),
    )
    .get();
  return row ? permitted(db, properties, placeMaterial(place)) : undefined;
}

export function recordSupport(
  scope: DatabaseTransaction | ReadDatabase,
  properties: Properties,
  binding: Binding,
  ref: string,
  visibility: z.infer<typeof recordVisibility> | null,
) {
  if (visibility?.viewer !== binding.viewer) return;
  const db = 'db' in scope ? scope.db : scope;
  const place = visibility.place;
  if (place && !placeAccessEvidence(db, place, binding.viewer)?.visible) return;
  return permitted(
    db,
    properties,
    ref,
    ...(place ? [placeMaterial(place)] : []),
  );
}

export function associations(
  db: ReadDatabase,
  binding: Binding,
  message?: RecordIdentity,
  item?: RecordIdentity,
) {
  return db
    .select()
    .from(sourceEvidence)
    .where(
      and(
        eq(sourceEvidence.current, true),
        eq(sourceEvidence.subjectKind, 'work-item'),
        sql`json_extract(${sourceEvidence.assertion}, '$.value.kind') = 'conversation-about-work-item'`,
        sql`json_extract(${sourceEvidence.visibility}, '$.viewer') = ${binding.viewer}`,
        message && messageFilter(message),
        item && eq(sourceEvidence.subjectSourceId, item.sourceId),
        item && eq(sourceEvidence.subjectIdentifier, item.identifier),
      ),
    )
    .all();
}

const messageFilter = (message: RecordIdentity) =>
  sql`json_extract(${sourceEvidence.assertion}, '$.value.message.sourceId') = ${message.sourceId} AND json_extract(${sourceEvidence.assertion}, '$.value.message.identifier') = ${message.identifier}`;

export function expectedRelations(
  db: ReadDatabase,
  viewer: string,
  anchor?: RecordIdentity,
  target?: { sourceId: string; nativeId: string },
) {
  return db
    .select()
    .from(sourceEvidence)
    .where(
      and(
        eq(sourceEvidence.current, true),
        eq(sourceEvidence.subjectKind, 'message'),
        sql`json_extract(${sourceEvidence.assertion}, '$.value.kind') = 'expected-original'`,
        sql`json_extract(${sourceEvidence.visibility}, '$.viewer') = ${viewer}`,
        anchor && messageFilter(anchor),
        target &&
          sql`json_extract(${sourceEvidence.assertion}, '$.value.place.sourceId') = ${target.sourceId} AND json_extract(${sourceEvidence.assertion}, '$.value.nativeId') = ${target.nativeId}`,
      ),
    )
    .all();
}

export function anchorRows(
  db: ReadDatabase,
  viewer: string,
  anchors: readonly RecordIdentity[],
) {
  const result = new Set<string>();
  for (const ref of anchors)
    for (const { address } of db
      .select({ address: members.address })
      .from(sourceMessages)
      .innerJoin(members, eq(members.messageId, sourceMessages.id))
      .where(
        and(
          eq(members.viewer, viewer),
          eq(sourceMessages.sourceId, ref.sourceId),
          eq(sourceMessages.identifier, ref.identifier),
          eq(sourceMessages.deleted, false),
        ),
      )
      .all())
      result.add(address);
  return [...result];
}

function activityFact(
  result: (typeof sourceActivities.$inferSelect)['result'],
) {
  if (result.kind === 'membership')
    return { kind: result.kind, joined: result.joined };
  if (result.kind === 'rename') return { kind: result.kind };
  if (result.kind === 'notice')
    return {
      kind: result.kind,
      text: modelExcerpt(result.text, lifecycleDefaults.maxExcerpt),
    };
  return result;
}

export function captureInputs(
  scope: DatabaseTransaction | ReadDatabase,
  properties: Properties,
  binding: Binding,
  address: string,
  author?: AuthorLookup,
) {
  const db = 'db' in scope ? scope.db : scope;
  const entries: Entry[] = [];
  const activitySupport: MaterialEvidence[] = [];
  let activity: number | null = null;
  const activityEntries = new Map<string, Entry>();
  const actors = new Map<
    string,
    {
      actor: RecordIdentity | null;
      addedViewer: boolean;
      support: MaterialEvidence[];
    }
  >();
  const actor = (identity: RecordIdentity | null) => {
    const found = identity && author?.(db, identity, binding.viewer);
    if (!found) return;
    const support = permitted(db, properties, ...found.material);
    if (support) return { name: found.id, kind: found.kind, support };
  };
  const messages = visibleMessages(db, binding, address);
  const admitted = messages.flatMap((message) => {
    if (message.deleted) return [];
    const support = permitted(
      db,
      properties,
      'source-message:' + message.id,
      placeMaterial({
        sourceId: message.sourceId,
        identifier: message.placeId,
      }),
    );
    return support ? [{ message, support }] : [];
  });
  const bodies = author
    ? readModelBodies(
        db,
        admitted.flatMap(({ message }) =>
          message.originalMissing ? [] : [message.id],
        ),
      )
    : new Map<string, string>();
  for (const { message, support } of admitted) {
    const who = actor(message.author);
    const reactions = db
      .select({ revision: sourceReactionOrder.revision })
      .from(sourceReactionOrder)
      .where(
        and(
          eq(sourceReactionOrder.sourceId, message.sourceId),
          eq(sourceReactionOrder.identifier, message.identifier),
        ),
      )
      .all();
    const changedAt = reactions.reduce<number | null>(
      (latest, { revision }) => Math.max(latest ?? 0, timestampMs(revision)),
      message.qualifyingEdit
        ? Math.max(
            message.qualifyingPost ? message.sourceTime : 0,
            timestampMs(message.qualifyingEdit),
          )
        : message.qualifyingPost
          ? message.sourceTime
          : null,
    );
    if (changedAt !== null) activity = Math.max(activity ?? 0, changedAt);
    const body = bodies.get(message.id);
    if (
      author &&
      ((body !== undefined && projectModelBody(body).meaningful) ||
        message.reactions.length)
    )
      entries.push({
        kind: 'message',
        id: message.id,
        at: message.sourceTime,
        changedAt: changedAt ?? message.sourceTime,
        text:
          body === undefined
            ? ''
            : modelExcerpt(body, lifecycleDefaults.maxExcerpt),
        edited: message.edited ?? undefined,
        reactions: message.reactions,
        actor: who?.name,
        actorKind: who?.kind,
        support: [...support, ...(who?.support ?? [])],
      });
    activitySupport.push(...support);
    for (const relation of associations(db, binding, message)) {
      const item = db
        .select()
        .from(sourceWorkItems)
        .where(
          and(
            eq(sourceWorkItems.sourceId, relation.subjectSourceId),
            eq(sourceWorkItems.identifier, relation.subjectIdentifier),
          ),
        )
        .get();
      if (!item) continue;
      const about = recordSupport(
        db,
        properties,
        binding,
        evidenceMaterial(relation.id),
        relation.visibility,
      );
      const subject = recordSupport(
        db,
        properties,
        binding,
        'source-work-item:' + item.id,
        item.visibility,
      );
      if (!about || !subject) continue;
      for (const event of db
        .select()
        .from(sourceActivities)
        .where(
          and(
            eq(sourceActivities.affectedKind, 'work-item'),
            eq(sourceActivities.affectedSourceId, item.sourceId),
            eq(sourceActivities.affectedIdentifier, item.identifier),
          ),
        )
        .all()) {
        const fact = recordSupport(
          db,
          properties,
          binding,
          'source-activity:' + event.id,
          event.visibility,
        );
        if (!fact) continue;
        const who = actor(event.actor);
        const basis = [...fact, ...about, ...subject, ...support];
        if (!activityEntries.has(event.id)) {
          activityEntries.set(event.id, {
            kind: 'activity',
            id: event.id,
            at: event.sourceTime,
            changedAt: event.sourceTime,
            text: JSON.stringify(activityFact(event.result)),
            actor: who?.name,
            actorKind: who?.kind,
            support: [...basis, ...(who?.support ?? [])],
          });
          activitySupport.push(...basis);
          actors.set(event.id, {
            actor: event.actor,
            addedViewer:
              event.result.kind === 'membership' &&
              event.result.joined &&
              event.result.member?.identifier === binding.viewer &&
              event.result.member.sourceId === binding.sourceId,
            support: [...basis, ...(who?.support ?? [])],
          });
        }
      }
    }
  }
  for (const message of messages) {
    if (message.deleted) continue;
    for (const event of db
      .select()
      .from(sourceActivities)
      .where(
        and(
          eq(sourceActivities.affectedKind, 'message'),
          eq(sourceActivities.affectedSourceId, message.sourceId),
          eq(sourceActivities.affectedIdentifier, message.identifier),
        ),
      )
      .all()) {
      const support = recordSupport(
        db,
        properties,
        binding,
        'source-activity:' + event.id,
        event.visibility,
      );
      if (support)
        actors.set(event.id, {
          actor: event.actor,
          addedViewer:
            event.result.kind === 'membership' &&
            event.result.joined &&
            event.result.member?.identifier === binding.viewer &&
            event.result.member.sourceId === binding.sourceId,
          support,
        });
    }
  }
  entries.push(...activityEntries.values());
  for (const entry of activityEntries.values())
    activity = Math.max(activity ?? 0, entry.changedAt);
  return {
    messages,
    entries,
    activity,
    activitySupport,
    actors,
    missing: messages
      .filter((m) => !m.deleted && !bodies.has(m.id))
      .map(({ id }) => id),
  };
}

/** Qualifying post/edit/reaction time with the same source basis as captureInputs.
 * Linked work-item activity needs a separate supported projection; until it
 * can be determined for the exact replacement, this slot remains pending. */
export function* browseMemberActivity(
  db: () => ReadDatabase,
  binding: Binding,
  message: {
    at: number;
    identifier: string;
    id: string;
    qualifyingEdit: string | null;
    qualifyingPost: number;
  },
): Generator<void, number | null | undefined> {
  try {
    readMaterialEvidence(db(), 'source-message:' + message.id, false, true);
  } catch (error) {
    if (!(error instanceof PropertyAccessError)) throw error;
    return;
  }
  yield;
  const anchor = { sourceId: binding.sourceId, identifier: message.identifier };
  if (
    db()
      .select({ id: sourceEvidence.id })
      .from(sourceEvidence)
      .where(
        and(
          eq(sourceEvidence.current, true),
          eq(sourceEvidence.subjectKind, 'work-item'),
          sql`json_extract(${sourceEvidence.assertion}, '$.value.kind') = 'conversation-about-work-item'`,
          sql`json_extract(${sourceEvidence.visibility}, '$.viewer') = ${binding.viewer}`,
          messageFilter(anchor),
        ),
      )
      .limit(1)
      .get()
  )
    return;
  yield;
  let latest = message.qualifyingPost ? message.at : null;
  if (message.qualifyingEdit)
    latest = Math.max(latest ?? 0, timestampMs(message.qualifyingEdit));
  let cursor: { reaction: string; user: string } | undefined;
  for (;;) {
    const page: { reaction: string; user: string; revision: string }[] = db()
      .all(sql`
      SELECT reaction, user, revision FROM source_reaction_order
      WHERE source_id = ${binding.sourceId} AND identifier = ${message.identifier}
        ${cursor ? sql`AND (reaction, user) > (${cursor.reaction}, ${cursor.user})` : sql``}
      ORDER BY reaction, user LIMIT 32
    `);
    yield;
    for (const reaction of page) {
      cursor = reaction;
      latest = Math.max(latest ?? 0, timestampMs(reaction.revision));
    }
    if (page.length < 32) return latest;
  }
}
