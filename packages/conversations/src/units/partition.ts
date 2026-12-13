import { compareTime } from '@accomplice/sources';
import type { Gaps } from '../tuning.js';
import { complete, sortSteps } from './steps.js';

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
  return complete(partitionSteps(messages, tuning, false));
}

export function* partitionSteps<T extends Structure>(
  messages: readonly T[],
  tuning: Neighborhood,
  paced: boolean,
  observeGap?: (distance: bigint, threshold: bigint) => void,
): Generator<void, Unit<T>[]> {
  const input: T[] = [];
  for (const message of messages) {
    input.push(message);
    if (paced && (input.length & 127) === 0) yield;
  }
  const sorted = yield* sortSteps(input, compareSource, paced);
  const units: Unit<T>[] = [];
  if (!tuning.kind) {
    for (const m of sorted) {
      units.push({ kind: 'provisional', key: m.identifier, members: [m] });
      if (paced && (units.length & 127) === 0) yield;
    }
    return units;
  }
  const dm = tuning.kind === 'dm' || tuning.kind === 'group-dm';
  const roots = new Set<string>();
  if (!dm)
    for (const [i, m] of sorted.entries()) {
      if (m.parentId && m.parentId !== m.identifier) roots.add(m.parentId);
      if (paced && (i & 127) === 127) yield;
    }
  const threads = new Map<string, Unit<T>>();
  const gap =
    BigInt(dm ? tuning.dmSegmentGapMs : tuning.runGapMs) * 1_000_000_000n;
  let priorTime: bigint | undefined;
  let run: Unit<T> | undefined;
  for (const [i, message] of sorted.entries()) {
    if (paced && (i & 127) === 127) yield;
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
      const time = ticks(message.timestamp);
      const distance = priorTime === undefined ? undefined : time - priorTime;
      if (distance !== undefined) observeGap?.(distance, gap);
      if (!run || distance === undefined || distance > gap) {
        run = {
          kind: dm ? 'segment' : 'run',
          key: message.identifier,
          members: [],
        };
        units.push(run);
      }
      run.members.push(message);
      priorTime = time;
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
