import {
  shortcutCatalog,
  type ExtendedItemAttention,
  type ItemAttention,
} from '@accomplice/contract';

type Choice = NonNullable<ExtendedItemAttention['activeChoice']>;
type Judgment = Extract<ItemAttention, { state: 'set' | 'stale' }>;
type Filtered = Pick<Judgment, 'attention' | 'headline' | 'why' | 'topAsk'>;
const corrected = (computed: ItemAttention) => computed;

/** Correction pass-through precedes the choice overlay; importance remains full-row. */
export function effective(
  computed: ItemAttention,
  scopeVersion: string,
  lastOpenedAt: number | null,
  choice: Choice | null,
  partial: boolean,
  filtered: Filtered | null,
  breakthroughChoice: Choice | null,
): ExtendedItemAttention {
  const base = corrected(computed);
  const breakthrough = breakthroughChoice !== null;
  const suppressed = choice !== null && !breakthrough;
  // The merged winner stays addressable for undo; the why names the mute
  // that actually let the ask through, even when it lives on another part.
  const reason = breakthroughChoice ?? choice;
  const whyChoice = reason
    ? {
        ...reason,
        effect: breakthrough
          ? ('breakthrough' as const)
          : ('suppressed' as const),
      }
    : null;
  const state = {
    scopeVersion,
    lastOpenedAt,
    activeChoice: choice,
    suppressed,
    breakthrough: breakthrough ? ('muted · asked you' as const) : null,
    partsMarkedEarlier: partial
      ? ('parts marked done or muted earlier' as const)
      : null,
  };
  if (base.state === 'pending')
    return {
      ...base,
      ...state,
      topAsk: breakthrough ? (filtered?.topAsk ?? null) : base.topAsk,
      attention: suppressed ? 'none' : null,
      why: whyChoice ? { choice: whyChoice } : null,
    };
  return {
    ...base,
    ...filtered,
    ...state,
    ...(suppressed && choice
      ? {
          attention: 'none' as const,
          headline: shortcutCatalog[choice.kind].label,
        }
      : {}),
    why: {
      ...(filtered?.why ?? base.why),
      choice: whyChoice,
      importanceMatches: filtered
        ? base.why.matches.filter(
            ({ effect }) =>
              effect.importanceSet !== undefined ||
              effect.importanceRaise !== undefined ||
              effect.importanceShift !== undefined,
          )
        : null,
    },
  };
}

/** The extended explanation has separate bases; the legacy decoder gets
 * exactly its original fields, never an extended payload with extra keys. */
export function legacyWhy({
  matches,
  corrections,
  checking,
  model,
}: NonNullable<
  Extract<ExtendedItemAttention, { state: 'set' | 'stale' }>['why']
>) {
  return { matches, corrections, checking, model };
}

export function legacyAttention(detail: ExtendedItemAttention): ItemAttention {
  const { itemId, topAsk, checking } = detail;
  if (detail.state === 'pending')
    return { itemId, topAsk, state: 'pending', checking: false };
  return {
    itemId,
    topAsk,
    state: detail.state,
    checking,
    attention: detail.attention,
    importance: detail.importance,
    headline: detail.headline,
    why: legacyWhy(detail.why),
  };
}
