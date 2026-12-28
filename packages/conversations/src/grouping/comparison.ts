import { z } from 'zod';
import * as baseline from '../judge/evaluation-baseline.js';
import {
  buildPairPrompt,
  buildSplitPrompt,
  pairAnswer,
  splitAnswer,
  validatePair,
  validateSplit,
} from '../judge/prompt.js';
import type { GroupingEvalCase } from './evaluation.js';

export const groupingComparisonCap = 152;
export const groupingRepairSuffix =
  '\nReturn only complete JSON matching the schema.';
export type ComparisonAnswer =
  | { kind: 'shape' | 'citations' }
  | { kind: 'pair'; relation: string; confidence: string; support: string[] }
  | {
      kind: 'split';
      partition: string[][];
      deferred: string[];
      support: string[][];
      falseSplit: boolean;
      matches: boolean;
    };

export type GroupingTurn = {
  recipe: 'grouping-pair' | 'grouping-split';
  prompt: string;
  schema: Record<string, unknown>;
  parse: (body: string | null) => ComparisonAnswer;
};

type Join = { id: string; input: GroupingEvalCase; label?: string | undefined };
const splits = [
  {
    id: 'coherent',
    texts: ['Ship the report', 'The report shipped'],
    parts: [[0, 1]],
  },
  {
    id: 'clear',
    texts: ['Ship the report', 'Find the keys'],
    parts: [[0], [1]],
  },
  {
    id: 'interleaved',
    texts: ['Ship the report', 'Find the keys', 'The report shipped'],
    parts: [[0, 2], [1]],
  },
  {
    id: 'partial',
    texts: ['Ship the report', 'Find the keys', 'Unreviewed notice'],
    parts: [[0], [1]],
    defer: 1,
  },
];

function turn(
  recipe: GroupingTurn['recipe'],
  prompt: string | undefined,
  schema: z.ZodType,
  parse: (value: unknown) => ComparisonAnswer,
): GroupingTurn {
  if (!prompt) throw new Error('Grouping case does not fit its witness budget');
  const json = z.toJSONSchema(schema, { target: 'draft-7' });
  delete json.$schema;
  return {
    recipe,
    prompt,
    schema: json,
    parse(body) {
      try {
        return parse(JSON.parse(body ?? 'null'));
      } catch {
        return { kind: 'shape' };
      }
    },
  };
}

export function groupingComparison(
  joins: readonly Join[],
  repeats: number,
  cap: number,
) {
  if (joins.length !== 15) throw new Error('Expected exactly 15 join cases');
  if (
    !Number.isInteger(repeats) ||
    repeats < 1 ||
    repeats > 3 ||
    !Number.isInteger(cap) ||
    cap < 1 ||
    cap > groupingComparisonCap
  )
    throw new Error('Invalid grouping comparison bounds');
  const cases = (['old', 'new'] as const).flatMap((version) => [
    ...joins.map(({ id, input, label }) => {
      const old = version === 'old';
      const prompt = (old ? baseline.buildPairPrompt : buildPairPrompt)(
        input.left,
        input.right,
        input.admitted,
        input.budget,
      );
      const schema = old ? baseline.pairDecision : pairAnswer;
      return {
        version,
        id,
        label,
        turn: turn('grouping-pair', prompt?.input, schema, (raw) => {
          const parsed = schema.safeParse(raw);
          if (!parsed.success) return { kind: 'shape' };
          const {
            relation,
            confidence,
            supportingMessageIds: support,
          } = parsed.data;
          if (
            !(old
              ? baseline.validatePair(
                  baseline.pairDecision.parse(raw),
                  prompt!.left,
                  prompt!.right,
                )
              : validatePair(parsed.data, prompt!.left, prompt!.right))
          )
            return { kind: 'citations' };
          return { kind: 'pair', relation, confidence, support };
        }),
      };
    }),
    ...splits.map(({ id, texts, parts, defer = 0 }) => {
      const old = version === 'old';
      const all = texts.map((text, i) => ({ id: 'message-' + i, text }));
      const reviewed = all.slice(0, all.length - defer);
      const context = all.slice(reviewed.length);
      const expected = parts.map((part) => part.map((i) => all[i]!.id));
      const ids = reviewed.map(({ id }) => id);
      const prompt = (old ? baseline.buildSplitPrompt : buildSplitPrompt)(
        reviewed,
        context,
        16_384,
      );
      const schema = old ? baseline.splitDecision : splitAnswer;
      return {
        version,
        id,
        label: undefined,
        turn: turn('grouping-split', prompt, schema, (raw) => {
          const parsed = schema.safeParse(raw);
          if (!parsed.success) return { kind: 'shape' };
          if (
            !(old
              ? baseline.validateSplit(baseline.splitDecision.parse(raw), ids)
              : validateSplit(parsed.data, ids))
          )
            return { kind: 'citations' };
          const partition = parsed.data.segments.map(
            ({ messageIds }) => messageIds,
          );
          return {
            kind: 'split',
            partition,
            deferred: context.map(({ id }) => id),
            support: parsed.data.segments.map((part) =>
              'supportingMessageIds' in part ? part.supportingMessageIds : [],
            ),
            falseSplit: expected.length === 1 && partition.length > 1,
            matches: JSON.stringify(partition) === JSON.stringify(expected),
          };
        }),
      };
    }),
  ]);
  return {
    counts: {
      join: joins.length * repeats * 2,
      split: splits.length * repeats * 2,
      repair: cases.length,
      ceiling: cap,
    },
    async run(
      send: (
        turn: GroupingTurn,
        repair: boolean,
      ) => Promise<ComparisonAnswer | 'held_daily_limit' | 'failed'>,
    ) {
      const rows = [];
      let possible = 0;
      for (const input of cases) {
        let repaired = false;
        for (let repeat = 0; repeat < repeats; repeat++) {
          if (possible === cap) return { rows, possible, stop: 'cap' };
          possible++;
          const first = await send(input.turn, false);
          if (first === 'held_daily_limit')
            return { rows, possible, stop: 'daily-limit' };
          let repair;
          if (
            !repaired &&
            first !== 'failed' &&
            (first.kind === 'shape' || first.kind === 'citations') &&
            possible < cap
          ) {
            repaired = true;
            possible++;
            repair = await send(input.turn, true);
          }
          const answer = repair ?? first;
          const agrees =
            input.label && typeof answer !== 'string' && answer.kind === 'pair'
              ? (answer.relation === 'neither'
                  ? 'unrelated'
                  : answer.relation) === input.label
              : undefined;
          rows.push({
            version: input.version,
            id: input.id,
            repeat,
            first,
            repair,
            agrees,
          });
          if (repair === 'held_daily_limit')
            return { rows, possible, stop: 'daily-limit' };
        }
      }
      return { rows, possible, stop: null };
    },
  };
}
