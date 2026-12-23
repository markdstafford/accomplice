import {
  attentionImportance,
  attentionValue,
  type AttentionEvidence,
  type AttentionMatch,
  type AttentionPolicy,
} from '@accomplice/contract';

export interface Occurrence {
  ruleId: string;
  askId: string | null;
  evidence: readonly AttentionEvidence[];
}
type EffectKey = keyof AttentionMatch['effect'];
const raises = ['attentionSet', 'attentionRaise'] as const;
const bases = ['importanceSet', 'importanceRaise'] as const;
const av = attentionValue.options;
const iv = attentionImportance.options;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export function evidenceKey(entry: AttentionEvidence) {
  return JSON.stringify(
    Object.entries(entry).sort(([a], [b]) => compare(a, b)),
  );
}
function canonicalEvidence(evidence: readonly AttentionEvidence[]) {
  const entries = new Map(evidence.map((entry) => [evidenceKey(entry), entry]));
  return [...entries]
    .sort(([a], [b]) => compare(a, b))
    .map(([, entry]) => entry);
}

export function combine(
  policy: AttentionPolicy,
  occurrences: readonly Occurrence[],
) {
  const positions = new Map(
    policy.rules.map((rule, position) => [rule.id, { rule, position }]),
  );
  const position = (id: string) => positions.get(id)!.position;
  const canonical = (a: AttentionMatch, b: AttentionMatch) =>
    position(a.ruleId) - position(b.ruleId) ||
    compare(a.askId ?? '', b.askId ?? '');
  const seen = new Set<string>();
  const matches = occurrences
    .map(({ ruleId, askId, evidence }): AttentionMatch => {
      const entry = positions.get(ruleId);
      const key = JSON.stringify([ruleId, askId]);
      if (
        !entry ||
        (entry.rule.scope === 'ask') !== (askId !== null) ||
        seen.has(key)
      )
        throw new TypeError('Invalid policy occurrence');
      seen.add(key);
      const { name, scope, effect } = entry.rule;
      const outcomes: AttentionMatch['outcomes'] = {};
      for (const field of Object.keys(effect) as EffectKey[]) {
        if (effect[field] !== undefined) outcomes[field] = 'overridden';
      }
      return {
        ruleId,
        askId,
        name,
        scope,
        effect,
        outcomes,
        status: 'overridden',
        evidence: canonicalEvidence(evidence),
      };
    })
    .sort(canonical);

  type Candidate = {
    match: AttentionMatch;
    field: (typeof raises)[number];
    value: number;
  };
  function candidates(group: AttentionMatch[]): Candidate[] {
    return group.flatMap((match) =>
      raises.flatMap((field) => {
        const value = match.effect[field];
        return value === undefined
          ? []
          : [{ match, field, value: av.indexOf(value) }];
      }),
    );
  }
  function cap(group: AttentionMatch[], max: number) {
    let value = max;
    for (const match of group)
      if (match.effect.attentionCap !== undefined)
        value = Math.min(value, av.indexOf(match.effect.attentionCap));
    const binding =
      value < max
        ? group.filter((match) => match.effect.attentionCap === av[value])
        : [];
    for (const match of binding) match.outcomes.attentionCap = 'applied';
    return { value, binding };
  }
  const item = matches.filter((match) => match.scope === 'item');
  const asks = new Map<string, AttentionMatch[]>();
  for (const match of matches) {
    if (match.askId === null) continue;
    const group = asks.get(match.askId) ?? [];
    group.push(match);
    asks.set(match.askId, group);
  }
  const askPaths = [...asks.values()].map((group) => {
    const options = candidates(group);
    const max = options.reduce((highest, x) => Math.max(highest, x.value), 0);
    const winners = options.filter((x) => x.value === max);
    const path = cap(group, max);
    if (path.binding.length)
      for (const { match, field } of winners) match.outcomes[field] = 'capped';
    return { ...path, winners };
  });
  const itemOptions = candidates(item);
  const preCap = [
    ...askPaths.map((x) => x.value),
    ...itemOptions.map((x) => x.value),
  ].reduce((highest, value) => Math.max(highest, value), 0);
  const final = cap(item, preCap);
  const winningAskPaths = askPaths.filter((path) => path.value === preCap);
  const winners = [
    ...winningAskPaths
      .filter((path) => !path.binding.length)
      .flatMap((path) => path.winners),
    ...itemOptions.filter((x) => x.value === preCap),
  ];
  for (const { match, field } of winners)
    match.outcomes[field] = final.binding.length ? 'capped' : 'applied';

  let base = 0;
  let shift = 0;
  for (const { effect } of matches) {
    for (const field of bases) {
      const value = effect[field];
      if (value !== undefined) base = Math.max(base, iv.indexOf(value));
    }
    shift += effect.importanceShift ?? 0;
  }
  const importance = iv[Math.max(0, Math.min(iv.length - 1, base + shift))]!;
  for (const match of matches) {
    for (const field of bases)
      if (match.effect[field] === iv[base]) match.outcomes[field] = 'applied';
    if (
      shift !== 0 &&
      Math.sign(shift) === match.effect.importanceShift &&
      importance !== iv[base]
    )
      match.outcomes.importanceShift = 'applied';
    const outcomes = Object.values(match.outcomes);
    match.status = outcomes.includes('capped')
      ? 'capped'
      : outcomes.includes('applied')
        ? 'applied'
        : 'overridden';
  }

  const caps = [
    ...final.binding,
    ...winningAskPaths.flatMap((path) => path.binding),
  ];
  caps.sort(
    (a, b) =>
      av.indexOf(a.effect.attentionCap!) - av.indexOf(b.effect.attentionCap!) ||
      canonical(a, b),
  );
  const decidingRaise = winners
    .map(({ match }) => match)
    .sort(
      (a, b) =>
        Number(a.scope === 'item') - Number(b.scope === 'item') ||
        canonical(a, b),
    )[0];
  const headline =
    (
      caps[0] ??
      decidingRaise ??
      matches.find((match) =>
        [...bases, 'importanceShift' as const].some(
          (field) => match.outcomes[field] === 'applied',
        ),
      ) ??
      matches[0]
    )?.name ?? 'No rule matched';
  return { attention: av[final.value]!, importance, headline, matches };
}
