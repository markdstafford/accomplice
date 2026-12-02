import {
  routes,
  type ItemRef,
  type SnapshotRequiredReason,
  type StreamEvent,
} from '@accomplice/contract';
import {
  logRequiresResnapshot,
  readLogHead,
  readLogRange,
  type ReadDatabase,
} from '@accomplice/store';
import { encodeMarker, type Checkpoint } from './marker.js';
import {
  LiveProviders,
  UnsafeProjection,
  type CheckBudget,
} from './providers.js';

export const hardPositions = 10_000;
const hardBytes = 4 * 1024 * 1024;
export class WorkBudgetExceeded extends Error {}
export type Batch = {
  head: number;
  data: string;
  reason?: SnapshotRequiredReason;
  frames: number;
};

export function encodeEvent(event: StreamEvent): string {
  const frame = routes.stream.responses[200].schema.parse(event);
  return `data: ${JSON.stringify(frame)}\n\n`;
}

export function rejection(head: number, reason: SnapshotRequiredReason): Batch {
  return {
    head,
    reason,
    frames: 1,
    data: encodeEvent({ type: 'snapshot-required', position: head, reason }),
  };
}

const refKey = ({ kind, id }: ItemRef) => `${kind}:${id}`;

export function renderBatch(
  db: ReadDatabase,
  providers: LiveProviders,
  views: ReadonlySet<string>,
  checkpoint: Checkpoint | undefined,
  initial: boolean,
  replayLimit: number,
  check: CheckBudget,
): Batch {
  const { databaseId, head, oldestRetained } = readLogHead(db);
  const after = checkpoint?.position ?? head;
  const topicsOnly = views.size === 1 && views.has('personal-topics');
  if (checkpoint && checkpoint.databaseId !== databaseId)
    return rejection(head, 'unknown-database');
  if (after < oldestRetained - 1) return rejection(head, 'too-old');
  if (after > head) return rejection(head, 'ahead-of-head');
  if (!topicsOnly && logRequiresResnapshot(db, after, head))
    return rejection(head, 'not-replayable');
  if (initial && head - after > replayLimit)
    return rejection(head, 'gap-too-large');
  if (head - after > hardPositions) return rejection(head, 'not-replayable');
  if (!initial && head === after) return { head, data: '', frames: 0 };

  try {
    check();
    const range = head === after ? [] : readLogRange(db, after, head);
    if (range.length !== head - after) throw new UnsafeProjection();
    // Slack uses source-health resets to fence gate-sensitive views on a
    // hold and reopen. Topic reads instead use stored permissions; actual
    // source authority changes publish topic withdrawals or invalidations.
    const rows = topicsOnly
      ? range.filter(
          (row) =>
            row.subjectKind !== 'source' ||
            row.kind !== 'source-health-changed',
        )
      : range;
    if (topicsOnly && rows.some((row) => row.requiresResnapshot))
      throw new UnsafeProjection();
    const scope = providers.read(db, check);
    const logged: { ref: ItemRef; position: number }[] = [];
    const deniedUntilEnter = new Map<string, number>();
    for (const row of rows) {
      check();
      if (
        !row.withdrawal ||
        (row.subjectKind === 'topic' && !views.has('personal-topics'))
      )
        continue;
      const ref = scope.withdrawal(row);
      logged.push({ ref, position: row.position });
      deniedUntilEnter.set(refKey(ref), row.position);
    }

    const ordinary: string[] = [];
    const prefix: string[] = [];
    let bytes = 0;
    const append = (event: StreamEvent, to: string[]) => {
      check();
      const data = encodeEvent(event);
      bytes += Buffer.byteLength(data);
      if (bytes > hardBytes) throw new WorkBudgetExceeded();
      to.push(data);
    };
    let firstOrdinary = Infinity;
    for (const row of rows) {
      check();
      if (row.withdrawal) continue;
      for (const event of scope.project(row, views)) {
        check();
        if (
          event.position !== row.position ||
          ('viewId' in event && !views.has(event.viewId))
        )
          throw new UnsafeProjection();
        if ('itemRef' in event) {
          const key = refKey(event.itemRef);
          const withdrawnAt = deniedUntilEnter.get(key);
          if (withdrawnAt !== undefined) {
            if (event.type !== 'entered' || event.position < withdrawnAt)
              continue;
            deniedUntilEnter.delete(key);
          }
          if (event.type === 'entered' && refKey(event.row.itemRef) !== key)
            throw new UnsafeProjection();
          if (!scope.visible(event.itemRef)) continue;
        }
        append(event, ordinary);
        firstOrdinary = Math.min(firstOrdinary, event.position);
      }
    }
    const seen = new Set<string>();
    for (const { ref, position } of logged) {
      check();
      const key = refKey(ref);
      if (initial && seen.has(key)) continue;
      if (initial) seen.add(key);
      append(
        {
          type: 'withdrawn',
          itemRefs: [ref],
          position,
          early: initial || firstOrdinary < position,
        },
        prefix,
      );
    }
    if (initial) {
      for (const ref of scope.denied()) {
        const key = refKey(ref);
        if (seen.has(key)) continue;
        seen.add(key);
        append(
          { type: 'withdrawn', itemRefs: [ref], position: head, early: true },
          prefix,
        );
      }
    }
    append(
      {
        type: 'caught-up',
        marker: encodeMarker(databaseId, head),
        position: head,
      },
      ordinary,
    );
    const data = prefix.join('') + ordinary.join('');
    check();
    return { head, data, frames: prefix.length + ordinary.length };
  } catch (error) {
    if (!(
      error instanceof UnsafeProjection || error instanceof WorkBudgetExceeded
    ))
      throw error;
    return rejection(head, 'not-replayable');
  }
}
