import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { sourceMessages } from '@accomplice/sources';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  conversationMembership,
  conversationMergeEdges,
  conversationUnits,
  conversations,
} from '../schema/conversations.js';
import {
  compatibleParts,
  cutPart,
  cuts,
  retainCuts,
  structuralParts,
} from '../units/boundaries.js';
import { compareSource, grouped } from '../units/partition.js';
import { complete } from '../units/steps.js';
import { Components, continueIdentities } from './components.js';
import { admitProof, InvalidConversationOperation } from './proof.js';
import {
  activeEdges,
  fact,
  nextCreationOrder,
  openEdges,
  recordAssignments,
  recordOperation,
} from './storage.js';
import type { Delta, Edge, ModelCut } from '../visibility/facts.js';

export function componentOf(db: ReadDatabase, id: string) {
  return db
    .select()
    .from(conversationMembership)
    .where(eq(conversationMembership.messageId, id))
    .get()?.conversationId;
}

export function canJoin(db: ReadDatabase, left: string[], right: string[]) {
  const a = left[0] && componentOf(db, left[0]),
    b = right[0] && componentOf(db, right[0]);
  if (!a || !b) return false;
  if (a === b) return true;
  const members = db
    .select()
    .from(conversationMembership)
    .where(inArray(conversationMembership.conversationId, [a, b]))
    .all();
  return compatibleParts(
    members.filter((m) => m.conversationId === a).map((m) => m.part),
    members.filter((m) => m.conversationId === b).map((m) => m.part),
  );
}

/** An edge is anchored to exactly the judged slices, never transitive membership. */
export function reviseEdge(
  tx: DatabaseTransaction,
  properties: Properties,
  viewer: string,
  now: number,
  prior: string[],
  join?: {
    left: string[];
    right: string[];
    proof: MaterialEvidence[];
    disclose: string[];
  },
  judgment?: string,
): string | undefined {
  if (join && !canJoin(tx.db, join.left, join.right))
    throw new InvalidConversationOperation();
  const old = tx.db
    .select()
    .from(conversationMergeEdges)
    .where(inArray(conversationMergeEdges.id, prior))
    .all()
    .filter((edge) => edge.closed === null);
  const closed = old.map((e) => e.id);
  const edge = join && {
    id: randomUUID(),
    left: join.left,
    right: join.right,
    proof: admitProof(
      tx,
      properties,
      viewer,
      [join.proof],
      join.disclose,
      true,
    ),
  };
  if (!edge && !closed.length) return;
  const ids = [
    ...new Set(
      [...old, ...(edge ? [edge] : [])].flatMap(({ left, right }) =>
        [...left, ...right].flatMap((id) => componentOf(tx.db, id) ?? []),
      ),
    ),
  ];
  const current = cohort(tx.db, ids);
  const next = graphOf(tx.db, current, [
    ...activeEdges(tx.db, ids).filter((e) => !closed.includes(e.id)),
    ...(edge ? [edge] : []),
  ]);
  const split = next.some((a) => a.splitFrom);
  const merged = next.some((a) => a.mergedFrom.length);
  const op = recordOperation(
    tx,
    split ? 'split' : merged ? 'merge' : 'visibility',
    edge ? 'grouping-judgment' : 'grouping-edge-retired',
    now,
    ids,
    { closed, ...(edge && { opened: [edge] }) },
    edge?.proof.flat(),
    judgment,
  );
  if (closed.length)
    tx.db
      .update(conversationMergeEdges)
      .set({ closed: op.sequence })
      .where(inArray(conversationMergeEdges.id, closed))
      .run();
  if (edge) openEdges(tx, op, [edge]);
  if (split || merged)
    recordAssignments(
      tx,
      op,
      next,
      current.before,
      new Map(),
      new Set(current.before.keys()),
    );
  return edge?.id;
}

function cohort(db: ReadDatabase, ids: string[]) {
  const rows = db
    .select({
      member: conversationMembership,
      row: sourceMessages,
      born: conversations.creationOrder,
    })
    .from(conversationMembership)
    .innerJoin(
      sourceMessages,
      eq(sourceMessages.id, conversationMembership.messageId),
    )
    .innerJoin(
      conversations,
      eq(conversations.id, conversationMembership.conversationId),
    )
    .where(inArray(conversationMembership.conversationId, ids))
    .all();
  return {
    rows,
    before: new Map(rows.map(({ member }) => [member.messageId, member])),
    messages: new Map(rows.map(({ row }) => [row.id, row])),
    identities: new Map(
      rows.map(({ member, born }) => [
        member.messageId,
        { id: member.conversationId, born },
      ]),
    ),
  };
}
type Cohort = ReturnType<typeof cohort>;

function assign(db: ReadDatabase, current: Cohort, groups: string[][]) {
  let born = nextCreationOrder(db);
  return continueIdentities(
    current.identities,
    groups,
    current.messages,
    () => ({ id: randomUUID(), born: born++ }),
  );
}
function graphOf(db: ReadDatabase, current: Cohort, edges: Edge[]) {
  const graph = new Components();
  const units = db
    .select()
    .from(conversationUnits)
    .where(
      inArray(conversationUnits.id, [
        ...new Set(current.rows.map(({ member }) => member.unitId)),
      ]),
    )
    .all();
  const parts = (id: string) => current.before.get(id)!.part;
  for (const unit of units) {
    const messages = current.rows
      .filter(({ member }) => member.unitId === unit.id)
      .map(({ row }) => row)
      .sort(compareSource);
    for (const part of structuralParts({ ...unit, members: messages }, (m) =>
      parts(m.id),
    ))
      graph.connect(part.map(({ id }) => id));
  }
  for (const edge of edges)
    connectEdge(graph, edge, [...current.messages.keys()], parts);
  return assign(db, current, [
    ...grouped(current.messages.keys(), (id) => graph.root(id)).values(),
  ]);
}

/** Recheck component-level cut compatibility for each edge, in graph order. */
export function connectEdge(
  graph: Components,
  edge: Edge,
  ids: string[],
  part: (id: string) => string | null,
) {
  return complete(connectEdgeSteps(graph, edge, new Set(ids), part, false));
}

export function* connectEdgeSteps(
  graph: Components,
  edge: Edge,
  visible: Pick<ReadonlySet<string>, 'has' | 'keys'>,
  part: (id: string) => string | null,
  paced: boolean,
): Generator<void, string | undefined> {
  function* endpoint(members: string[]) {
    for (const [i, id] of members.entries()) {
      if (visible.has(id)) return id;
      if (paced && (i & 127) === 127) yield;
    }
    return undefined;
  }
  const left = yield* endpoint(edge.left);
  const right = yield* endpoint(edge.right);
  if (!left || !right) return;
  const a = paced ? yield* graph.rootSteps(left) : graph.root(left);
  const b = paced ? yield* graph.rootSteps(right) : graph.root(right);
  // The explicit formation API can deliberately join across a trusted cut.
  // Only model fences apply during edge replay; structural placement still
  // honors all cuts, and new automatic joins are checked separately.
  if (a !== b) {
    const fences = new Map<string, number>();
    const rightFences: [string, number][] = [];
    let work = 0;
    for (const id of visible.keys()) {
      const root = paced ? yield* graph.rootSteps(id) : graph.root(id);
      if (root === a || root === b) {
        for (const [key, side] of cuts(part(id))) {
          if (key.includes(':')) {
            if (root === a) fences.set(key, side);
            else rightFences.push([key, side]);
          }
          if (paced && (++work & 127) === 0) yield;
        }
      }
      if (paced && (++work & 127) === 0) yield;
    }
    for (const [key, side] of rightFences) {
      if (fences.has(key) && fences.get(key) !== side) return;
      if (paced && (++work & 127) === 0) yield;
    }
  }
  if (paced) yield* graph.joinSteps(left, right);
  else graph.join(left, right);
  return left;
}

export function applyModelCut(
  tx: DatabaseTransaction,
  properties: Properties,
  viewer: string,
  conversation: string,
  segments: string[][],
  proof: MaterialEvidence[],
  now: number,
  judgment: string,
  reviewed: string[],
  cutId = randomUUID(),
) {
  const current = cohort(tx.db, [conversation]);
  const all = new Set(segments.flat());
  if (
    all.size !== current.rows.length ||
    [...all].some((id) => !current.before.has(id))
  )
    throw new InvalidConversationOperation();
  const admitted = admitProof(tx, properties, viewer, [proof], undefined, true);
  const id = cutId;
  const cut = { id, cohort: reviewed, proof: admitted } satisfies ModelCut;
  const placement = new Map(
    current.rows.map(({ row, member }) => {
      let part = member.part;
      // One binary boundary per later segment isolates every pair of segments.
      for (const [index, segment] of segments.slice(1).entries())
        part = cutPart(
          part,
          `${id}:${index}`,
          segment.includes(row.id) ? 1 : 0,
        );
      return [row.id, { unitId: member.unitId, part }];
    }),
  );
  const facts = [...placement].map(([message, m]) =>
    fact(current.messages.get(message)!, m.part),
  );
  const delta: Delta = { cutVersion: 1, modelCuts: [cut], facts };
  const assignments = assign(tx.db, current, segments);
  const op = recordOperation(
    tx,
    'split',
    'grouping-cut',
    now,
    assignments.map((a) => a.id),
    delta,
    proof,
    judgment,
  );
  recordAssignments(tx, op, assignments, current.before, placement, all);
  return id;
}

/** Permanently retire crossing joins before removing the writer fence. Viewer
 * suppression of an inadmissible cut never runs this mutation. */
export function withdrawModelCut(
  tx: DatabaseTransaction,
  id: string,
  now: number,
  judgment?: string,
) {
  const key = id + ':%';
  const affected = tx.db.all<{
    conversationId: string;
  }>(sql`SELECT DISTINCT m.conversation_id AS conversationId
    FROM conversation_membership m, json_each(m.part) j WHERE json_extract(j.value, '$[0]') LIKE ${key}`);
  const ids = affected.map((item) => item.conversationId);
  const state = cohort(tx.db, ids);
  const marks = grouped(
    state.rows.map(({ member }) => member),
    (member) => member.conversationId,
  );
  const edges = activeEdges(tx.db, ids);
  const closed = edges
    .filter((edge) => {
      const labels = (anchor: string[]) => {
        const component = anchor.flatMap(
          (id) => componentOf(tx.db, id) ?? [],
        )[0];
        return (component ? (marks.get(component) ?? []) : []).map(({ part }) =>
          retainCuts(part, (label) => label.startsWith(id + ':')),
        );
      };
      return !compatibleParts(labels(edge.left), labels(edge.right));
    })
    .map((edge) => edge.id);
  const placement = new Map(
    state.rows.map(({ member }) => [
      member.messageId,
      {
        unitId: member.unitId,
        part: retainCuts(member.part, (label) => !label.startsWith(id + ':')),
      },
    ]),
  );
  for (const [ref, { part }] of placement) {
    const previous = state.before.get(ref)!;
    if (part !== previous.part) state.before.set(ref, { ...previous, part });
  }
  const groups = graphOf(
    tx.db,
    state,
    edges.filter((edge) => !closed.includes(edge.id)),
  );
  const op = recordOperation(
    tx,
    'visibility',
    'grouping-cut-withdrawn',
    now,
    ids,
    {
      cutVersion: 1,
      withdrawnCuts: [id],
      closed,
      facts: [...placement].map(([ref, placement]) =>
        fact(state.messages.get(ref)!, placement.part),
      ),
    },
    [],
    judgment,
  );
  if (closed.length)
    tx.db
      .update(conversationMergeEdges)
      .set({ closed: op.sequence })
      .where(inArray(conversationMergeEdges.id, closed))
      .run();
  // recordAssignments must see the pre-change part labels.
  for (const { member } of state.rows)
    state.before.set(member.messageId, member);
  recordAssignments(
    tx,
    op,
    groups,
    state.before,
    placement,
    new Set(state.messages.keys()),
  );
  return [...state.messages.keys()];
}
