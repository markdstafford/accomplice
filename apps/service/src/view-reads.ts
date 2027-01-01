import {
  chunks,
  displayLabels,
  displayNames,
  finish,
  safeDisplayName,
} from './display-names.js';
import {
  conversationLeads,
  conversationPresentation,
  generatedWording,
  namedPropertyKinds,
  propertyRefs,
  summaryFallback,
  type Lead,
} from './conversation-presentation.js';
import { readSlackSource } from '@accomplice/sources';
import { readViewAttention } from '@accomplice/attention';
import {
  currentConversationBinding,
  currentConversationMessage,
  currentConversationMessages,
  currentConversationPage,
  currentConversationPlace,
  currentConversationViewLookups,
  rowMaterial,
  conversationGeneratedProperties,
  conversationRuleProperties,
} from '@accomplice/conversations';
import {
  normalizePropertyDefinition,
  readStoredProperty,
  readStoredProperties,
  type ItemRef,
  type PropertyDefinition,
} from '@accomplice/properties';
import { lifecycleRuleProperties } from '@accomplice/lifecycle';
import {
  conversationTopicProperty,
  topicMaterial,
  viewTopicAssignments,
  viewTopicNames,
} from '@accomplice/topics';
import {
  participantDisplayBasis,
  participantViewMaterial,
} from '@accomplice/participants';
import { readConfiguration, type ReadDatabase } from '@accomplice/store';
import { viewProperty, type ViewDefinition } from '@accomplice/contract';
import {
  conversationCatalog,
  groupId,
  groupItems,
  groupingBasis,
  viewBuckets,
  viewMember,
  groupedPlacements,
  scopedGroupedPlacements,
  viewMembers,
  hasActivitySinceOpened,
  known,
  pending,
  type ViewValue,
} from '@accomplice/views';

export const validRow = /^r-[A-Za-z0-9_-]{43}$/;
const definitions = [
  ...conversationGeneratedProperties,
  ...conversationRuleProperties,
  ...lifecycleRuleProperties,
  conversationTopicProperty,
].map(normalizePropertyDefinition);
export const storedViewProperties = new Map<string, PropertyDefinition>(
  definitions.map((d) => [d.name, d]),
);
export const liveCatalog = conversationCatalog((name) =>
  storedViewProperties.get(name),
);
export const viewMaterial = ({ itemId, itemKind }: ItemRef) => {
  switch (itemKind) {
    case 'conversation':
      return rowMaterial(itemId);
    case 'participant':
      return participantViewMaterial(itemId);
    case 'topic':
      return topicMaterial(itemId);
    default:
      return itemKind + ':' + itemId;
  }
};
export const viewTimeZone = (db: ReadDatabase) => {
  const value = readConfiguration(db, 'ui', 'timeZone')?.value;
  return typeof value === 'string' ? value : 'UTC';
};

export const viewReferenceNames = new Map(
  ['participant', 'topic'].map((itemKind) => [
    itemKind,
    normalizePropertyDefinition({
      itemKind,
      name: 'name',
      kind: 'text',
      origin: itemKind === 'topic' ? 'user' : 'source',
      scope: itemKind === 'topic' ? 'personal' : 'shared',
    }),
  ]),
);
export function attentionViewValue(
  name: string,
  attention: ReturnType<typeof readViewAttention>,
  value: (name: string) => ViewValue,
): ViewValue {
  const detail = attention?.detail;
  switch (name) {
    case 'hasActivitySinceOpened':
      return hasActivitySinceOpened(
        value('lastQualifyingActivityAt'),
        detail ? known(detail.lastOpenedAt) : pending(),
      );
    case 'waitedSince':
      return !attention || !attention.current
        ? pending()
        : attention.oldestAskSince !== null
          ? known(attention.oldestAskSince)
          : value('lastActivityAt');
    case 'activeChoice':
      return detail ? known(detail.activeChoice?.kind ?? null) : pending();
    case 'attention':
      return attention?.current && detail?.attention != null
        ? known(detail.attention, detail.state === 'stale')
        : pending();
    case 'importance':
      return attention?.current && detail && detail.state !== 'pending'
        ? known(detail.importance, detail.state === 'stale')
        : pending();
    case 'whyHeadline':
      return attention?.current && detail && detail.state !== 'pending'
        ? known(detail.headline, detail.state === 'stale')
        : pending();
    case 'topAsk':
      return attention?.current
        ? known(detail?.topAsk?.text ?? null)
        : pending();
    case 'breakthrough':
      return detail
        ? known(detail.breakthrough ?? detail.partsMarkedEarlier)
        : pending();
    default:
      return pending();
  }
}
function referenceName(
  db: ReadDatabase,
  binding: ReturnType<typeof currentConversationBinding>,
  ref: ItemRef,
) {
  if (!binding) return;
  if (ref.itemKind === 'source-place') {
    const names = displayNames(() => db, binding);
    finish(names.loadPlaces([ref.itemId], 'opaque'));
    return names.places.get(ref.itemId)?.name;
  }
  if (ref.itemKind === 'topic')
    return safeDisplayName(viewTopicNames(db, [ref.itemId])[0]?.name);
  const def = viewReferenceNames.get(ref.itemKind);
  const result = def && readStoredProperty(db, ref, def, viewMaterial, true);
  if (result?.state === 'set' && typeof result.value === 'string')
    return result.value;
  return;
}
export function authorizedReferenceName(db: ReadDatabase, ref: ItemRef) {
  return referenceName(db, currentConversationBinding(db), ref);
}
export function conversationViewReads(db: ReadDatabase) {
  const binding = currentConversationBinding(db);
  const lookups = binding && currentConversationViewLookups(db, binding);
  const visibilityCache = new Map<string, boolean>();
  const visible = ({ itemKind, itemId }: ItemRef) => {
    if (itemKind !== 'conversation' || !validRow.test(itemId) || !lookups)
      return false;
    const cached = visibilityCache.get(itemId);
    if (cached !== undefined) return cached;
    const permitted = lookups.visible(itemId.slice(2));
    visibilityCache.set(itemId, permitted);
    return permitted;
  };
  const accessUnavailable = (ref: ItemRef) => {
    if (visible(ref)) return false;
    const source = readSlackSource(db);
    return source?.status !== 'connected' || !source.health.accessIssue;
  };
  const messages = (itemId: string) =>
    binding
      ? currentConversationMessages(db, binding, itemId.slice(2)).filter(
          (m) => !m.deleted && !m.missing,
        )
      : [];
  const place = (id: string) =>
    binding ? currentConversationPlace(db, binding, id) : undefined;
  const readRow = ({ itemKind, itemId }: ItemRef) => {
    // Membership rows also carry their view, ordinal and unread flag. The
    // Properties reader accepts a strict item identity, not a placement.
    const ref = { itemKind, itemId };
    let loaded = false;
    let cachedAttention: ReturnType<typeof readViewAttention>;
    const getAttention = () => {
      if (!loaded && binding)
        cachedAttention = readViewAttention(db, binding, ref.itemId);
      loaded = true;
      return cachedAttention;
    };
    const cache = new Map<string, ViewValue>();
    const value = (name: string): ViewValue => {
      const hit = cache.get(name);
      if (hit) return hit;
      const v = resolve(name);
      cache.set(name, v);
      return v;
    };
    const resolve = (name: string): ViewValue => {
      const def = storedViewProperties.get(name);
      if (def) return readStoredProperty(db, ref, def, viewMaterial, true);
      return attentionViewValue(name, getAttention(), value);
    };
    return {
      ref,
      get detail() {
        return getAttention()?.detail;
      },
      value,
      get suppressed() {
        return getAttention()?.detail?.suppressed ?? false;
      },
      get choice() {
        return getAttention()?.detail?.activeChoice?.kind ?? null;
      },
    };
  };
  const cache = new Map<string, ReturnType<typeof readRow>>();
  const read = (item: ItemRef) => {
    const id = item.itemKind + ':' + item.itemId;
    const found = cache.get(id) ?? readRow(item);
    cache.set(id, found);
    return found;
  };
  const witness = (id: string) =>
    binding && currentConversationMessage(db, binding, id);
  return {
    binding,
    visible,
    accessUnavailable,
    read,
    messages,
    place,
    witness,
    referenceName: (ref: ItemRef) => referenceName(db, binding, ref),
  };
}
/**
 * Re-prove the saved placements under the current publication read. A rename
 * can change label/order; an inaccessible proof must never reuse a stale name.
 */
export function authorizedGroups(
  db: ReadDatabase,
  view: ViewDefinition,
  ports: ReturnType<typeof conversationViewReads>,
  check: () => void,
  unsafe: () => never,
) {
  if (!view.group) return;
  const items = function* () {
    for (const ref of viewMembers(db, view.id)) {
      check();
      if (!ports.visible(ref)) unsafe();
      yield ports.read(ref);
    }
  };
  const stored = groupedPlacements(db, view.id);
  const groups = groupItems({
    catalog: liveCatalog,
    property: view.group,
    itemKind: view.itemKind,
    items: items(),
    now: Date.now(),
    zone: viewTimeZone(db),
    referenceName: ports.referenceName,
    hideEmpty: view.hideEmptyGroups ?? true,
    check,
  });
  if (
    JSON.stringify(stored) !==
    JSON.stringify(groups.map(({ id, items }) => ({ id, items })))
  )
    unsafe();
  return groups.map(({ id, label, items }) => ({
    id,
    label,
    count: items.length,
    items: items.map(({ itemKind: kind, itemId: id }) => ({ kind, id })),
  }));
}
/** Reprove changed group inputs and bounded heading witnesses before using
 * committed occurrences from the already-admitted replay base. */
export function authorizedGroupReplacements(
  db: ReadDatabase,
  view: ViewDefinition,
  ports: ReturnType<typeof conversationViewReads>,
  input: {
    groups: ReadonlySet<string>;
    refs: ReadonlySet<string>;
    basis: string;
  },
  check: () => void,
  unsafe: () => never,
) {
  const property = view.group;
  const def = property && liveCatalog.get(property);
  if (!property || !def) return unsafe();
  const now = Date.now();
  const zone = viewTimeZone(db);
  if (groupingBasis(def, now, zone) !== input.basis) return unsafe();

  const placements = scopedGroupedPlacements(
    db,
    view.id,
    input.groups,
    check,
    unsafe,
  );
  const ordinals = new Map(placements.map(({ id }, i) => [id, i]));
  const checked = new Set<string>();
  const permit = (ref: ItemRef) => {
    check();
    if (!checked.has(ref.itemId)) {
      if (!ports.visible(ref)) return unsafe();
      checked.add(ref.itemId);
    }
  };
  const current = new Map<string, Set<string>>();
  for (const { itemId, groupId } of viewBuckets(db, view.id, [...input.refs])) {
    check();
    if (!ordinals.has(groupId)) return unsafe();
    const ids = current.get(itemId) ?? new Set<string>();
    ids.add(groupId);
    current.set(itemId, ids);
  }
  const changed = [...input.refs].flatMap((itemId) => {
    check();
    if (!viewMember(db, view.id, itemId)) {
      if (current.has(itemId)) return unsafe();
      return [];
    }
    const ref = { itemKind: 'conversation', itemId };
    permit(ref);
    return [ref];
  });
  const stored = storedViewProperties.get(property);
  const values =
    stored && changed.length
      ? readStoredProperties(db, changed, stored, viewMaterial, true)
      : undefined;
  const read = (refs: readonly ItemRef[], batch = false) =>
    groupItems({
      catalog: liveCatalog,
      property,
      itemKind: view.itemKind,
      items: refs.map((ref) => {
        const item = ports.read(ref);
        if (!batch || !values) return item;
        return {
          ref,
          suppressed: false,
          choice: null,
          value: () => values.get(ref.itemId)?.effective ?? unsafe(),
        };
      }),
      now,
      zone,
      hideEmpty: false,
      referenceName: ports.referenceName,
      check,
    });
  const derived = read(changed, true);
  const labels = new Map(derived.map(({ id, label }) => [id, label]));
  const expected = new Map<string, Set<string>>();
  for (const group of derived) {
    check();
    for (const { itemId } of group.items) {
      const ids = expected.get(itemId) ?? new Set<string>();
      ids.add(group.id);
      expected.set(itemId, ids);
    }
  }
  for (const { itemId } of changed) {
    check();
    const stored = current.get(itemId);
    const wanted = expected.get(itemId);
    if (
      !stored ||
      !wanted ||
      stored.size !== wanted.size ||
      [...wanted].some((id) => !stored.has(id))
    )
      return unsafe();
  }

  labels.set(groupId(property, ['empty']), 'Empty');
  labels.set(groupId(property, ['pending']), 'Not yet known');
  const replacements = placements.flatMap(({ id, items }) => {
    if (!input.groups.has(id)) return [];
    let label = labels.get(id);
    if (!label && items.length) {
      const anchor = items[0];
      if (anchor == null) return unsafe();
      const ref = { itemKind: 'conversation', itemId: anchor };
      permit(ref);
      label = read([ref]).find((bucket) => bucket.id === id)?.label;
    }
    if (!label) return unsafe();
    return [
      {
        id,
        label,
        count: items.length,
        items: items.map((id) =>
          id === null ? unsafe() : { kind: 'conversation', id },
        ),
      },
    ];
  });
  return { order: placements.map(({ id }) => id), replacements };
}

export function* visibleConversationRefs(db: ReadDatabase) {
  const binding = currentConversationBinding(db);
  if (!binding) return;
  let after = '';
  for (;;) {
    const rows = currentConversationPage(db, binding, after, 128);
    if (!rows.length) return;
    for (const row of rows)
      yield { itemKind: 'conversation', itemId: 'r-' + row.address };
    after = rows[rows.length - 1]!.address;
  }
}
export type PropertyDisplay = {
  displayLabels?: NonNullable<ReturnType<typeof displayLabels>>;
  fallbackText?: string;
};

type DisplayedValue = ViewValue | { state: 'set'; stale: boolean; value: null };

export function propertyRecord(
  property: string,
  v: DisplayedValue,
  display?: PropertyDisplay,
) {
  return v.state === 'pending'
    ? {
        property,
        state: v.state,
        ...(display?.fallbackText && { fallbackText: display.fallbackText }),
      }
    : v.state === 'empty'
      ? {
          property,
          state: v.state,
          stale: v.stale,
          ...(display?.fallbackText && { fallbackText: display.fallbackText }),
        }
      : {
          property,
          state: v.state,
          stale: v.stale,
          value: v.value,
          ...display,
        };
}

export function propertyDisplayNames(
  db: () => ReadDatabase,
  binding: NonNullable<ReturnType<typeof currentConversationBinding>>,
  names: ReturnType<typeof displayNames>,
) {
  const resolved = new Map<string, string | undefined>();
  const key = (ref: ItemRef) => ref.itemKind + ':' + ref.itemId;
  return {
    *load(refs: readonly ItemRef[]) {
      for (const kind of ['source-place', 'participant', 'topic']) {
        const pending = new Map(
          refs
            .filter((ref) => ref.itemKind === kind && !resolved.has(key(ref)))
            .map((ref) => [ref.itemId, ref]),
        );
        for (const batch of chunks(pending.values())) {
          if (kind === 'source-place') {
            yield* names.loadPlaces(
              batch.map((r) => r.itemId),
              'opaque',
            );
            for (const ref of batch)
              resolved.set(key(ref), names.places.get(ref.itemId)?.name);
          } else if (kind === 'topic') {
            const topics = new Map(
              viewTopicNames(
                db(),
                batch.map((ref) => ref.itemId),
              ).map(({ id, name }) => [id, name]),
            );
            for (const ref of batch)
              resolved.set(key(ref), safeDisplayName(topics.get(ref.itemId)));
          } else {
            const values = readStoredProperties(
              db(),
              batch,
              viewReferenceNames.get(kind)!,
              viewMaterial,
              true,
            );
            yield;
            const admitted = batch.filter(
              (ref) => values.get(ref.itemId)?.effective.state === 'set',
            );
            if (kind === 'participant' && admitted.length) {
              const bases = participantDisplayBasis(
                db(),
                binding.sourceId,
                binding.viewer,
                admitted.map((ref) => ref.itemId),
              );
              yield;
              yield* names.accounts(
                bases.flatMap((basis) =>
                  !basis.self && basis.account ? [basis.account] : [],
                ),
                'opaque',
              );
              for (const basis of bases) {
                const value = values.get(basis.id)?.effective;
                const checkedName =
                  value?.state === 'set' && typeof value.value === 'string'
                    ? value.value
                    : undefined;
                const explicit =
                  value?.provenance?.origin === 'user'
                    ? checkedName
                    : undefined;
                resolved.set(
                  'participant:' + basis.id,
                  !basis.self
                    ? (safeDisplayName(explicit) ??
                        (basis.account
                          ? names.opaque.get(basis.account)?.label
                          : undefined))
                    : undefined,
                );
              }
            }
            for (const ref of batch)
              if (!resolved.has(key(ref))) resolved.set(key(ref), undefined);
          }
          yield;
        }
      }
    },
    get: (ref: ItemRef) => resolved.get(key(ref)),
  };
}

export function viewPresentation(
  db: () => ReadDatabase,
  binding: ReturnType<typeof currentConversationBinding>,
) {
  const presenter = binding && conversationPresentation(db, binding);
  const labels =
    binding && presenter && propertyDisplayNames(db, binding, presenter.names);
  type Candidate = {
    ref: ItemRef;
    value(property: string): ViewValue;
    lead?: Lead;
    reconstructed?: boolean;
    // An exact preview owns its title projection. Null requests the excerpt.
    previewTitle?: string | null;
  };
  type Staged = {
    lead: Lead;
    values: ReadonlyMap<string, ViewValue>;
    generated?: string;
  };
  function* prepareLeads(addresses: readonly string[]) {
    return binding
      ? yield* conversationLeads(db, binding, addresses)
      : new Map<string, Lead>();
  }
  function* stage(candidates: readonly Candidate[], names: readonly string[]) {
    const found = yield* prepareLeads(
      candidates
        .filter(({ lead }) => lead === undefined)
        .map(({ ref }) => ref.itemId.slice(2)),
    );
    const topics =
      binding &&
      names.includes('topics') &&
      candidates.some(({ previewTitle }) => previewTitle === undefined)
        ? viewTopicAssignments(
            db(),
            { ...binding, workspaceId: binding.workspaceId ?? '' },
            candidates
              .filter(({ reconstructed }) => !reconstructed)
              .map(({ ref }) => ref.itemId.slice(2)),
          )
        : undefined;
    if (topics) yield;
    const staged: Staged[] = [];
    const refs: ItemRef[] = [];
    const excerpts: Lead[] = [];
    for (const candidate of candidates) {
      const { ref, value } = candidate;
      const lead = candidate.lead ?? found.get(ref.itemId.slice(2)) ?? {};
      const generated =
        candidate.previewTitle === undefined
          ? yield* generatedWording(value('title'))
          : (candidate.previewTitle ?? undefined);
      const values = new Map<string, ViewValue>();
      for (const name of names) {
        const assigned =
          name === 'topics' ? topics?.get(ref.itemId.slice(2)) : undefined;
        const slot = assigned?.length ? known(assigned) : value(name);
        values.set(name, slot);
        for (const ref of propertyRefs(name, slot)) refs.push(ref);
        yield;
      }
      staged.push({ lead, values, ...(generated && { generated }) });
      if (!generated || values.has('summary')) excerpts.push(lead);
      yield;
    }
    yield* (
      presenter?.load(
        staged.map(({ lead }) => lead),
        false,
      ) ?? []
    );
    yield* presenter?.load(excerpts) ?? [];
    yield* labels?.load(refs) ?? [];
    return staged;
  }
  function* wording({ lead, values, generated }: Staged, preview = false) {
    const excerpt = presenter?.excerpt(lead);
    const title = generated ?? excerpt?.title ?? 'Conversation';
    const dm = presenter?.dm(lead);
    const placeLabel =
      dm &&
      !propertyRefs('places', values.get('places') ?? pending())
        .filter((ref) => labels?.get(ref))
        .slice(0, 2)
        .some(({ itemId }) => itemId === dm.key)
        ? dm.name
        : undefined;
    const properties = new Map<
      string,
      { value: DisplayedValue; display?: PropertyDisplay }
    >();
    for (const [name, value] of values) {
      if (name === 'title') {
        properties.set(name, {
          value:
            value.state === 'set'
              ? { ...value, value: generated ?? null }
              : value,
        });
      } else if (name === 'summary') {
        const text = yield* generatedWording(value);
        const fallbackText = !text && summaryFallback(excerpt, title);
        properties.set(name, {
          value:
            value.state === 'set' ? { ...value, value: text ?? null } : value,
          ...(fallbackText && { display: { fallbackText } }),
        });
      } else {
        const refs = propertyRefs(name, value);
        const distinct = preview
          ? [...new Map(refs.map((ref) => [ref.itemId, ref])).values()]
          : refs;
        const names = displayLabels(distinct.map((ref) => labels?.get(ref)));
        if (preview && namedPropertyKinds.has(name)) {
          if (value.state === 'set' && names)
            properties.set(name, {
              value: { state: 'set', value: null, stale: value.stale },
              display: { displayLabels: names },
            });
          continue;
        }
        properties.set(name, {
          value,
          ...(names && { display: { displayLabels: names } }),
        });
      }
    }
    return { title, placeLabel, properties };
  }
  return { presenter, labels, stage, wording, prepareLeads };
}
export function viewRowFields(
  definition: ViewDefinition,
  ref: ItemRef,
  unread: boolean,
  title: string,
  state: ViewValue,
  detail:
    NonNullable<ReturnType<typeof readViewAttention>>['detail'] | undefined,
  placeLabel?: string,
) {
  return {
    itemRef: { kind: ref.itemKind, id: ref.itemId },
    occurrenceId: ref.itemId,
    unread,
    ...(detail
      ? {
          action: {
            scopeVersion: detail.scopeVersion,
            activeChoice: detail.activeChoice,
            checking: detail.checking,
          },
        }
      : {}),
    fields: {
      title,
      ...(placeLabel && { placeLabel }),
      ...(detail?.checking
        ? { state: 'you replied · checking' }
        : definition.rowProperties.includes('state') &&
            state.state === 'set' &&
            typeof state.value === 'string'
          ? { state: state.value }
          : {}),
    },
  };
}
export function* viewRows(
  ports: ReturnType<typeof conversationViewReads>,
  presentation: ReturnType<typeof viewPresentation>,
  definition: ViewDefinition,
  refs: readonly (ItemRef & { unread: boolean })[],
) {
  const candidates = refs.map((ref) => ({
    ref,
    row: ports.read(ref),
    value: ports.read(ref).value,
  }));
  const staged = yield* presentation.stage(
    candidates,
    definition.rowProperties,
  );
  const rows = [];
  for (const [i, { ref, value, row }] of candidates.entries()) {
    const shown = yield* presentation.wording(staged[i]!);
    rows.push({
      ...viewRowFields(
        definition,
        ref,
        refs[i]!.unread,
        shown.title,
        value('state'),
        row.detail,
        shown.placeLabel,
      ),
      properties: [...shown.properties].map(([name, { value, display }]) =>
        viewProperty.parse(propertyRecord(name, value, display)),
      ),
    });
    yield;
  }
  return rows;
}
