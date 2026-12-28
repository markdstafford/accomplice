import { z } from 'zod';
import {
  qualifiesReference,
  qualifiesSimilarity,
  type Observation,
} from '../candidates/signals.js';
import { admitSignals } from '../guards/guards.js';
import type { PromptSide } from '../judge/prompt.js';
import { defaultGrouping } from '../tuning.js';

const names = ['same', 'related', 'unrelated'] as const;
const relation = z.enum([...names, 'neither']);
type Relation = (typeof names)[number];
const canonical = (value: z.infer<typeof relation>): Relation =>
  value === 'neither' ? 'unrelated' : value;
const label = z
  .union([
    relation,
    z.strictObject({
      relation,
      grayZone: z.boolean().optional(),
      gray_zone: z.boolean().optional(),
    }),
  ])
  .transform((value) =>
    typeof value === 'string'
      ? { relation: canonical(value), gray: false }
      : {
          relation: canonical(value.relation),
          gray: value.grayZone ?? value.gray_zone ?? false,
        },
  );
const instant = z.union([
  z.number().nonnegative(),
  z.iso.datetime({ offset: true }).transform(Date.parse),
]);
const text = z.string();
const participant = z.union([
  z.string(),
  z.object({
    id: z.string(),
    kind: z.enum(['person', 'agent', 'bot', 'unknown']),
  }),
]);
const side = z
  .object({
    title: text,
    place: z.union([text, z.object({ name: text })]).optional(),
    places: z
      .array(z.union([text, z.object({ name: text })]))
      .min(1)
      .optional(),
    span: z.tuple([instant, instant]).optional(),
    started_at: instant.optional(),
    started: instant.optional(),
    last_activity_at: instant.optional(),
    last: instant.optional(),
    participants: z.array(participant),
    count: z.int().nonnegative().optional(),
    message_count: z.int().nonnegative().optional(),
    n: z.int().nonnegative().optional(),
    excerpt: z
      .union([
        text,
        z
          .array(
            z.union([
              text,
              z.object({
                iso: z.iso.datetime({ offset: true }).transform(Date.parse),
                text,
                who: z.string(),
              }),
            ]),
          )
          .min(1),
      ])
      .optional(),
    preview: text.optional(),
    text: text.optional(),
  })
  .transform((v, ctx) => {
    const place = v.places ?? (v.place === undefined ? undefined : [v.place]);
    const start = v.span?.[0] ?? v.started_at ?? v.started,
      end = v.span?.[1] ?? v.last_activity_at ?? v.last;
    const excerpt = v.excerpt ?? v.preview ?? v.text;
    const count = v.count ?? v.message_count ?? v.n;
    const missing = !place?.length
      ? 'place'
      : start === undefined
        ? 'started'
        : end === undefined || start > end
          ? 'last'
          : excerpt === undefined
            ? 'excerpt'
            : count === undefined
              ? 'message_count'
              : undefined;
    if (missing)
      ctx.addIssue({
        code: 'custom',
        path: [missing],
        message: 'Invalid side metadata',
      });
    if (
      !place ||
      start === undefined ||
      end === undefined ||
      excerpt === undefined ||
      count === undefined ||
      missing
    )
      return z.NEVER;
    return {
      places: place.map((p) => (typeof p === 'string' ? p : p.name)),
      title: v.title,
      start,
      end,
      excerpt,
      count,
      participants: v.participants.map((p) =>
        typeof p === 'string' ? { id: p, kind: 'unknown' } : p,
      ),
    };
  });
const ref = z.union([
  z.string(),
  z.object({
    namespace: z.enum(['linear', 'github', 'amp', 'slack']),
    identifier: z.string().min(1),
    unitCount: z.int().positive().optional(),
    gapHours: z.number().nonnegative().optional(),
  }),
]);
const decision = z.union([z.boolean(), relation]);
const guardSide = z.object({
  startKind: z.enum(['person', 'agent', 'bot', 'unknown']).optional(),
  recurring: z.boolean().optional(),
  hub: z.boolean().optional(),
});
const fixture = z.object({
  id: z.string().min(1),
  a: side,
  b: side,
  cos: z.number().min(-1).max(1),
  gap_h: z.number().nonnegative(),
  shared_refs: z.array(ref).optional(),
  shared_references: z.array(ref).optional(),
  guards: z
    .object({
      a: guardSide.optional(),
      b: guardSide.optional(),
      sharedPerson: z.boolean().optional(),
      slackLink: z.enum(['a', 'b']).optional(),
      relayedEvent: z.string().optional(),
    })
    .optional(),
  decisions: z.record(z.string(), decision),
  model_relation: relation.optional(),
  model: z.union([relation, z.object({ relation })]).optional(),
  label: label.optional(),
});
export interface GroupingEvalCase {
  left: PromptSide;
  right: PromptSide;
  admitted: Observation[];
  budget: number;
}

export class EvalInputError extends Error {
  constructor(
    readonly field:
      | 'grouping_review.json'
      | 'grouping_labels.json'
      | 'cases'
      | 'case.id'
      | 'case.a'
      | 'case.b'
      | 'case.cos'
      | 'case.gap_h'
      | 'case.shared_refs'
      | 'case.decisions'
      | 'case.model_relation'
      | 'case.label'
      | 'case.guards',
    detail?: string,
  ) {
    super('Invalid or missing ' + field + (detail ? ' (' + detail + ')' : ''));
  }
}
const fields = new Set([
  'a',
  'b',
  'cos',
  'gap_h',
  'shared_refs',
  'decisions',
  'model_relation',
  'label',
  'guards',
]);
const archive = z.union([
  z.array(z.unknown()),
  z.object({ cases: z.array(z.unknown()) }).transform((v) => v.cases),
]);
export function normalizeGroupingArchive(value: unknown, labels: unknown = {}) {
  const parsed = archive.safeParse(value);
  if (!parsed.success || !parsed.data.length) throw new EvalInputError('cases');
  const owner = z
    .record(z.string(), z.unknown())
    .transform((entries) =>
      Object.fromEntries(
        Object.entries(entries).filter(([key]) => !key.startsWith('_')),
      ),
    )
    .pipe(z.record(z.string(), label))
    .safeParse(labels);
  if (!owner.success) throw new EvalInputError('grouping_labels.json');
  const ids = new Set<string>();
  const cases = parsed.data.map((item, index) => {
    const result = fixture.safeParse(item);
    if (!result.success) {
      const field = result.error.issues[0]?.path[0];
      throw new EvalInputError(
        typeof field === 'string' && fields.has(field)
          ? (('case.' + field) as ConstructorParameters<
              typeof EvalInputError
            >[0])
          : 'cases',
        'case ' +
          (typeof item === 'object' &&
          item &&
          'id' in item &&
          typeof item.id === 'string'
            ? item.id
            : String(index + 1)) +
          ', ' +
          result.error.issues[0]?.path.join('.'),
      );
    }
    const input = result.data;
    if (ids.has(input.id)) throw new EvalInputError('case.id');
    ids.add(input.id);
    const promptSide = (
      { places, participants, start, end, title, excerpt }: typeof input.a,
      id: string,
    ): PromptSide => ({
      places,
      participants,
      start,
      end,
      messages: Array.isArray(excerpt)
        ? excerpt.map((entry, i) => ({
            id: id.replace(/1$/u, String(i + 1)),
            ...(typeof entry === 'string'
              ? { text: i === 0 ? title + '\n' + entry : entry }
              : { text: entry.text, participant: entry.who, time: entry.iso }),
          }))
        : [{ id, text: title + '\n' + excerpt }],
    });
    const left = promptSide(input.a, 'left-1');
    const right = promptSide(input.b, 'right-1');
    const guards = input.guards;
    const raw: Observation[] = [];
    const observation = (
      code: Observation['code'],
      extra: Partial<Observation> = {},
    ) => raw.push({ code, left: 'left-1', right: 'right-1', ...extra });
    const refs = input.shared_refs ?? input.shared_references ?? [];
    const sharedPerson =
      guards?.sharedPerson ??
      left.participants.some(
        (p) =>
          p.kind === 'person' &&
          right.participants.some((q) => q.kind === 'person' && q.id === p.id),
      );
    if (
      qualifiesSimilarity(
        input.cos,
        input.gap_h * 3_600_000,
        sharedPerson,
        defaultGrouping,
      )
    )
      observation('similarity', { score: input.cos });
    if (guards?.slackLink)
      observation(
        'slack_link',
        guards.slackLink === 'a'
          ? { hubLeft: guards.a?.hub === true }
          : { hubRight: guards.b?.hub === true },
      );
    if (guards?.relayedEvent)
      observation('relayed_event', { marker: guards.relayedEvent });
    for (const ref of refs) {
      if (
        typeof ref === 'string' ||
        ref.namespace === 'slack' ||
        ref.unitCount === undefined ||
        ref.gapHours === undefined
      )
        continue;
      const a = { unit: 'a', message: 'left-1', at: 0 },
        b = { unit: 'b', message: 'right-1', at: ref.gapHours * 3_600_000 };
      const witnesses = Array.from(
        {
          length: Math.min(
            ref.unitCount,
            defaultGrouping.referenceUnitLimit + 1,
          ),
        },
        (_, i) => ({ unit: 'unit-' + i, message: 'witness-' + i, at: b.at }),
      );
      if (qualifiesReference(a, b, witnesses, defaultGrouping))
        observation('shared_reference', {
          marker: ref.namespace + ':' + ref.identifier,
          hubLeft: guards?.a?.hub === true,
          hubRight: guards?.b?.hub === true,
        });
    }
    const guard = (s: z.infer<typeof guardSide> | undefined) => ({
      ...(s?.startKind && s.startKind !== 'unknown'
        ? { kind: s.startKind }
        : {}),
      ...(s?.recurring !== undefined && { recurring: s.recurring }),
    });
    const { admitted } = admitSignals(raw, guard(guards?.a), guard(guards?.b));
    const archived =
      input.model_relation ??
      (typeof input.model === 'object' ? input.model.relation : input.model);
    const selectedLabel =
      input.label ??
      (Object.hasOwn(owner.data, input.id) ? owner.data[input.id] : undefined);
    const incomplete =
      [guards?.a, guards?.b].some(
        (s) =>
          !s?.startKind ||
          s.startKind === 'unknown' ||
          s.recurring === undefined ||
          s.hub === undefined,
      ) ||
      (!input.shared_refs && !input.shared_references) ||
      refs.some(
        (r) =>
          typeof r === 'string' ||
          (r.namespace !== 'slack' &&
            (r.unitCount === undefined || r.gapHours === undefined)),
      ) ||
      (guards?.sharedPerson === undefined &&
        [...left.participants, ...right.participants].some(
          (p) => p.kind === 'unknown',
        ));
    return {
      id: input.id,
      input: {
        left,
        right,
        admitted,
        budget: defaultGrouping.promptSideChars,
      } satisfies GroupingEvalCase,
      expected:
        selectedLabel?.relation ?? (archived ? canonical(archived) : undefined),
      cohort: selectedLabel
        ? ('owner' as const)
        : ('earlier model agreement (not ground truth)' as const),
      gray: selectedLabel?.gray ?? false,
      incomplete,
      earlier: Object.entries(input.decisions)
        .filter(([key]) =>
          ['structure', 'embedding', 'ambiguous', 'known'].includes(key),
        )
        .map(
          ([key, prediction]) =>
            [
              key,
              typeof prediction === 'boolean'
                ? prediction
                  ? 'same'
                  : 'unrelated'
                : canonical(prediction),
            ] as const,
        ),
      archived: archived ? canonical(archived) : undefined,
    };
  });
  if (Object.keys(owner.data).some((id) => !ids.has(id)))
    throw new EvalInputError('grouping_labels.json');
  return cases;
}
type Cases = ReturnType<typeof normalizeGroupingArchive>;
type Prediction =
  Relation | 'witness_budget' | 'needs_setup' | 'held_daily_limit' | 'failed';
interface Metrics {
  cases: number;
  scored: number;
  correct: number;
  wrongMerges: number;
  missedMerges: number;
  matrix: number[][];
}
const metrics = (): Metrics => ({
  cases: 0,
  scored: 0,
  correct: 0,
  wrongMerges: 0,
  missedMerges: 0,
  matrix: names.map(() => names.map(() => 0)),
});

export function evaluateGrouping(cases: Cases, live?: readonly Prediction[]) {
  const aggregates = new Map<
    string,
    {
      cohort: string;
      approach: string;
      band: 'gray' | 'labeled';
      stats: Metrics;
    }
  >();
  const skipped = {
    missingExpected: 0,
    missingArchivedDecision: 0,
    incompleteGuardInputs: 0,
    witnessBudget: 0,
    needsSetup: 0,
    heldDailyLimit: 0,
    failed: 0,
  };
  let index = 0,
    ownerLabels = 0;
  for (const test of cases) {
    if (test.cohort === 'owner') ownerLabels++;
    if (test.incomplete) skipped.incompleteGuardInputs++;
    if (!test.expected) skipped.missingExpected++;
    const candidate = test.input.admitted.length > 0;
    const result = candidate
      ? live
        ? live[index++]
        : test.archived
      : 'unrelated';
    if (candidate && !live && !result) skipped.missingArchivedDecision++;
    if (result === 'witness_budget') skipped.witnessBudget++;
    if (result === 'needs_setup') skipped.needsSetup++;
    if (result === 'held_daily_limit') skipped.heldDailyLimit++;
    if (result === 'failed') skipped.failed++;
    const score = (
      approach: string,
      actualPrediction: Prediction | undefined,
    ) => {
      const band = test.gray ? ('gray' as const) : ('labeled' as const);
      const key = JSON.stringify([test.cohort, approach, band]);
      const row = aggregates.get(key) ?? {
        cohort: test.cohort,
        approach,
        band,
        stats: metrics(),
      };
      aggregates.set(key, row);
      const { stats } = row;
      stats.cases++;
      if (
        !test.expected ||
        !actualPrediction ||
        !names.includes(actualPrediction as Relation)
      )
        return;
      const predicted = actualPrediction as Relation;
      const matrix = stats.matrix[names.indexOf(test.expected)]!;
      matrix[names.indexOf(predicted)]!++;
      stats.scored++;
      if (predicted === test.expected) stats.correct++;
      if (predicted === 'same' && test.expected !== 'same') stats.wrongMerges++;
      if (predicted !== 'same' && test.expected === 'same')
        stats.missedMerges++;
    };
    score('candidates only', candidate ? 'same' : 'unrelated');
    score(
      live
        ? 'candidates + configured judge'
        : 'candidates + judge (archived replay)',
      result,
    );
    for (const [approach, prediction] of test.earlier)
      score('earlier ' + approach, prediction);
  }
  return {
    cases: cases.length,
    ownerLabels,
    matrixOrder: names,
    skipped,
    rows: [...aggregates.values()],
  };
}
