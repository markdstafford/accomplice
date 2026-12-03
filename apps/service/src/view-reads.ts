import { readViewAttention } from '@accomplice/attention';
import {
  currentConversationBinding,
  currentConversationMessage,
  currentConversationMessages,
  firstCurrentConversationMessage,
  currentConversationPage,
  currentConversationPlace,
  currentConversationRow,
  hasCurrentConversationMessage,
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
import type { ReadDatabase } from '@accomplice/store';
import { viewProperty, type ViewDefinition } from '@accomplice/contract';
import { z } from 'zod';
import {
  conversationCatalog,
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
export function conversationViewReads(db: ReadDatabase) {
  const binding = currentConversationBinding(db);
  const visible = ({ itemKind, itemId }: ItemRef) =>
    itemKind === 'conversation' &&
    validRow.test(itemId) &&
    !!binding &&
    !!currentConversationRow(db, binding, itemId.slice(2)) &&
    hasCurrentConversationMessage(db, binding, itemId.slice(2));
  const messages = (itemId: string) =>
    binding
      ? currentConversationMessages(db, binding, itemId.slice(2)).filter(
          (m) => !m.deleted && !m.missing,
        )
      : [];
  const place = (id: string) =>
    binding ? currentConversationPlace(db, binding, id) : undefined;
  const read = ({ itemKind, itemId }: ItemRef) => {
    // Membership rows also carry their view, ordinal and unread flag. The
    // Properties reader accepts a strict item identity, not a placement.
    const ref = { itemKind, itemId };
    const attention = binding && readViewAttention(db, binding, ref.itemId);
    const detail = attention?.detail;
    const cache = new Map<string, ViewValue>();
    const value = (name: string): ViewValue => {
      const hit = cache.get(name);
      if (hit) return hit;
      const v = resolve(name);
      cache.set(name, v);
      return v;
    };
    const resolve = (name: string): ViewValue => {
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
        default: {
          const def = stored.get(name);
          return def
            ? readStoredProperty(db, ref, def, visibility, true)
            : pending();
        }
      }
    };
    return {
      ref,
      detail,
      value,
      suppressed: detail?.suppressed ?? false,
      choice: detail?.activeChoice?.kind ?? null,
    };
  };
  const first = (id: string) =>
    binding
      ? firstCurrentConversationMessage(db, binding, id.slice(2))
      : undefined;
  const witness = (id: string) =>
    binding && currentConversationMessage(db, binding, id);
  return { visible, read, messages, place, first, witness };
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
  return names
    .map((property) => {
      const v = value(property);
      return v.state === 'pending'
        ? { property, state: v.state }
        : v.state === 'empty'
          ? { property, state: v.state, stale: v.stale }
          : {
              property,
              state: v.state,
              stale: v.stale,
              value: z.json().parse(v.value),
            };
    })
    .map((property) => viewProperty.parse(property));
}
export function titleFor(
  ports: ReturnType<typeof conversationViewReads>,
  itemId: string,
  value: (name: string) => ViewValue,
) {
  const title = value('title');
  if (title.state === 'set' && typeof title.value === 'string')
    return title.value;
  const text = ports.first(itemId)?.text?.trim();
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
