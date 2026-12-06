import { and, eq, gt, isNull, lte, or } from 'drizzle-orm';
import type { ReadDatabase } from '@accomplice/store';
import { conversationReplayWorkspace as workspace } from '../schema/replay.js';
import { compareKey } from '../units/partition.js';
import type { ProofMaterial } from './facts.js';
import type { Row } from './replay.js';
import {
  replayStepRecords,
  type ReplayBuild,
  type ReplayRecord,
} from './replay-store.js';

type Piece =
  | { kind: 'removed' }
  | {
      kind: 'member';
      address: string;
      born: number;
      member: string;
      ordinal: number;
      origin: string | null;
    }
  | {
      kind: 'proof';
      address: string;
      bundle: number;
      witness: number;
      proof?: ProofMaterial;
    };

function* pieces(rows: readonly Row[]): Generator<[string, Piece]> {
  for (const {
    id: address,
    members,
    born,
    explanations,
    mergeOrigins,
  } of rows) {
    for (const [ordinal, member] of members.entries())
      yield [
        JSON.stringify(['member', member]),
        {
          kind: 'member',
          address,
          born,
          member,
          ordinal,
          origin: mergeOrigins?.[member] ?? null,
        },
      ];
    for (const [bundle, proofs] of explanations.entries()) {
      // An empty bundle is semantically distinct from no bundle.
      if (!proofs.length)
        yield [
          JSON.stringify(['proof', address, bundle, -1]),
          { kind: 'proof', address, bundle, witness: -1 },
        ];
      for (const [witness, proof] of proofs.entries())
        yield [
          JSON.stringify(['proof', address, bundle, witness]),
          { kind: 'proof', address, bundle, witness, proof },
        ];
    }
  }
}

export function loadRows(
  db: ReadDatabase,
  build: ReplayBuild,
  lane: number,
  through: number,
  base: readonly Row[],
) {
  let current: Map<string, Piece> | undefined;
  let after: string | undefined;
  for (;;) {
    const page = db
      .select({ key: workspace.key, value: workspace.value })
      .from(workspace)
      .where(
        and(
          eq(workspace.build, build.id),
          eq(workspace.lane, lane),
          lte(workspace.start, through),
          or(isNull(workspace.end), gt(workspace.end, through)),
          after === undefined ? undefined : gt(workspace.key, after),
        ),
      )
      .orderBy(workspace.key)
      .limit(replayStepRecords)
      .all();
    if (page.length) current ??= new Map(pieces(base));
    for (const { key, value } of page) {
      const piece = value as Piece;
      if (piece.kind === 'removed') current!.delete(key);
      else current!.set(key, piece);
    }
    if (page.length < replayStepRecords) break;
    after = page.at(-1)!.key;
  }
  // A new suffix has no private lane records at its base. Keep the base
  // objects rather than encoding and hydrating every unchanged member.
  if (!current) return [...base];
  const rows = new Map<string, Row>();
  for (const value of current.values()) {
    if (value.kind !== 'member') continue;
    const { address, born, member, ordinal, origin } = value;
    const row = rows.get(address) ?? {
      id: address,
      born,
      members: [],
      explanations: [],
      mergeOrigins: Object.create(null) as Record<string, string>,
    };
    row.members[ordinal] = member;
    if (origin) row.mergeOrigins![member] = origin;
    rows.set(address, row);
  }
  for (const value of current.values()) {
    if (value.kind !== 'proof') continue;
    const row = rows.get(value.address);
    if (!row) throw new Error('Draft proof has no row');
    const bundle = row.explanations[value.bundle] ?? [];
    if (value.proof) bundle[value.witness] = value.proof;
    row.explanations[value.bundle] = bundle;
  }
  return [...rows.values()];
}

export type Change = { before: Row[]; after: Row[] };

export function changes(
  lane: number,
  start: number,
  { before, after }: Change,
): ReplayRecord[] {
  const old = new Map(pieces(before));
  const patch = new Map<string, Piece>();
  for (const [key, value] of pieces(after)) {
    const previous = old.get(key);
    old.delete(key);
    if (JSON.stringify(previous) !== JSON.stringify(value))
      patch.set(key, value);
  }
  for (const key of old.keys()) patch.set(key, { kind: 'removed' });
  // Recovery can hydrate in a different Map insertion order.
  return [...patch.keys()].sort(compareKey).map((key) => ({
    kind: 'workspace',
    row: { lane, key, start, value: patch.get(key)! },
  }));
}

export function retirements(
  sequence: number,
  { before, after }: Change,
): ReplayRecord[] {
  const active = new Set(after.map(({ id }) => id));
  return before
    .filter(({ id }) => !active.has(id))
    .sort((a, b) => compareKey(a.id, b.id))
    .flatMap(({ id: address, members }) =>
      members.map((messageId) => ({
        kind: 'retirement',
        row: { address, sequence, messageId },
      })),
    );
}
