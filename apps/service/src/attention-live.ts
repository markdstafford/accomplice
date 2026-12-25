import { chunks, finish } from './display-names.js';
import {
  assertBrowsePlacements,
  currentConversationBinding,
  currentConversationPublication,
} from '@accomplice/conversations';
import {
  type ItemRef,
  type ViewDirectory,
  type StreamEvent,
} from '@accomplice/contract';
import {
  capabilities,
  readViewHandoff,
  readViewLag,
  savedDefinition,
  savedViews,
  topologyChange,
  viewChange,
  viewGroupsChanged,
  viewIds,
  viewMember,
  viewMembers,
  viewOwner,
  viewSettled,
  viewsBuilt,
} from '@accomplice/views';
import type { ChangeRow, ReadDatabase } from '@accomplice/store';
import {
  authorizedGroups,
  authorizedGroupReplacements,
  conversationViewReads,
  liveCatalog,
  viewPresentation,
  viewRows,
} from './view-reads.js';
import {
  UnsafeProjection,
  type CheckBudget,
  type LiveProvider,
} from './live/providers.js';
import { prepareConversationRead } from './view-rest.js';

const judgmentChange = 'attention.judgment.changed';
const rowId = /^r-[A-Za-z0-9_-]{43}$/;
const catalog = capabilities(liveCatalog);
const item = (id: string): ItemRef => ({ kind: 'conversation', id });

/** Log rows that replay an item preview invalidation (or a withdrawal).
 * The writer uses the exact same classification for body-notice coverage. */
export function previewItemCoverage(
  change: Omit<ChangeRow, 'committedAt'>,
): readonly string[] {
  const { subjectId, subjectKind, kind, data } = change;
  if (subjectKind !== 'conversation' || !rowId.test(subjectId)) return [];
  if (change.withdrawal || change.requiresResnapshot) return [subjectId];
  if (kind === viewChange || kind === viewGroupsChanged) return [];
  if (kind === topologyChange)
    return [
      subjectId,
      ...(Array.isArray(data.related)
        ? data.related.filter(
            (id): id is string => typeof id === 'string' && rowId.test(id),
          )
        : []),
    ];
  return [subjectId];
}

function viewDirectory(
  db: ReadDatabase,
  check: CheckBudget,
  ports = conversationViewReads(db),
): ViewDirectory {
  if (!viewSettled(db, viewOwner)) throw new UnsafeProjection();
  const binding = currentConversationBinding(db);
  if (binding) assertBrowsePlacements(db, binding, check);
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

/** The conversation provider owns placements and invalidations, even off view. */
export const attentionLive: LiveProvider = {
  kind: 'conversation',
  views: viewIds,
  ready: (db) => viewSettled(db, viewOwner),
  reconciling: (db) => viewsBuilt(db, viewOwner),
  directory: viewDirectory,
  prepareRest: prepareConversationRead,
  restHandoff: (db) => readViewHandoff(db, currentConversationPublication),
  lag: readViewLag,
  read(db, check) {
    const ports = conversationViewReads(db);
    let placementChecked = false;
    const provePlacements = (first?: string) => {
      if (placementChecked) return;
      const binding = currentConversationBinding(db);
      if (binding) assertBrowsePlacements(db, binding, check, first);
      placementChecked = true;
    };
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
      provePlacements();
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
      provePlacements();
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
    const presentation = viewPresentation(
      () => db,
      currentConversationBinding(db),
    );
    type Staged = NonNullable<ReturnType<typeof viewMember>>;
    const projectedRows = new Map<
      string,
      ReturnType<typeof renderRows>[number]
    >();
    function renderRows(view: string, refs: readonly Staged[]) {
      for (const ref of refs) {
        check();
        if (!ports.visible(ref)) throw new UnsafeProjection();
      }
      return finish(
        viewRows(ports, presentation, definition(view), refs),
        check,
      );
    }
    return {
      directory,
      view: (viewId) => ({
        groups: () => groupRecords(viewId),
        snapshot: () => {
          provePlacements();
          return [...chunks(viewMembers(db, viewId))].flatMap((refs) =>
            renderRows(viewId, refs),
          );
        },
      }),
      visibility: {
        isVisible,
        denied: () => [],
        withdrawal: ({ subjectId }) =>
          rowId.test(subjectId) ? item(subjectId) : undefined,
        structure,
        prepareRows(changes, views) {
          const pending = new Map<string, Map<string, Staged>>();
          for (const change of changes) {
            check();
            const { view, event } = change.data;
            if (
              change.subjectKind !== 'conversation' ||
              change.kind !== viewChange ||
              change.withdrawal ||
              typeof view !== 'string' ||
              !views.has(view) ||
              (event !== 'field' && event !== 'enter')
            )
              continue;
            const id = change.subjectId;
            provePlacements(rowId.test(id) ? id.slice(2) : undefined);
            if (!isVisible(id)) throw new UnsafeProjection();
            const ref = viewMember(db, view, id);
            if (!ref) {
              if (event === 'enter') throw new UnsafeProjection();
              continue;
            }
            const fields = pending.get(view) ?? new Map<string, Staged>();
            fields.set(id, ref);
            pending.set(view, fields);
          }
          for (const [view, refs] of pending)
            for (const chunk of chunks(refs.values()))
              for (const row of renderRows(view, chunk))
                projectedRows.set(view + ':' + row.itemRef.id, row);
        },
        projectGroups(changes, range, views) {
          const batches = new Map<
            string,
            {
              refs: Set<string>;
              groups: Set<string>;
              basis: string;
              property: string;
              full: boolean;
              position: number;
            }
          >();
          const ids = (value: unknown, pattern: RegExp): value is string[] =>
            Array.isArray(value) &&
            value.every((id) => typeof id === 'string' && pattern.test(id)) &&
            new Set(value).size === value.length;
          for (const { data, position, subjectId, viewHints } of changes) {
            check();
            const {
              view,
              replacements,
              affectedRefs,
              headings,
              removed,
              proof,
              property,
              basis,
            } = data;
            if (
              typeof view !== 'string' ||
              view !== subjectId ||
              viewHints?.length !== 1 ||
              viewHints[0] !== view
            )
              throw new UnsafeProjection();
            if (!views.has(view)) continue;
            const group = /^g-[A-Za-z0-9_-]{43}$/;
            if (
              !ids(replacements, group) ||
              !ids(removed, group) ||
              !ids(affectedRefs, rowId) ||
              !ids(headings, group) ||
              headings.some((id) => !replacements.includes(id)) ||
              replacements.some((id) => removed.includes(id)) ||
              typeof property !== 'string' ||
              typeof basis !== 'string' ||
              (proof === 'full'
                ? !!removed.length ||
                  !!affectedRefs.length ||
                  !!headings.length ||
                  property !== 'unscoped'
                : proof !== 'scoped' ||
                  (!affectedRefs.length &&
                    (!headings.length ||
                      headings.length !== replacements.length ||
                      removed.length !== 0)) ||
                  (headings.length > 0 &&
                    liveCatalog.get(property)?.kind !== 'reference') ||
                  (!replacements.length && !removed.length))
            )
              throw new UnsafeProjection();

            const batch = batches.get(view) ?? {
              refs: new Set(),
              groups: new Set(),
              basis,
              property,
              full: false,
              position,
            };
            batch.full ||=
              proof === 'full' ||
              batch.basis !== basis ||
              batch.property !== property;
            batch.position = position;
            for (const id of affectedRefs) batch.refs.add(id);
            for (const id of [...replacements, ...removed])
              batch.groups.add(id);
            batches.set(view, batch);
          }
          for (const { kind, subjectId, data } of range) {
            check();
            if (kind !== viewChange || typeof data.view !== 'string') continue;
            const batch = batches.get(data.view);
            if (!batch) continue;
            if (data.event === 'settings') batch.full = true;
            if (
              ['enter', 'leave', 'opened', 'field'].includes(String(data.event))
            ) {
              if (!rowId.test(subjectId)) throw new UnsafeProjection();
              batch.refs.add(subjectId);
            }
          }
          return [...batches].map(([viewId, batch]) => {
            provePlacements();
            directory();
            const view = definition(viewId);
            if (!batch.full && view.group !== batch.property)
              throw new UnsafeProjection();
            const records = batch.full ? groupRecords(viewId) : undefined;
            const result = batch.full
              ? {
                  order: records?.map(({ id }) => id) ?? null,
                  replacements: records ?? [],
                }
              : authorizedGroupReplacements(
                  db,
                  view,
                  ports,
                  batch,
                  check,
                  () => {
                    throw new UnsafeProjection();
                  },
                );
            return {
              type: 'view-groups' as const,
              viewId,
              position: batch.position,
              ...result,
            };
          });
        },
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
          if (kind === viewChange && builtIn) {
            const { view, event, after } = data;
            if (typeof view !== 'string') throw new UnsafeProjection();
            if (event === 'count' || event === 'settings')
              return [
                { type: 'view-directory', directory: directory(), position },
              ];
            if (!views.has(view) || event === 'settled') return [];
            // Reject a batch about a known stale row by key before doing the
            // conservative check of the directory's other join candidates.
            provePlacements(
              rowId.test(subjectId) ? subjectId.slice(2) : undefined,
            );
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
              const row = projectedRows.get(view + ':' + subjectId);
              if (!row) throw new UnsafeProjection();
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
          if (builtIn && previewItemCoverage(change).length)
            events.push({ type: 'preview-invalidated', itemRef, position });
          return events;
        },
      },
    };
  },
};
