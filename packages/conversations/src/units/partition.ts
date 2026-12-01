import { compareTime } from '@accomplice/sources';
import type { Gaps } from '../tuning.js';

export type PlaceKind = 'channel' | 'private-channel' | 'dm' | 'group-dm';
export type UnitKind = 'thread' | 'run' | 'segment' | 'provisional';

export interface Structure {
  id: string;
  sourceId: string;
  placeId: string;
  identifier: string;
  timestamp: string;
  parentId: string | null;
}
export type Neighborhood = Gaps & { kind: PlaceKind | null };
export interface Unit<T extends Structure> {
  kind: UnitKind;
  key: string;
  members: T[];
}

export const compareKey = (a: string, b: string) =>
  a < b ? -1 : a > b ? 1 : 0;
export const compareSource = (a: Structure, b: Structure) =>
  compareTime(a.timestamp, b.timestamp) ||
  compareKey(a.sourceId, b.sourceId) ||
  compareKey(a.identifier, b.identifier);

export const placeKey = ({
  sourceId,
  placeId,
}: Pick<Structure, 'sourceId' | 'placeId'>) =>
  JSON.stringify([sourceId, placeId]);

// CommonRecords accepts up to twelve fractional digits. Keep them even at
// pause boundaries: a sub-millisecond difference can put a message over a gap.
export function ticks(time: string): bigint {
  const [seconds, fraction] = time.split('.') as [string, string];
  return (
    BigInt(seconds) * 1_000_000_000_000n + BigInt(fraction.padEnd(12, '0'))
  );
}

export function partition<T extends Structure>(
  messages: readonly T[],
  tuning: Neighborhood,
): Unit<T>[] {
  const sorted = [...messages].sort(compareSource);
  if (!tuning.kind)
    return sorted.map((m) => ({
      kind: 'provisional',
      key: m.identifier,
      members: [m],
    }));
  const dm = tuning.kind === 'dm' || tuning.kind === 'group-dm';
  const roots = new Set(
    dm
      ? []
      : sorted.flatMap((m) =>
          m.parentId && m.parentId !== m.identifier ? [m.parentId] : [],
        ),
  );
  const threads = new Map<string, Unit<T>>();
  const units: Unit<T>[] = [];
  const gap =
    BigInt(dm ? tuning.dmSegmentGapMs : tuning.runGapMs) * 1_000_000_000n;
  let prior: T | undefined;
  let run: Unit<T> | undefined;
  for (const message of sorted) {
    const root = roots.has(message.identifier)
      ? message.identifier
      : message.parentId;
    if (root && roots.has(root)) {
      let thread = threads.get(root);
      if (!thread) {
        thread = { kind: 'thread', key: root, members: [] };
        threads.set(root, thread);
        units.push(thread);
      }
      thread.members.push(message);
    } else {
      if (
        !prior ||
        !run ||
        ticks(message.timestamp) - ticks(prior.timestamp) > gap
      ) {
        run = {
          kind: dm ? 'segment' : 'run',
          key: message.identifier,
          members: [],
        };
        units.push(run);
      }
      run.members.push(message);
      prior = message;
    }
  }
  return units;
}

export function grouped<K, T>(
  items: Iterable<T>,
  by: (item: T) => K,
): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = by(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}
