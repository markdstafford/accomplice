import {
  attachViewLabelWrites,
  type NameDiscoverySample,
} from './view-label-writes.js';
import type { Topics } from '@accomplice/topics';
import { conversationLeads } from './conversation-presentation.js';
import { finish } from './display-names.js';
import { previewItemCoverage } from './attention-live.js';
import {
  trackPreviewContentChanges,
  type ApplicationDatabase,
} from '@accomplice/store';
import type { Jobs } from '@accomplice/jobs';
import {
  currentConversationPublication,
  currentConversationAddress,
  currentConversationBinding,
  type Conversations,
} from '@accomplice/conversations';
import type { Participants } from '@accomplice/participants';
import type { CommonRecords } from '@accomplice/sources';
import {
  ViewProjectionWriter,
  topologyChange,
  viewChange,
  viewAccessLost,
  viewGroupsChanged,
  viewFence,
  viewIds,
  savedViews,
  viewMember,
  viewOwner,
} from '@accomplice/views';
import {
  conversationViewReads,
  liveCatalog,
  viewTimeZone,
  visibleConversationRefs,
} from './view-reads.js';

export function attachConversationViews(
  db: ApplicationDatabase,
  jobs: Jobs,
  formation: Conversations,
  records: CommonRecords,
  {
    holdReconcile,
    participants,
    topics,
    measureNames,
  }: {
    holdReconcile?: () => string | undefined;
    participants?: Participants;
    topics?: Topics;
    measureNames?: (sample: NameDiscoverySample) => void;
  } = {},
) {
  const writer = new ViewProjectionWriter(db, jobs, {
    catalog: liveCatalog,
    read: conversationViewReads,
    refs: visibleConversationRefs,
    zone: viewTimeZone,
    publicationPosition: currentConversationPublication,
    ...(holdReconcile && { holdReconcile }),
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
    if (
      change.subjectKind === 'topic' &&
      change.kind !== 'topic.presentation.changed' &&
      (change.kind !== 'topic.edited' || change.withdrawal)
    ) {
      writer.referenceChanged(
        tx,
        'topic',
        change.withdrawal || change.kind === 'topic.access.changed',
      );
      if (change.withdrawal || change.kind === 'topic.access.changed')
        writer.sourceChanged(tx);
    }
    if (
      change.subjectKind === 'source-account' &&
      change.kind === 'property.changed' &&
      change.data.name === 'personalReferenceLabel' &&
      change.withdrawal
    ) {
      writer.sourceChanged(tx);
      topics?.assignmentWordingChanged(tx, true);
    }
    if (
      change.subjectKind === 'participant' &&
      change.withdrawal &&
      (change.kind !== 'property.changed' || change.data.name === 'name')
    ) {
      writer.referenceChanged(tx, 'participant', true);
      writer.sourceChanged(tx);
    }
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
  // A normalized repair can arrive without a source-row edit. It has no
  // ordinary reconciliation record, but can change the chosen excerpt.
  records.onProjectionChange((tx, change) => {
    if (change.kind !== 'message-body') return;
    const binding = currentConversationBinding(tx.db);
    const address =
      binding && currentConversationAddress(tx.db, binding, change.id);
    if (!address || !binding) return;
    const lead = finish(conversationLeads(() => tx.db, binding, [address])).get(
      address,
    );
    if (lead?.id !== change.id) return;
    const id = 'r-' + address;
    for (const view of savedViews(tx.db, viewOwner))
      if (viewMember(tx.db, view.id, id))
        writer.presentationChanged(tx, view.id, id);
    topics?.assignmentWordingChanged(tx, true);
  });
  records.onProjectionChange((tx, change) => {
    if (
      (change.kind === 'place' && change.change === 'deleted') ||
      (change.kind === 'place-access' && !change.visible) ||
      (change.kind === 'account-access' && !change.visible)
    ) {
      writer.sourceChanged(tx);
      topics?.assignmentWordingChanged(tx, true);
    }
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
        // Pure place metadata affects headings and preview references, not
        // row placement. Any actual rule/row change still comes from its owner.
        ...[...changes.changed].filter(
          (address) => !changes.placeMetadataOnly?.has(address),
        ),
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
  attachViewLabelWrites(
    db,
    writer,
    records,
    participants,
    topics,
    measureNames,
  );
  trackPreviewContentChanges(db, viewIds, previewItemCoverage, true);
  return writer;
}
