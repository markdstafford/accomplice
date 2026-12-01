import { ticks, type Structure, type Unit } from './partition.js';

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
  const labeled = unit.members.filter((m) => partOf(m) !== null);
  if (!labeled.length) return [unit.members];
  const groups: { cuts: Map<string, Side>; members: T[] }[] = [];
  const groupsById = new Map<string, (typeof groups)[number]>();
  // Establish the constrained parts before considering unconstrained bridges.
  for (const m of labeled) {
    const input = cuts(partOf(m));
    const eligible = groups.filter((group) =>
      input.every(
        ([cut, side]) => !group.cuts.has(cut) || group.cuts.get(cut) === side,
      ),
    );
    const choices = labeled.filter((member) =>
      eligible.includes(groupsById.get(member.id)!),
    );
    const closest = closestMember(unit, m, choices);
    const group: (typeof groups)[number] = closest
      ? groupsById.get(closest.id)!
      : { cuts: new Map(), members: [] };
    if (!closest) groups.push(group);
    for (const [cut, side] of input) group.cuts.set(cut, side);
    group.members.push(m);
    groupsById.set(m.id, group);
  }
  for (const m of unit.members) {
    if (groupsById.has(m.id)) continue;
    const closest = closestMember(unit, m, labeled)!;
    groupsById.get(closest.id)!.members.push(m);
  }
  return groups.map((group) => group.members);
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
