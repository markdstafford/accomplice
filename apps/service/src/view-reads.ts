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
  type ItemRef,
  type PropertyDefinition,
} from '@accomplice/properties';
import { lifecycleRuleProperties } from '@accomplice/lifecycle';
import { conversationTopicProperty, topicMaterial } from '@accomplice/topics';
import { participantViewMaterial } from '@accomplice/participants';
import { readConfiguration, type ReadDatabase } from '@accomplice/store';
import { viewProperty, type ViewDefinition } from '@accomplice/contract';
import {
  conversationCatalog,
  groupItems,
  groupedPlacements,
  viewMembers,
  hasActivitySinceOpened,
  known,
  pending,
  type ViewValue,
} from '@accomplice/views';

const validRow = /^r-[A-Za-z0-9_-]{43}$/;
const definitions = [
  ...conversationGeneratedProperties,
  ...conversationRuleProperties,
  ...lifecycleRuleProperties,
  conversationTopicProperty,
].map(normalizePropertyDefinition);
const stored = new Map<string, PropertyDefinition>(
  definitions.map((d) => [d.name, d]),
);
export const liveCatalog = conversationCatalog((name) => stored.get(name));
const visibility = ({ itemId, itemKind }: ItemRef) => {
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

const referenceNames = new Map(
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
  const allVisible = (refs: readonly ItemRef[]) => {
    if (!refs.length) return true;
    if (!lookups) return false;
    const addresses: string[] = [];
    for (const { itemKind, itemId } of refs) {
      if (itemKind !== 'conversation' || !validRow.test(itemId)) return false;
      const permitted = visibilityCache.get(itemId);
      if (permitted === false) return false;
      if (permitted === undefined) addresses.push(itemId.slice(2));
    }
    if (!lookups.allVisible(addresses)) return false;
    for (const address of addresses) visibilityCache.set('r-' + address, true);
    return true;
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
      const def = stored.get(name);
      if (def) return readStoredProperty(db, ref, def, visibility, true);
      const attention = getAttention();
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
  const firstText = (id: string) => lookups?.firstText(id.slice(2));
  const witness = (id: string) =>
    binding && currentConversationMessage(db, binding, id);
  const referenceName = (ref: ItemRef) => {
    if (!binding) return;
    if (ref.itemKind === 'source-place')
      return (
        currentConversationPlace(db, binding, ref.itemId, 'opaque')?.name ??
        undefined
      );
    const def = referenceNames.get(ref.itemKind);
    const result = def && readStoredProperty(db, ref, def, visibility, true);
    if (result?.state === 'set' && typeof result.value === 'string')
      return result.value;
    return;
  };
  return {
    visible,
    allVisible,
    accessUnavailable,
    read,
    messages,
    place,
    firstText,
    witness,
    referenceName,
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
export function viewProperties(
  names: readonly string[],
  value: (property: string) => ViewValue,
) {
  return names.map((property) => {
    const v = value(property);
    return viewProperty.parse(
      v.state === 'pending'
        ? { property, state: v.state }
        : v.state === 'empty'
          ? { property, state: v.state, stale: v.stale }
          : {
              property,
              state: v.state,
              stale: v.stale,
              value: v.value,
            },
    );
  });
}
export function titleFor(
  ports: ReturnType<typeof conversationViewReads>,
  itemId: string,
  value: (name: string) => ViewValue,
) {
  const title = value('title');
  if (title.state === 'set' && typeof title.value === 'string')
    return title.value;
  const text = ports.firstText(itemId)?.trim();
  return text ? text.replace(/\s+/g, ' ').slice(0, 100) : 'Conversation';
}
export function viewRow(
  ports: ReturnType<typeof conversationViewReads>,
  definition: ViewDefinition,
  ref: ItemRef,
  unread: boolean,
) {
  const { value, detail } = ports.read(ref);
  const title = titleFor(ports, ref.itemId, value);
  const state = value('state');
  return {
    itemRef: { kind: ref.itemKind, id: ref.itemId },
    occurrenceId: ref.itemId,
    unread,
    properties: viewProperties(definition.rowProperties, value),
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
