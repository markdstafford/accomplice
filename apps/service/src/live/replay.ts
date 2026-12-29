import { UnprovedBrowseProjection } from '@accomplice/conversations';
import {
  topologyChange,
  viewAccessLost,
  viewFence,
  viewGroupsChanged,
  viewIds,
} from '@accomplice/views';
import {
  routes,
  legacyStreamEvent,
  type ItemRef,
  type SnapshotRequiredReason,
  type StreamEvent,
} from '@accomplice/contract';
import {
  logRequiresResnapshot,
  previewContentChange,
  previewEmojiChange,
  previewWordingChange,
  previewItemPurge,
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
  groupMs?: number;
  // The first batch found built views still applying newer input. Nothing was
  // sent; the caller retries with first-batch semantics on the next wake.
  waiting?: true;
  // Why an opening stream was refused for unready views, for diagnostics.
  views?: 'rebuilding' | 'reconcile-wait-expired';
};

export function encodeEvent(event: StreamEvent, builtIn = false): string {
  const schema = builtIn
    ? routes.stream.responses[200].schema
    : legacyStreamEvent;
  const frame = schema.parse(event);
  return `data: ${JSON.stringify(frame)}\n\n`;
}

// Only internally constructed built-in group replacements use this path.
// Projected IDs are checked in the same pass that admits their membership.
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
function encodeGroups(
  event: Extract<StreamEvent, { type: 'view-groups' }>,
  visible: (id: string) => boolean,
) {
  if (
    !Number.isSafeInteger(event.position) ||
    event.position < 0 ||
    !identifier.test(event.viewId) ||
    event.order?.some((id) => !identifier.test(id))
  )
    throw new UnsafeProjection();
  for (const group of event.replacements) {
    if (
      !identifier.test(group.id) ||
      !group.label.length ||
      group.count !== group.items.length
    )
      throw new UnsafeProjection();
    for (const ref of group.items) {
      if (ref.kind !== 'conversation' || !visible(ref.id))
        throw new UnsafeProjection();
    }
  }
  return `data: ${JSON.stringify(event)}\n\n`;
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
  deferProof = false,
): Batch {
  const { databaseId, head, oldestRetained } = readLogHead(db);
  const after = checkpoint?.position ?? head;
  const builtIn = viewIds.some((id) => views.has(id));
  const topicsOnly = views.size === 1 && views.has('personal-topics');
  if (checkpoint && checkpoint.databaseId !== databaseId)
    return rejection(head, 'unknown-database');
  if (after < oldestRetained - 1) return rejection(head, 'too-old');
  if (after > head) return rejection(head, 'ahead-of-head');
  if (!topicsOnly && !builtIn && logRequiresResnapshot(db, after, head))
    return rejection(head, 'not-replayable');
  if (initial && head - after > replayLimit)
    return rejection(head, 'gap-too-large');
  if (head - after > hardPositions) return rejection(head, 'not-replayable');
  if (!initial && head === after) return { head, data: '', frames: 0 };

  const accessLosses = new Map<string, { ref: ItemRef; position: number }>();
  const rejected = () => {
    const result = rejection(head, 'not-replayable');
    if (!accessLosses.size) return result;
    // Certified access losses are safe to deliver even when the placement
    // history cannot be replayed. They never move the checkpoint.
    const prefix = [...accessLosses.values()].map(({ ref, position }) =>
      encodeEvent(
        { type: 'withdrawn', itemRefs: [ref], position, early: true },
        true,
      ),
    );
    const data = prefix.join('') + result.data;
    return Buffer.byteLength(data) > hardBytes
      ? result
      : { ...result, data, frames: prefix.length + 1 };
  };
  try {
    check();
    const range = head === after ? [] : readLogRange(db, after, head);
    if (range.length !== head - after) throw new UnsafeProjection();
    // Slack uses source-health resets to fence gate-sensitive views on a
    // hold and reopen. Topic reads instead use stored permissions; actual
    // source authority changes publish topic withdrawals or invalidations.
    const rows = range.filter(
      (row) =>
        !(
          topicsOnly &&
          row.subjectKind === 'source' &&
          row.kind === 'source-health-changed'
        ) &&
        // The exact-account personal label is preview-only. Its withdrawal
        // has no list row; the coalesced notice purges its display instead.
        !(
          builtIn &&
          row.kind === 'property.changed' &&
          row.subjectKind === 'source-account' &&
          row.data.name === 'personalReferenceLabel' &&
          !row.requiresResnapshot
        ),
    );
    if (topicsOnly && rows.some((row) => row.requiresResnapshot))
      throw new UnsafeProjection();
    const scope = providers.read(db, check, deferProof);
    if (builtIn) {
      for (const row of rows) {
        check();
        if (row.kind !== viewAccessLost) continue;
        const ref = scope.withdrawal(row);
        accessLosses.set(refKey(ref), { ref, position: row.position });
      }
      if (accessLosses.size) return rejected();
    }
    // A structural change can invalidate old property material without
    // withdrawing access. Only skip exact withdrawal positions certified
    // in that transaction, while their transfer witnesses are still readable.
    const retired = new Set<string>();
    const structural = new Map<string, Set<string>>();
    let topology = false;
    if (builtIn) {
      for (const row of rows) {
        check();
        // This fence invalidates built-in placements and counts only.
        // Other subscriptions can still replay their own precise withdrawals.
        if (
          (row.kind === viewFence &&
            (row.viewHints === null ||
              row.viewHints.some((id) => views.has(id)))) ||
          (row.requiresResnapshot && !row.withdrawal)
        )
          throw new UnsafeProjection();
        if (row.kind !== topologyChange) continue;
        topology = true;
        const proof = scope.structure(row);
        const positions = row.data.structuralPositions;
        if (!proof || !Array.isArray(positions)) throw new UnsafeProjection();
        for (const ref of proof.retired) retired.add(refKey(ref));
        for (const ref of proof.refs) {
          const key = refKey(ref);
          const seen = structural.get(key) ?? new Set<string>();
          for (const position of positions) {
            check();
            if (typeof position === 'string') seen.add(position);
          }
          structural.set(key, seen);
        }
      }
    }
    const structurallyReplaced = (row: (typeof rows)[number]) =>
      row.withdrawal &&
      row.subjectKind === 'conversation' &&
      !!structural
        .get(refKey({ kind: row.subjectKind, id: row.subjectId }))
        ?.has('p-' + row.position);
    if (
      builtIn &&
      rows.some((row) => row.requiresResnapshot && !structurallyReplaced(row))
    )
      throw new UnsafeProjection();
    if (topology) scope.provePlacements();
    // This notice conveys no row data and can purge the preview before the
    // list is ready. Keep the server checkpoint at the last caught-up frame.
    const contentPrefix: string[] = [];
    let urgent = '';
    if (builtIn) {
      let soft = true;
      let latest: number | undefined;
      let emojiAt: number | undefined;
      for (let i = rows.length - 1; i >= 0; i--) {
        check();
        const change = rows[i]!;
        if (change.kind === previewEmojiChange) emojiAt ??= change.position;
        if (
          change.kind === previewContentChange ||
          change.kind === previewWordingChange
        ) {
          latest ??= change.position;
          if (change.kind === previewContentChange) {
            soft = false;
            break;
          }
        }
      }
      if (emojiAt !== undefined && soft) {
        urgent = encodeEvent(
          {
            type: 'preview-content-invalidated',
            position: emojiAt,
            emojiOnly: true,
          },
          true,
        );
        contentPrefix.push(urgent);
      }
      if (latest !== undefined) {
        const wording = encodeEvent(
          {
            type: 'preview-content-invalidated',
            position: latest,
            ...(soft && { soft: true }),
          },
          true,
        );
        if (!soft) urgent = wording;
        contentPrefix.push(wording);
      }
    }

    if (!providers.isReady(db, views)) {
      // Every commit burst leaves built views briefly behind their input. A
      // stream that is still opening waits for the reconciliation commit
      // instead of forcing a resnapshot; the transport bounds that wait. A
      // view that is rebuilding can take much longer: refuse at once, and let
      // the reader's snapshot wait for it.
      if (initial)
        return providers.isReconciling(db, views)
          ? { head: after, data: '', frames: 0, waiting: true }
          : { ...rejected(), views: 'rebuilding' };
      if (rows.some((row) => row.withdrawal && !structurallyReplaced(row)))
        throw new UnsafeProjection();
      return {
        head: after,
        data: urgent,
        frames: urgent ? 1 : 0,
      };
    }
    const logged: { ref: ItemRef; position: number }[] = [];
    const deniedUntilEnter = new Map<string, number>();
    for (const row of rows) {
      check();
      if (
        !row.withdrawal ||
        structurallyReplaced(row) ||
        (row.subjectKind === 'topic' && !views.has('personal-topics'))
      )
        continue;
      const ref = scope.withdrawal(row);
      logged.push({ ref, position: row.position });
      deniedUntilEnter.set(refKey(ref), row.position);
    }
    const withdrawnRefs = new Set(deniedUntilEnter.keys());
    const purges = new Map<string, Set<string>>();
    if (builtIn)
      for (const row of rows) {
        check();
        if (row.kind !== previewItemPurge) continue;
        const { coveredAt } = row.data;
        if (typeof coveredAt !== 'string' || !/^p-[1-9]\d*$/.test(coveredAt))
          throw new UnsafeProjection();
        const position = Number(coveredAt.slice(2));
        if (
          position <= after ||
          position >= row.position ||
          row.subjectKind !== 'preview-content'
        )
          throw new UnsafeProjection();
        const refs = purges.get(coveredAt) ?? new Set<string>();
        refs.add(row.subjectId);
        purges.set(coveredAt, refs);
      }

    if (builtIn) scope.prepareRows(rows, views);
    const ordinary: string[] = [];
    const prefix: string[] = [...contentPrefix];
    let bytes = contentPrefix.reduce(
      (size, frame) => size + Buffer.byteLength(frame),
      0,
    );
    const append = (event: StreamEvent, to: string[]) => {
      check();
      const data = encodeEvent(event, builtIn);
      bytes += Buffer.byteLength(data);
      if (bytes > hardBytes) throw new WorkBudgetExceeded();
      to.push(data);
    };
    let firstOrdinary = Infinity;
    const groups = new Map<
      string,
      Extract<StreamEvent, { type: 'view-groups' }>
    >();
    const groupChanges: typeof rows = [];
    let directory:
      Extract<StreamEvent, { type: 'view-directory' }>['directory'] | undefined;
    for (const row of rows) {
      check();
      if (
        row.withdrawal ||
        row.kind === previewContentChange ||
        row.kind === previewEmojiChange ||
        row.kind === previewWordingChange ||
        row.kind === previewItemPurge
      )
        continue;
      if (builtIn && row.kind === viewGroupsChanged) {
        groupChanges.push(row);
        firstOrdinary = Math.min(firstOrdinary, row.position);
        continue;
      }
      for (const event of scope.project(row, views)) {
        check();
        if (
          event.position !== row.position ||
          ('viewId' in event && !views.has(event.viewId))
        )
          throw new UnsafeProjection();
        if (
          event.type === 'view-transition' &&
          [event.itemRef, ...event.related].some((ref) =>
            withdrawnRefs.has(refKey(ref)),
          )
        )
          throw new UnsafeProjection();
        if ('itemRef' in event) {
          const key = refKey(event.itemRef);
          const withdrawnAt = deniedUntilEnter.get(key);
          if (withdrawnAt !== undefined) {
            if (
              (event.type !== 'entered' && event.type !== 'view-entered') ||
              event.position < withdrawnAt
            )
              continue;
            deniedUntilEnter.delete(key);
          }
          if (
            (event.type === 'entered' ||
              event.type === 'view-entered' ||
              event.type === 'view-row') &&
            refKey(event.row.itemRef) !== key
          )
            throw new UnsafeProjection();
          const mergeLeave = event.type === 'view-left' && retired.has(key);
          const mergeRetirement =
            event.type === 'preview-invalidated' &&
            event.retired &&
            row.kind === topologyChange &&
            retired.has(key);
          if (
            !mergeLeave &&
            !mergeRetirement &&
            !scope.visible(event.itemRef)
          ) {
            if (
              event.type === 'view-entered' ||
              event.type === 'view-moved' ||
              event.type === 'view-row' ||
              event.type === 'view-left'
            )
              throw new UnsafeProjection();
            continue;
          }
          if ('after' in event && event.after && !scope.visible(event.after))
            throw new UnsafeProjection();
        }
        if (event.type === 'view-directory') directory = event.directory;
        else if (event.type === 'view-groups') {
          const previous = groups.get(event.viewId);
          const replacements = new Map(
            [...(previous?.replacements ?? []), ...event.replacements].map(
              (group) => [group.id, group],
            ),
          );
          groups.set(event.viewId, {
            ...event,
            replacements: [...replacements.values()],
          });
        } else if (
          event.type === 'preview-invalidated' &&
          !event.retired &&
          purges.get('p-' + row.position)?.has(event.itemRef.id)
        ) {
          append({ ...event, purge: true }, ordinary);
        } else append(event, ordinary);
        firstOrdinary = Math.min(firstOrdinary, event.position);
      }
    }
    if (
      groupChanges.some(
        ({ data }) => typeof data.view === 'string' && views.has(data.view),
      )
    )
      scope.prepareGroups();
    let groupCpu =
      groupChanges.length || groups.size ? process.threadCpuUsage() : undefined;
    for (const event of scope.projectGroups(groupChanges, rows, views)) {
      if (groups.has(event.viewId) || !views.has(event.viewId))
        throw new UnsafeProjection();
      groups.set(event.viewId, event);
    }
    let groupMs = 0;
    if (groupCpu) {
      const { user, system } = process.threadCpuUsage(groupCpu);
      groupMs = (user + system) / 1000;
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
    if (
      !directory &&
      prefix.length > contentPrefix.length &&
      [...views].some((view) => providers.hasDirectory(view))
    )
      directory = providers.directory(db, check, deferProof);
    if (groups.size) {
      groupCpu = process.threadCpuUsage();
      for (const event of groups.values()) {
        check();
        const isMember = scope.groupMembership(event.viewId);
        const data = builtIn
          ? encodeGroups(
              { ...event, position: head },
              deniedUntilEnter.size
                ? (id) =>
                    isMember(id) && !deniedUntilEnter.has('conversation:' + id)
                : isMember,
            )
          : encodeEvent({ ...event, position: head });
        bytes += Buffer.byteLength(data);
        if (bytes > hardBytes) throw new WorkBudgetExceeded();
        ordinary.push(data);
      }
      const { user, system } = process.threadCpuUsage(groupCpu);
      groupMs += (user + system) / 1000;
    }
    if (directory)
      append({ type: 'view-directory', directory, position: head }, ordinary);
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
    return {
      head,
      data,
      frames: prefix.length + ordinary.length,
      ...(groups.size && { groupMs }),
    };
  } catch (error) {
    if (!(
      error instanceof UnsafeProjection ||
      error instanceof UnprovedBrowseProjection ||
      error instanceof WorkBudgetExceeded
    ))
      throw error;
    return rejected();
  }
}
