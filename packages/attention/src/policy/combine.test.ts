import { expect, test } from 'vitest';
import {
  ask,
  bot,
  channel,
  manager,
  msg,
  peer,
  signals,
} from '../../test/fixtures/walkthroughs.js';
import { combine } from './combine.js';
import { defaultPolicy } from './default-policy.js';
import { evaluateFormal } from './formal/index.js';
import { policySchema, type AttentionEffect } from './schema.js';

const attention = ['none', 'watch', 'input'] as const;
const importance = ['low', 'medium', 'high'] as const;

// Seeded Fisher–Yates: each failure can be replayed from its generated case.
function shuffle<T>(values: readonly T[], seed: number): T[] {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i--) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    const j = (seed >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function rule(template: string, id: string, effect: AttentionEffect) {
  return {
    ...defaultPolicy.rules.find((r) => r.id === template)!,
    id,
    name: id,
    effect,
  };
}

const generated = attention
  .flatMap((managerRaise) =>
    attention.flatMap((askCap) =>
      attention.flatMap((otherRaise) =>
        ([undefined, ...attention] as const).map((itemCap) => ({
          managerRaise,
          askCap,
          otherRaise,
          itemCap,
        })),
      ),
    ),
  )
  .map((options, index) => ({ ...options, seed: index + 1 }));

test.each(generated)(
  'generated case $seed: canonical why, scoped caps and net shifts survive permutations',
  ({ managerRaise, askCap, otherRaise, itemCap, seed }) => {
    const shift = seed % 2 === 0 ? 1 : -1;
    const otherShift = seed % 3 === 0 ? 1 : -1;
    const managerIds = seed % 2 === 0 ? ['ask-z', 'ask-a'] : ['ask-a'];
    const askCaps = ['local-cap-1', 'local-cap-2'];
    const itemCaps = ['item-cap-1', 'item-cap-2'];
    const canonical = policySchema.parse({
      version: 1 + seed,
      rules: shuffle(
        [
          rule('manager-asks', 'manager-raise', {
            attentionRaise: managerRaise,
            importanceShift: shift,
          }),
          rule('automated-request', 'other-raise', {
            attentionSet: otherRaise,
            importanceRaise: 'medium',
            importanceShift: otherShift,
          }),
          ...askCaps.map((id) =>
            rule('manager-asks', id, { attentionCap: askCap }),
          ),
          ...(itemCap === undefined
            ? []
            : itemCaps.map((id) =>
                rule('direct-mention', id, { attentionCap: itemCap }),
              )),
        ],
        seed,
      ),
    });
    const input = signals({
      messages:
        itemCap === undefined
          ? []
          : [
              msg(peer, channel, true, 'message-z'),
              msg(peer, channel, true, 'message-a'),
            ],
      asks: [
        ...managerIds.map((id) => ask(id, manager, null)),
        ask('other-ask', bot, { kind: 'activity', id: 'review' }),
      ],
      activities: [{ id: 'review', actor: bot, addedViewer: false }],
    });

    const baseline = combine(canonical, evaluateFormal(canonical, input));
    const managerLevel = Math.min(
      attention.indexOf(managerRaise),
      attention.indexOf(askCap),
    );
    const otherLevel = attention.indexOf(otherRaise);
    const beforeItemCap = Math.max(managerLevel, otherLevel);
    const afterItemCap = Math.min(
      beforeItemCap,
      attention.indexOf(itemCap ?? 'input'),
    );
    const localCapBinds = managerLevel < attention.indexOf(managerRaise);
    const globalCapBinds = afterItemCap < beforeItemCap;
    const shiftTotal = managerIds.length * shift + otherShift;
    const deciders = globalCapBinds
      ? itemCaps
      : localCapBinds && managerLevel === beforeItemCap
        ? askCaps
        : [
            ...(managerLevel === beforeItemCap ? ['manager-raise'] : []),
            ...(otherLevel === beforeItemCap ? ['other-raise'] : []),
          ];
    expect(baseline).toMatchObject({
      attention: attention[afterItemCap],
      importance: importance[Math.max(0, Math.min(2, 1 + shiftTotal))],
      headline: canonical.rules.find(({ id }) => deciders.includes(id))?.name,
    });
    // Local caps still explain the local ask, even when the other ask wins.
    for (const id of askCaps) {
      const caps = baseline.matches.filter(({ ruleId }) => ruleId === id);
      expect(caps.map(({ askId }) => askId)).toEqual([...managerIds].sort());
      expect(caps.map(({ outcomes }) => outcomes.attentionCap)).toEqual(
        managerIds.map(() => (localCapBinds ? 'applied' : 'overridden')),
      );
    }

    for (const offset of [101, 201, 301]) {
      const order = seed + offset;
      const occurrences = evaluateFormal(
        { ...canonical, rules: shuffle(canonical.rules, order) },
        {
          ...input,
          asks: shuffle(input.asks!, order + 1),
          messages: shuffle(input.messages, order + 2),
        },
      );
      const permuted = shuffle(occurrences, order + 3).map((occurrence) => ({
        ...occurrence,
        evidence: shuffle(occurrence.evidence, order + 4),
      }));
      expect(combine(canonical, permuted)).toEqual(baseline);
    }
  },
);
