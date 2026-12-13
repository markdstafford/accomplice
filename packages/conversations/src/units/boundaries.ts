import { ticks, type Structure, type Unit } from './partition.js';
import { complete } from './steps.js';

type Side = 0 | 1;
type Cut = [string, Side];
export const cuts = (part: string | null): Cut[] =>
  part === null ? [] : (JSON.parse(part) as Cut[]);

export function cutPart(part: string | null, cut: string, side: Side): string {
  return JSON.stringify([...cuts(part), [cut, side]]);
}

export function closestMember<T extends Structure>(
  unit: Unit<T>,
  message: T,
  choices: T[],
): T | undefined {
  if (unit.kind === 'thread')
    return choices.find((m) => m.identifier === unit.key) ?? choices[0];
  const time = ticks(message.timestamp);
  let best: { distance: bigint; message: T } | undefined;
  for (const member of choices) {
    const difference = ticks(member.timestamp) - time;
    const distance = difference < 0n ? -difference : difference;
    if (!best || distance < best.distance) best = { distance, message: member };
  }
  return best?.message;
}

// A cut forbids rejoining its two sides, including after unit extraction,
// backfilled bridges, or a tuning revision. Different cuts are independent.
export function structuralParts<T extends Structure>(
  unit: Unit<T>,
  partOf: (m: T) => string | null,
): T[][] {
  return complete(structuralPartsSteps(unit, partOf, false));
}

export function* structuralPartsSteps<T extends Structure>(
  unit: Unit<T>,
  partOf: (m: T) => string | null,
  paced: boolean,
): Generator<void, T[][]> {
  const labeled: T[] = [];
  const labels = new Map<string, Cut[]>();
  for (const [i, m] of unit.members.entries()) {
    const label = partOf(m);
    if (label !== null) {
      labeled.push(m);
      labels.set(m.id, cuts(label));
    }
    if (paced && ((label?.length ?? 0) >= 1024 || (i & 127) === 127)) yield;
  }
  if (!labeled.length) return [unit.members];

  type Group = { cuts: Map<string, Side>; members: T[] };
  const groups: Group[] = [];
  const groupsById = new Map<string, Group>();
  let steps = 0;
  function* closest(
    message: T,
    eligible?: ReadonlySet<Group>,
  ): Generator<void, T | undefined> {
    const time = ticks(message.timestamp);
    let best: T | undefined;
    let distance: bigint | undefined;
    for (const candidate of labeled) {
      if (paced && (++steps & 127) === 0) yield;
      if (eligible && !eligible.has(groupsById.get(candidate.id)!)) continue;
      if (unit.kind === 'thread') {
        if (candidate.identifier === unit.key) return candidate;
        best ??= candidate;
      } else {
        const delta = ticks(candidate.timestamp) - time;
        const abs = delta < 0n ? -delta : delta;
        if (distance === undefined || abs < distance) {
          distance = abs;
          best = candidate;
        }
      }
    }
    return best;
  }

  // Establish the constrained parts before considering unconstrained bridges.
  for (const m of labeled) {
    const input = labels.get(m.id)!;
    const eligible = new Set<Group>();
    for (const group of groups) {
      let compatible = true;
      for (const [cut, side] of input) {
        if (paced && (++steps & 127) === 0) yield;
        if (group.cuts.has(cut) && group.cuts.get(cut) !== side) {
          compatible = false;
          break;
        }
      }
      if (compatible) eligible.add(group);
    }
    const nearest = yield* closest(m, eligible);
    const group: Group = nearest
      ? groupsById.get(nearest.id)!
      : { cuts: new Map(), members: [] };
    if (!nearest) groups.push(group);
    for (const [cut, side] of input) {
      group.cuts.set(cut, side);
      if (paced && (++steps & 127) === 0) yield;
    }
    group.members.push(m);
    groupsById.set(m.id, group);
  }
  for (const m of unit.members) {
    if (paced && (++steps & 127) === 0) yield;
    if (groupsById.has(m.id)) continue;
    const nearest = (yield* closest(m))!;
    groupsById.get(nearest.id)!.members.push(m);
  }
  const parts: T[][] = [];
  for (const group of groups) {
    parts.push(group.members);
    if (paced && (++steps & 127) === 0) yield;
  }
  return parts;
}

export function retainCuts(
  part: string | null,
  allowed: (id: string) => boolean,
) {
  const keep = cuts(part).filter(([id]) => allowed(id));
  return keep.length ? JSON.stringify(keep) : null;
}

export function compatibleParts(
  left: Iterable<string | null>,
  right: Iterable<string | null>,
): boolean {
  const a = new Map([...left].flatMap(cuts));
  return [...right]
    .flatMap(cuts)
    .every(([id, side]) => !a.has(id) || a.get(id) === side);
}
