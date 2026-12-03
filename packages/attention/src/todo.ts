import type { AttentionTodo, ItemAttention } from '@accomplice/contract';

export function todoMember(
  detail: ItemAttention,
  oldestAskSince: number | null,
): AttentionTodo['items'][number] | undefined {
  if (detail.state === 'pending' || detail.attention !== 'input') return;
  const { itemId, state, importance, headline, checking, topAsk } = detail;
  return {
    itemId,
    state,
    attention: 'input',
    importance,
    headline,
    checking,
    topAsk,
    oldestAskSince,
  };
}
