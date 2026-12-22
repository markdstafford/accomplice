import { previewItemCoverage } from './attention-live.js';
import {
  trackPreviewContentChanges,
  type ApplicationDatabase,
} from '@accomplice/store';
import type { Jobs } from '@accomplice/jobs';
import {
  conversationRuleProperties,
  currentConversationPublication,
  type Conversations,
} from '@accomplice/conversations';
import type { CommonRecords } from '@accomplice/sources';
import {
  ViewProjectionWriter,
  topologyChange,
  viewChange,
  viewAccessLost,
  viewGroupsChanged,
  viewFence,
  viewIds,
} from '@accomplice/views';
import {
  conversationViewReads,
  liveCatalog,
  viewTimeZone,
  visibleConversationRefs,
} from './view-reads.js';

const groupRules = new Set<string>(
  conversationRuleProperties.map(({ name }) => name),
);

export function attachConversationViews(
  db: ApplicationDatabase,
  jobs: Jobs,
  formation: Conversations,
  records: CommonRecords,
  holdReconcile?: () => string | undefined,
) {
  const writer = new ViewProjectionWriter(db, jobs, {
    catalog: liveCatalog,
    read: conversationViewReads,
    refs: visibleConversationRefs,
    zone: viewTimeZone,
    publicationPosition: currentConversationPublication,
    ...(holdReconcile && { holdReconcile }),
    prepareGroups(tx, property, refs, reads) {
      if (!groupRules.has(property)) return false;
      let refreshed = false;
      for (const ref of refs) {
        const value = reads.read(ref).value(property);
        if ((value.state === 'pending' || value.stale) && reads.visible(ref))
          refreshed =
            formation.materializeViewRules(tx, ref.itemId.slice(2)) ||
            refreshed;
      }
      return refreshed;
    },
  });
  db.changeLog.onRecord((tx, change) => {
    if (
      change.kind === topologyChange ||
      change.kind === viewChange ||
      change.kind === viewAccessLost ||
      change.kind === viewGroupsChanged ||
      change.kind === viewFence
    )
      return;
    if (change.subjectKind === 'topic')
      writer.referenceChanged(
        tx,
        'topic',
        change.withdrawal || change.kind === 'topic.access.changed',
      );
    if (change.subjectKind === 'participant')
      writer.referenceChanged(tx, 'participant', change.withdrawal);
    if (
      change.subjectKind === 'conversation' &&
      change.subjectId === 'attention-policy' &&
      change.requiresResnapshot
    ) {
      writer.sourceChanged(tx);
    } else if (
      change.subjectKind === 'conversation' &&
      /^r-[A-Za-z0-9_-]{43}$/.test(change.subjectId)
    ) {
      writer.changed(
        tx,
        change.subjectId,
        change.withdrawal,
        change.data.name === 'lastOpenedAt' && !change.withdrawal,
        change.position,
      );
    }
  });
  records.onProjectionChange((tx, change) => {
    if (change.kind === 'place' || change.kind === 'place-access')
      writer.referenceChanged(
        tx,
        'source-place',
        change.kind === 'place-access' && !change.visible,
      );
    if (
      (change.kind === 'place-access' && !change.visible) ||
      (change.kind === 'account-access' && !change.visible)
    )
      writer.sourceChanged(tx);
  });
  formation.observeProjection({
    observeImportPrefix: true,
    beforePrefixPublication: (tx) => writer.beforePrefixPublication(tx),
    reconcile(tx, changes) {
      if (
        changes.permissions.size ||
        (changes.transfers?.length &&
          changes.acceptedMessages?.some(
            ({ change }) => change === 'deleted' || change === 'access-changed',
          ))
      )
        writer.sourceChanged(tx);
      const id = (address: string) => 'r-' + address;
      const merges = new Map<
        string,
        { related: Set<string>; witnesses: string[] }
      >();
      const splits = new Map<
        string,
        { related: Set<string>; witnesses: string[]; destinations: string[] }
      >();
      for (const transfer of changes.transfers ?? []) {
        if (transfer.fullRetirement) {
          const merge = merges.get(transfer.to) ?? {
            related: new Set<string>(),
            witnesses: [],
          };
          merge.related.add(id(transfer.from));
          merge.witnesses.push(transfer.messageId);
          merges.set(transfer.to, merge);
        } else if (
          !changes.retired.has(transfer.from) &&
          !transfer.mergeOrigin
        ) {
          const split = splits.get(transfer.from) ?? {
            related: new Set<string>(),
            witnesses: [],
            destinations: [],
          };
          split.related.add(id(transfer.to));
          split.witnesses.push(transfer.messageId);
          split.destinations.push(id(transfer.to));
          splits.set(transfer.from, split);
        }
      }
      for (const [survivor, group] of merges)
        writer.topology(tx, {
          kind: 'merge',
          survivor: id(survivor),
          related: [...group.related],
          witnesses: group.witnesses,
          destinations: group.witnesses.map(() => id(survivor)),
        });
      for (const [survivor, group] of splits)
        writer.topology(tx, {
          kind: 'split',
          survivor: id(survivor),
          related: [...group.related],
          witnesses: group.witnesses,
          destinations: group.destinations,
        });
      for (const address of new Set([
        ...changes.changed,
        ...changes.retired,
        ...changes.reshaped,
      ])) {
        writer.changed(tx, 'r-' + address, false, false);
      }
    },
    admitNewMessages() {},
    project: () => ({}),
    wakeSource() {},
    seed() {},
  });
  trackPreviewContentChanges(db, viewIds, previewItemCoverage);
  return writer;
}
