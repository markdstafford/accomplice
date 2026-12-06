import {
  and,
  asc,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import type { ReadDatabase } from '@accomplice/store';
import type { conversationReplay } from '../schema/conversations.js';
import { conversationVersionedFacts as facts } from '../schema/replay.js';
import { placeKey } from '../units/partition.js';
import type { ModelCut, ReplayBasis } from './facts.js';

type Checkpoint = Pick<
  typeof conversationReplay.$inferSelect,
  'viewer' | 'position' | 'rows'
> & {
  basis: ReplayBasis;
};
type Key = string | number;
type Piece = {
  path: Key[];
  part: { container: 'array' | 'object' } | { value: unknown };
};
type StateRecord = {
  kind: string;
  key: string;
  place: string | null;
  proof: string | null;
  value: Piece;
};
const stateKinds = [
  'messages',
  'proofs',
  'neighborhoods',
  'access',
  'proofRefs',
  'edges',
  'modelCuts',
  'rows',
];

const record = (
  kind: string,
  key: Key[],
  path: Key[],
  part: Piece['part'],
  place: string | null = null,
  proof: string | null = null,
): StateRecord => ({
  kind,
  key: JSON.stringify(key),
  place,
  proof,
  value: { path, part },
});

/** Split the historic checkpoint by natural ID and by part inside large
 * edges/cohorts/rows. Each record is independently versioned and indexed. */
export function* packReplayState(
  checkpoint: Checkpoint,
  unchangedRows?: ReadonlySet<string>,
): Generator<StateRecord> {
  const { basis, rows } = checkpoint;
  const places = new Map(
    basis.messages.map((message) => [message.id, placeKey(message)]),
  );
  for (const [i, message] of basis.messages.entries())
    yield record(
      'messages',
      [message.id],
      [i],
      { value: message },
      placeKey(message),
    );
  for (const [i, fact] of basis.proofs.entries())
    yield record(
      'proofs',
      [fact.ref],
      [i],
      { value: fact },
      fact.placeId === null
        ? null
        : placeKey({ sourceId: fact.sourceId, placeId: fact.placeId }),
      fact.ref,
    );
  for (const [i, entry] of basis.neighborhoods.entries())
    yield record('neighborhoods', [entry[0]], [i], { value: entry }, entry[0]);
  for (const [i, entry] of basis.access.entries())
    yield record('access', [entry[0]], [i], { value: entry }, entry[0]);
  for (const [i, ref] of basis.proofRefs.entries())
    yield record('proofRefs', [ref], [i], { value: ref }, null, ref);
  for (const kind of ['edges', 'modelCuts'] as const) {
    for (const [i, group] of (basis[kind] ?? []).entries()) {
      yield record(kind, [group.id, 0], [i], { container: 'object' });
      yield record(kind, [group.id, 'id'], [i, 'id'], { value: group.id });
      const arrays =
        'left' in group
          ? { left: group.left, right: group.right }
          : { cohort: (group as ModelCut).cohort };
      for (const [field, values] of Object.entries(arrays)) {
        yield record(kind, [group.id, field], [i, field], {
          container: 'array',
        });
        for (const [j, id] of values.entries())
          yield record(
            kind,
            [group.id, field, id],
            [i, field, j],
            { value: id },
            places.get(id) ?? null,
          );
      }
      yield record(kind, [group.id, 'proof'], [i, 'proof'], {
        container: 'array',
      });
      for (const [j, bundle] of group.proof.entries()) {
        yield record(kind, [group.id, 'proof', j], [i, 'proof', j], {
          container: 'array',
        });
        for (const [k, item] of bundle.entries())
          yield record(
            kind,
            [group.id, 'proof', j, k],
            [i, 'proof', j, k],
            { value: item },
            null,
            item.materialRef,
          );
      }
    }
  }
  // A new address can sort between any two installed addresses. Use its
  // natural key in the serialized path so that append does not rewrite
  // every later row in the copy-on-write basis.
  for (const row of rows) {
    if (unchangedRows?.has(row.id)) continue;
    yield record('rows', [row.id, 0], [row.id], { container: 'object' });
    yield record('rows', [row.id, 'id'], [row.id, 'id'], { value: row.id });
    yield record('rows', [row.id, 'born'], [row.id, 'born'], {
      value: row.born,
    });
    yield record('rows', [row.id, 'members'], [row.id, 'members'], {
      container: 'array',
    });
    for (const [j, id] of row.members.entries())
      yield record('rows', [row.id, 'members', id], [row.id, 'members', j], {
        value: id,
      });
    yield record('rows', [row.id, 'mergeOrigins'], [row.id, 'mergeOrigins'], {
      container: 'object',
    });
    for (const [id, origin] of Object.entries(row.mergeOrigins ?? {}))
      yield record(
        'rows',
        [row.id, 'mergeOrigins', id],
        [row.id, 'mergeOrigins', id],
        { value: origin },
      );
  }
}

/** Omit only complete, equivalent natural-keyed row families. Unlike array
 * paths in the rest of the checkpoint, another row's arrival cannot move
 * these keys or change the stored path of an otherwise unchanged row. */
export function unchangedReplayRows(
  before: Checkpoint['rows'],
  after: Checkpoint['rows'],
): ReadonlySet<string> {
  const installed = new Map(before.map((row) => [row.id, row]));
  const unchanged = new Set<string>();
  for (const row of after) {
    const prior = installed.get(row.id);
    if (
      !prior ||
      prior.born !== row.born ||
      prior.members.length !== row.members.length ||
      (prior.members !== row.members &&
        row.members.some((id, i) => id !== prior.members[i]))
    )
      continue;
    const origins = Object.entries(row.mergeOrigins ?? {});
    if (
      origins.length === Object.keys(prior.mergeOrigins ?? {}).length &&
      origins.every(([id, origin]) => prior.mergeOrigins?.[id] === origin)
    )
      unchanged.add(row.id);
  }
  return unchanged;
}

export function unpackReplayState(
  viewer: string,
  position: number,
  records: Iterable<Pick<StateRecord, 'kind' | 'value'>>,
): Checkpoint {
  const parsed = Object.fromEntries(
    stateKinds.map((kind) => [
      kind,
      kind === 'rows' ? (Object.create(null) as Record<string, unknown>) : [],
    ]),
  );
  // Child records can sort before their parents by natural ID. Allocate the
  // known container type from the next path component, preserving any parts
  // already loaded when the explicit empty-container marker is encountered.
  for (const {
    kind,
    value: { path, part },
  } of records) {
    let parent: object = parsed[kind]!;
    for (let index = 0; index < path.length - 1; index++) {
      const key = path[index]!;
      if (!Object.hasOwn(parent, key))
        Reflect.set(
          parent,
          key,
          typeof path[index + 1] === 'number' ? [] : Object.create(null),
        );
      parent = Reflect.get(parent, key) as object;
    }
    const key = path.at(-1)!;
    if ('value' in part)
      Object.defineProperty(parent, key, {
        value: part.value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
    else if (!Object.hasOwn(parent, key))
      Reflect.set(
        parent,
        key,
        part.container === 'array' ? [] : Object.create(null),
      );
  }
  const { rows, ...basis } = parsed;
  return {
    viewer,
    position,
    // Generation 0037 and earlier used numeric paths. Numeric object keys
    // preserve that old ordering when opening an installed checkpoint.
    rows: Object.values(rows!) as Checkpoint['rows'],
    basis: basis as unknown as ReplayBasis,
  };
}

/** The read cursor is a natural (kind,key), independent of generation IDs.
 * This is a committed basis read; only the build owner may read its draft. */
export function* readReplayState(
  db: ReadDatabase,
  viewer: string,
  generation: number,
  origin: number,
): Generator<StateRecord> {
  let after: { kind: string; key: string } | undefined;
  for (;;) {
    const page = db
      .select({
        kind: facts.kind,
        key: facts.key,
        place: facts.place,
        proof: facts.proof,
        value: facts.value,
      })
      .from(facts)
      .where(
        and(
          eq(facts.viewer, viewer),
          gte(facts.start, origin),
          lte(facts.start, generation),
          or(isNull(facts.end), gt(facts.end, generation)),
          eq(facts.removed, false),
          inArray(facts.kind, stateKinds),
          after &&
            sql`(${facts.kind}, ${facts.key}) > (${after.kind}, ${after.key})`,
        ),
      )
      .orderBy(asc(facts.kind), asc(facts.key))
      .limit(100)
      .all();
    for (const row of page) yield { ...row, value: row.value as Piece };
    if (page.length < 100) return;
    after = page.at(-1)!;
  }
}

export function readReplayPermission(
  db: ReadDatabase,
  viewer: string,
  generation: number,
  origin: number,
) {
  return db
    .select({ value: facts.value })
    .from(facts)
    .where(
      and(
        eq(facts.viewer, viewer),
        eq(facts.kind, 'checkpoint'),
        eq(facts.key, 'permission'),
        gte(facts.start, origin),
        lte(facts.start, generation),
        or(isNull(facts.end), gt(facts.end, generation)),
        eq(facts.removed, false),
      ),
    )
    .get()?.value as string | undefined;
}
