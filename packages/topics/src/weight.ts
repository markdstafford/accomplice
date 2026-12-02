import type {
  TopicLabel,
  TopicStatus,
  TopicWeight,
} from '@accomplice/contract';

export function computedWeight(
  status: TopicStatus,
  relationship: readonly TopicLabel[],
): TopicWeight {
  if (status === 'archived') return 'low';
  if (relationship.includes('owner'))
    return status === 'active' ? 'high' : 'medium';
  if (relationship.includes('contributor')) return 'medium';
  return status === 'active' && relationship.includes('following')
    ? 'medium'
    : 'low';
}

export function weights(
  status: TopicStatus,
  relationship: readonly TopicLabel[],
  weightOverride: TopicWeight | null,
) {
  const computed = computedWeight(status, relationship);
  return {
    computedWeight: computed,
    effectiveWeight: weightOverride ?? computed,
    weightOverride,
  };
}
