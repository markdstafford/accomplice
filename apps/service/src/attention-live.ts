import {
  viewRow as wireViewRow,
  type ItemRef,
  type ViewDirectory,
  type StreamEvent,
} from '@accomplice/contract';
import {
  capabilities,
  savedDefinition,
  savedViews,
  topologyChange,
  viewChange,
  viewGroupsChanged,
  viewIds,
  viewMember,
  viewMemberPage,
  viewMembers,
  viewOwner,
  viewSettled,
} from '@accomplice/views';
import type { ChangeRow, ReadDatabase } from '@accomplice/store';
import { currentConversationBinding } from '@accomplice/conversations';
import {
  authorizedGroups,
  conversationViewReads,
  liveCatalog,
  viewRow,
} from './view-reads.js';
import {
  UnsafeProjection,
  type CheckBudget,
  type LiveProvider,
  type PagedSnapshot,
} from './live/providers.js';

const judgmentChange = 'attention.judgment.changed';
const rowId = /^r-[A-Za-z0-9_-]{43}$/;
const catalog = capabilities(liveCatalog);
const item = (id: string): ItemRef => ({ kind: 'conversation', id });

function viewDirectory(
  db: ReadDatabase,
  check: CheckBudget,
  ports = conversationViewReads(db),
): ViewDirectory {
  if (!viewSettled(db, viewOwner)) throw new UnsafeProjection();
  const saved = savedViews(db, viewOwner);
  return {
    views: viewIds.map((id) => {
      const view = saved.find((row) => row.id === id);
      if (!view?.builtinKey) throw new UnsafeProjection();
      const refs = viewMembers(db, id);
      let unread = 0;
      for (const ref of refs) {
        check();
        if (!ports.visible(ref)) throw new UnsafeProjection();
        if (ref.unread) unread++;
      }
      return {
        key: view.builtinKey,
        definition: savedDefinition(view),
        catalog,
        counts: { total: refs.length, unread },
      };
    }),
  };
}

const snapshotPageSize = 8;

function pagedBrowse(
  db: ReadDatabase,
  viewId: string,
): PagedSnapshot | undefined {
  const binding = currentConversationBinding(db);
  // Custom grouping depends on complete, re-proven group projections. Keep
  // that path unchanged; the common ungrouped All view has a stable ordinal.
  if (
    viewId !== 'local-all' ||
    !binding ||
    !viewMemberPage(db, viewId, -1, 1).length
  )
    return;
  const saved = savedViews(db, viewOwner);
  const directory: ViewDirectory = {
    views: viewIds.map((id) => {
      const view = saved.find((row) => row.id === id);
      if (!view?.builtinKey) throw new UnsafeProjection();
      return {
        key: view.builtinKey,
        definition: savedDefinition(view),
        catalog,
        counts: { total: 0, unread: 0 },
      };
    }),
  };
  const selected = directory.views.find(
    ({ definition }) => definition.id === viewId,
  )?.definition;
  if (
    !selected ||
    selected.group ||
    (selected.filter && !viewSettled(db, viewOwner))
  )
    return;
  const items: string[] = [];
  let index = 0;
  let after = -1;
  return {
    items,
    directory,
    readPage(db, check) {
      const current = currentConversationBinding(db);
      if (
        current?.sourceId !== binding.sourceId ||
        current.viewer !== binding.viewer
      )
        throw new UnsafeProjection();
      const { definition, counts } = directory.views[index]!;
      const page = viewMemberPage(db, definition.id, after, snapshotPageSize);
      const ports = conversationViewReads(db);
      const allVisible = ports.allVisible(page);
      for (const ref of page) {
        check();
        // Retained placements may contain a freshly withdrawn member.
        // Re-prove each row and count only rows authorized at this head.
        if (!allVisible && !ports.visible(ref)) continue;
        counts.total++;
        if (ref.unread) counts.unread++;
        if (definition.id === viewId)
          items.push(
            JSON.stringify(
              wireViewRow.parse(viewRow(ports, definition, ref, ref.unread)),
            ),
          );
      }
      if (page.length === snapshotPageSize) after = page.at(-1)!.ordinal;
      else {
        index++;
        after = -1;
      }
      return index === directory.views.length;
    },
  };
}

/** The conversation provider owns placements and invalidations, even off view. */
export const attentionLive: LiveProvider = {
  kind: 'conversation',
  views: viewIds,
  ready: (db) => viewSettled(db, viewOwner),
  directory: viewDirectory,
  pagedSnapshot: pagedBrowse,
  read(db, check) {
    const ports = conversationViewReads(db);
    const isVisible = (id: string) =>
      ports.visible({ itemKind: 'conversation', itemId: id });
    const definition = (id: string) => {
      const row = savedViews(db, viewOwner).find((row) => row.id === id);
      if (!row) throw new UnsafeProjection();
      return savedDefinition(row);
    };
    let admitted: ViewDirectory | undefined;
    const directory = () => (admitted ??= viewDirectory(db, check, ports));
    const groups = new Map<string, ReturnType<typeof authorizedGroups>>();
    const groupRecords = (id: string) => {
      if (!groups.has(id))
        groups.set(
          id,
          authorizedGroups(db, definition(id), ports, check, () => {
            throw new UnsafeProjection();
          }),
        );
      return groups.get(id);
    };
    const proofs = new Map<number, { refs: ItemRef[]; retired: ItemRef[] }>();
    function structure({ kind, subjectId, data, position }: ChangeRow) {
      if (kind !== topologyChange) return;
      const cached = proofs.get(position);
      if (cached) return cached;
      const { transition, related, witnesses, destinations } = data;
      if (
        !isVisible(subjectId) ||
        (transition !== 'merge' && transition !== 'split') ||
        !Array.isArray(related) ||
        !related.length ||
        !Array.isArray(witnesses) ||
        !witnesses.length ||
        !Array.isArray(destinations) ||
        witnesses.length !== destinations.length
      )
        throw new UnsafeProjection();
      const others = related.map((id) => {
        check();
        if (
          typeof id !== 'string' ||
          !rowId.test(id) ||
          isVisible(id) !== (transition === 'split')
        )
          throw new UnsafeProjection();
        return item(id);
      });
      for (const [i, id] of witnesses.entries()) {
        check();
        const proof = typeof id === 'string' && ports.witness(id);
        if (
          !proof ||
          proof.deleted ||
          proof.missing ||
          destinations[i] !== 'r-' + proof.address
        )
          throw new UnsafeProjection();
      }
      const proof = {
        refs: [item(subjectId), ...others],
        retired: transition === 'merge' ? others : [],
      };
      proofs.set(position, proof);
      return proof;
    }
    return {
      directory,
      view: (viewId) => ({
        groups: () => groupRecords(viewId),
        snapshot: () => {
          const view = definition(viewId);
          return viewMembers(db, viewId).map((ref) => {
            check();
            if (!ports.visible(ref)) throw new UnsafeProjection();
            return viewRow(ports, view, ref, ref.unread);
          });
        },
      }),
      visibility: {
        isVisible,
        denied: () => [],
        withdrawal: ({ subjectId }) =>
          rowId.test(subjectId) ? item(subjectId) : undefined,
        structure,
        project: (change, views) => {
          const { kind, subjectId, data, position } = change;
          const builtIn = viewIds.some((id) => views.has(id));
          const itemRef = item(subjectId);
          if (kind === topologyChange && builtIn) {
            const { view, transition } = data;
            const proof = structure(change);
            if (
              !proof ||
              typeof view !== 'string' ||
              (transition !== 'merge' && transition !== 'split')
            )
              throw new UnsafeProjection();
            const retired = new Set(proof.retired.map((ref) => ref.id));
            const events: Extract<
              StreamEvent,
              { type: 'view-transition' | 'preview-invalidated' }
            >[] = proof.refs.map((ref) => ({
              type: 'preview-invalidated',
              itemRef: ref,
              position,
              ...(retired.has(ref.id) ? { retired: true as const } : {}),
            }));
            if (views.has(view) && viewMember(db, view, subjectId)) {
              const related = proof.refs
                .slice(1)
                .filter(
                  (ref) =>
                    transition === 'merge' || !!viewMember(db, view, ref.id),
                );
              if (related.length)
                events.push({
                  type: 'view-transition',
                  viewId: view,
                  itemRef,
                  position,
                  related,
                  transition,
                });
            }
            return events;
          }
          if (kind === viewGroupsChanged && builtIn) {
            const { view, replacements } = data;
            if (typeof view !== 'string' || !Array.isArray(replacements))
              throw new UnsafeProjection();
            if (!views.has(view)) return [];
            const changed = new Set(replacements);
            const records = groupRecords(view);
            return [
              {
                type: 'view-groups',
                viewId: view,
                position,
                order: records?.map(({ id }) => id) ?? null,
                replacements:
                  records?.filter(({ id }) => changed.has(id)) ?? [],
              },
            ];
          }
          if (kind === viewChange && builtIn) {
            const { view, event, after } = data;
            if (typeof view !== 'string') throw new UnsafeProjection();
            if (event === 'count' || event === 'settings')
              return [
                { type: 'view-directory', directory: directory(), position },
              ];
            if (!views.has(view)) return [];
            const anchor =
              typeof after === 'string' && after !== 'start'
                ? item(after)
                : null;
            const visible = isVisible(subjectId);
            const current = () => viewMember(db, view, subjectId);
            if (event === 'leave' || event === 'opened') {
              return [
                {
                  type: 'view-left',
                  itemRef,
                  viewId: view,
                  position,
                  reason: event === 'opened' ? 'opened' : 'ordinary',
                },
              ];
            }
            if (event === 'move')
              return [
                {
                  type: 'view-moved',
                  itemRef,
                  viewId: view,
                  after: anchor,
                  position,
                },
              ];
            if (event === 'field' || event === 'enter') {
              if (!visible) throw new UnsafeProjection();
              const ref = current();
              if (!ref) {
                if (event === 'enter') throw new UnsafeProjection();
                return [];
              }
              const row = viewRow(ports, definition(view), ref, ref.unread);
              return event === 'field'
                ? [{ type: 'view-row', viewId: view, itemRef, row, position }]
                : [
                    {
                      type: 'view-entered',
                      viewId: view,
                      itemRef,
                      row,
                      after: anchor,
                      position,
                    },
                  ];
            }
            return [];
          }
          if (!rowId.test(subjectId)) return [];
          const events: Extract<
            StreamEvent,
            { type: 'property' | 'preview-invalidated' }
          >[] = [];
          if (kind === judgmentChange)
            events.push({
              type: 'property',
              itemRef,
              position,
              fields: { attentionChanged: true },
            });
          if (builtIn)
            events.push({ type: 'preview-invalidated', itemRef, position });
          return events;
        },
      },
    };
  },
};
