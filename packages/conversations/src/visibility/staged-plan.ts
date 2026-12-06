import type { ReadDatabase } from '@accomplice/store';
import { sourceMessages } from '@accomplice/sources';
import { eq } from 'drizzle-orm';
import { packReplayState, readReplayState } from './replay-state.js';
import { viewerHead, type ReplayRecord } from './replay-store.js';
import type { PlannedReplay } from './replay.js';

/**
 * Translate a reducer result outside the publication permit. The storage
 * turns apply individual rows/members, not a serialized plan or whole basis.
 * Keep this adapter separate from replay order/identity decisions.
 */
export function* stageReplayRecords(
  db: ReadDatabase,
  plan: PlannedReplay,
): Generator<ReplayRecord> {
  const { viewer, projection, checkpoint } = plan;
  if (checkpoint?.basis) {
    const base = viewerHead(db, viewer);
    const known = new Map(
      base?.serving
        ? Array.from(
            readReplayState(db, viewer, base.serving, base.origin),
            (row) => [JSON.stringify([row.kind, row.key]), row] as const,
          )
        : [],
    );
    for (const row of packReplayState({
      ...checkpoint,
      basis: checkpoint.basis,
    })) {
      const key = JSON.stringify([row.kind, row.key]);
      const prior = known.get(key);
      known.delete(key);
      if (!prior || JSON.stringify(prior) !== JSON.stringify(row))
        yield { kind: 'fact', row };
    }
    for (const removed of known.values())
      yield { kind: 'fact', row: { ...removed, removed: true } };
  }
  for (const { position, row } of plan.freezes ?? [])
    for (const messageId of row.members)
      yield {
        kind: 'retirement',
        row: { address: row.id, sequence: position, messageId },
      };

  if (!projection) return;
  yield {
    kind: 'fact',
    row: {
      kind: 'checkpoint',
      key: 'permission',
      value: projection.permission,
    },
  };
  const { position, edits } = projection;
  const replacement = new Map(
    edits.changed.flatMap((row) =>
      row.members.map((messageId) => [messageId, row.id] as const),
    ),
  );
  const facts = new Map(
    (checkpoint?.basis?.messages ?? []).map((fact) => [fact.id, fact]),
  );
  for (const { id, born } of edits.retired)
    yield {
      kind: 'row',
      row: { address: id, born, explanations: [], removed: true },
    };
  for (const old of edits.existing.values())
    for (const [ordinal, messageId] of old.members.entries()) {
      if (replacement.has(messageId)) continue;
      const place = facts.get(messageId);
      yield {
        kind: 'member',
        row: {
          messageId,
          address: old.id,
          ordinal,
          mergeOrigin: null,
          removed: true,
          sourceId: place?.sourceId ?? '',
          placeId: place?.placeId ?? '',
        },
      };
    }
  // Origins can change without the row's membership changing.
  const originChanges = new Set(
    edits.origins.map(({ messageId }) => messageId),
  );
  const changed = new Set(edits.changed.map(({ id }) => id));
  for (const row of plan.rows) {
    const replace = changed.has(row.id);
    if (replace)
      yield {
        kind: 'row',
        row: {
          address: row.id,
          born: row.born,
          explanations: row.explanations,
        },
      };
    for (const [ordinal, messageId] of row.members.entries()) {
      if (!replace && !originChanges.has(messageId)) continue;
      const place =
        facts.get(messageId) ??
        db
          .select({
            sourceId: sourceMessages.sourceId,
            placeId: sourceMessages.placeId,
          })
          .from(sourceMessages)
          .where(eq(sourceMessages.id, messageId))
          .get();
      if (!place) throw new Error('Staged member has no checkpoint fact');
      yield {
        kind: 'member',
        row: {
          messageId,
          address: row.id,
          ordinal,
          mergeOrigin: row.mergeOrigins?.[messageId] ?? null,
          sourceId: place.sourceId,
          placeId: place.placeId,
        },
      };
    }
  }
  for (const [kind, rows] of [
    ['placement', edits.changed],
    ['retirement', edits.retired],
  ] as const)
    for (const { id: address } of rows)
      yield {
        kind: 'transition',
        row: {
          consumer: 'structure',
          address,
          kind,
          key: kind,
          sequence: position,
          members: [],
        },
      };
  for (const transfer of edits.transfers)
    yield {
      kind: 'transition',
      row: {
        consumer: 'structure',
        address: transfer.to,
        kind: 'transfer',
        key: 'transfer:' + transfer.messageId,
        sequence: position,
        members: [
          transfer.messageId,
          transfer.from,
          transfer.mergeOrigin ?? '',
          String(!!transfer.fullRetirement),
        ],
      },
    };
  for (const { address, messageId, parents } of edits.growth)
    for (const parent of parents)
      yield {
        kind: 'transition',
        row: {
          consumer: 'structure',
          address,
          kind: 'growth',
          key: JSON.stringify(['growth', messageId, parent]),
          sequence: position,
          members: [messageId, parent],
        },
      };
}
