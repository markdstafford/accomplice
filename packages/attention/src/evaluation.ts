import { z } from 'zod';
import {
  askKind,
  attentionImportance,
  attentionValue,
  topicWeight,
} from '@accomplice/contract';
import { defaultPolicy } from './policy/default-policy.js';
import { combine } from './policy/combine.js';
import { evaluateFormal } from './policy/formal/index.js';
import {
  askSetBasis,
  captureAskBases,
  modelMatches,
  witnesses,
} from './policy/unstructured/recipe.js';
import { type Decisions } from './policy/unstructured/schema.js';
import type { ItemSignals, SignalTopic } from './signals/types.js';

const key = z.string().regex(/^[a-zA-Z0-9_:.@/-]{1,160}$/);
const kind = z.enum(['person', 'bot', 'agent']);
const actor = z.strictObject({
  id: key,
  kind: kind.nullable().default(null),
  own: z.boolean().default(false),
});
const place = z.strictObject({
  id: key,
  kind: z.enum(['channel', 'private-channel', 'dm', 'group-dm']),
  addressedToViewer: z.boolean().default(false),
  important: z.boolean().default(false),
});
const topic = z.strictObject({
  id: key,
  name: z.string(),
  description: z.string().default(''),
  relationship: z.enum(['owner', 'contributor', 'follower']).nullable(),
  weight: topicWeight,
});
const ask = z.strictObject({
  id: key,
  kind: askKind,
  since: z.int().nonnegative(),
  need: z.string(),
  normalizedMarkdown: z.string().optional(),
  requester: actor,
  introduction: z
    .strictObject({ kind: z.enum(['message', 'activity']), id: key })
    .nullable(),
});
const signals = z.strictObject({
  self: key.nullable().default(null),
  manager: key.nullable().default(null),
  messages: z.array(
    z.strictObject({
      id: key,
      actor: actor.nullable(),
      place: place.nullable().default(null),
      mentionedViewer: z.boolean().default(false),
      text: z.string().nullable().default(null),
      normalizedMarkdown: z.string().optional(),
    }),
  ),
  activities: z
    .array(
      z.strictObject({
        id: key,
        actor: actor.nullable(),
        addedViewer: z.boolean(),
      }),
    )
    .default([]),
  places: z.array(place).default([]),
  asks: z.array(ask).nullable().default(null),
  topics: z.array(topic).nullable().default(null),
  checking: z.literal(false).default(false),
  revisions: z
    .strictObject({
      asks: z.int().nonnegative(),
      topics: z.int().nonnegative(),
      actors: z.int().nonnegative(),
    })
    .default({ asks: 0, topics: 0, actors: 0 }),
});
const label = z.object({
  attention: z.preprocess(
    (value) =>
      value === 'nothing' ? 'none' : value === 'attention' ? 'watch' : value,
    attentionValue,
  ),
  importance: z.preprocess(
    (value) => (value === 'normal' ? 'medium' : value),
    attentionImportance,
  ),
});
const profile = z.object({
  self: key.nullable().optional(),
  manager: key.nullable().optional(),
  importantPlaces: z.array(key).default([]),
  topics: z.array(topic).default([]),
});
const participant = z.object({ id: key, kind });
const caseRecord = z
  .object({ id: key, signals })
  .refine(({ signals }) =>
    [
      signals.messages,
      signals.asks ?? [],
      signals.topics ?? [],
      signals.activities,
    ].every((rows) => new Set(rows.map(({ id }) => id)).size === rows.length),
  );
export interface ReviewCase {
  id: string;
  signals: ItemSignals;
  topics: SignalTopic[];
}
export interface ReviewInput {
  cases: ReviewCase[];
  labels: Map<string, z.infer<typeof label>>;
  skipped: Record<string, number>;
  missing: string[];
}

const record = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
export function adaptReview(
  review: unknown,
  answers: unknown,
  conversations?: unknown,
  rawProfile?: unknown,
): ReviewInput {
  const archive = Array.isArray(review)
    ? review
    : (record(review)?.cases ?? record(review)?.items);
  const keyed = record(archive);
  const cases = Array.isArray(archive)
    ? archive
    : keyed &&
      Object.entries(keyed).map(([id, value]) => ({
        id,
        ...(record(value) ?? {}),
      }));
  const labels = record(record(answers)?.answers ?? answers);
  if (!cases || !labels) throw new Error('invalid-attention-review');
  const optional = profile.safeParse(rawProfile);
  const roster = optional.success ? optional.data : undefined;
  const archiveDirectory = record(conversations);
  const directory = archiveDirectory?.participants ?? archiveDirectory?.people;
  const people = new Map<string, z.infer<typeof kind>>();
  if (Array.isArray(directory))
    for (const person of directory) {
      const row = participant.safeParse(person);
      if (row.success) people.set(row.data.id, row.data.kind);
    }
  else if (record(directory))
    for (const [id, value] of Object.entries(record(directory)!)) {
      const row = participant.safeParse({
        id,
        kind: record(value)?.kind ?? value,
      });
      if (row.success) people.set(row.data.id, row.data.kind);
    }

  const result: ReviewInput = {
    cases: [],
    labels: new Map(),
    skipped: {
      invalidCase: 0,
      duplicateCase: 0,
      invalidLabel: 0,
      missingLabel: 0,
      missingCase: 0,
    },
    missing: [
      ...(!Array.isArray(directory) && !record(directory)
        ? ['conversations.json']
        : []),
      ...(rawProfile === undefined || !roster ? ['attention_policy.json'] : []),
    ],
  };
  const unique = new Map<string, ReviewCase>();
  const duplicates = new Set<string>();
  for (const entry of cases) {
    const row = record(entry);
    const id = row?.id ?? row?.caseId;
    const data = caseRecord.safeParse({
      id,
      signals:
        row?.signals ??
        row?.conversation ??
        Object.fromEntries(
          Object.entries(row ?? {}).filter(([key]) =>
            Object.hasOwn(signals.shape, key),
          ),
        ),
    });
    if (!data.success) {
      result.skipped.invalidCase!++;
      continue;
    }
    const normalized = data.data;
    if (unique.has(normalized.id) || duplicates.has(normalized.id)) {
      result.skipped.duplicateCase! += unique.has(normalized.id) ? 2 : 1;
      unique.delete(normalized.id);
      duplicates.add(normalized.id);
      continue;
    }
    const actorKind = (actor: z.infer<typeof kind> | null, id: string) =>
      people.get(id) ?? actor;
    const mark = (placement: z.infer<typeof place>) => ({
      ...placement,
      important:
        placement.important || !!roster?.importantPlaces.includes(placement.id),
    });
    const raw = normalized.signals;
    const self = raw.self ?? roster?.self ?? null;
    const messages = raw.messages.map((message) => ({
      ...message,
      place: message.place ? mark(message.place) : null,
      actor: message.actor
        ? {
            ...message.actor,
            own: message.actor.own || message.actor.id === self,
            kind: actorKind(message.actor.kind, message.actor.id),
          }
        : null,
    }));
    unique.set(normalized.id, {
      id: normalized.id,
      signals: {
        ...raw,
        self,
        manager: raw.manager ?? roster?.manager ?? null,
        messages,
        places: [
          ...new Map(
            [
              ...raw.places.map(mark),
              ...messages.flatMap(({ place }) => (place ? [place] : [])),
            ].map((p) => [p.id, p]),
          ).values(),
        ],
        activities: raw.activities.map((activity) => ({
          ...activity,
          actor: activity.actor
            ? {
                ...activity.actor,
                kind: actorKind(activity.actor.kind, activity.actor.id),
              }
            : null,
        })),
        asks:
          raw.asks?.map((entry) => ({
            ...entry,
            requester: {
              ...entry.requester,
              kind: actorKind(entry.requester.kind, entry.requester.id),
            },
          })) ?? null,
      },
      topics: roster?.topics ?? [],
    });
  }
  for (const [id, value] of Object.entries(labels)) {
    const parsed = label.safeParse(value);
    if (!parsed.success || !key.safeParse(id).success)
      result.skipped.invalidLabel!++;
    else if (!unique.has(id)) result.skipped.missingCase!++;
    else result.labels.set(id, parsed.data);
  }
  for (const [id, data] of unique) {
    if (!Object.hasOwn(labels, id)) result.skipped.missingLabel!++;
    if (result.labels.has(id)) result.cases.push(data);
  }
  return result;
}

const total = <T extends string>(values: readonly T[]) => ({
  agreed: 0,
  scored: 0,
  confusion: Object.fromEntries(
    values.map((x) => [x, Object.fromEntries(values.map((y) => [y, 0]))]),
  ) as Record<T, Record<T, number>>,
});
export interface EvaluatedCase {
  signals: ItemSignals;
  decisions: Decisions;
}
export function hasNormalizedInputs({ signals }: ReviewCase) {
  return signals.messages.every(
    ({ normalizedMarkdown }) => normalizedMarkdown !== undefined,
  );
}
export function evaluateDefaults(
  input: ReviewInput,
  model?: ReadonlyMap<string, EvaluatedCase | null>,
) {
  const attention = total(attentionValue.options);
  const importance = total(attentionImportance.options);
  const disagreements: {
    caseId: string;
    expected: z.infer<typeof label>;
    predicted: z.infer<typeof label>;
    rules: string[];
  }[] = [];
  let unscored = 0;
  let missingNormalized = 0;
  for (const candidate of input.cases) {
    if (model && !hasNormalizedInputs(candidate)) {
      missingNormalized++;
      continue;
    }
    const chosen = model?.get(candidate.id);
    if (model && !chosen) {
      unscored++;
      continue;
    }
    const signals = chosen?.signals ?? candidate.signals;
    const expected = input.labels.get(candidate.id)!;
    const formal = evaluateFormal(defaultPolicy, signals);
    if (chosen)
      formal.push(
        ...modelMatches(
          chosen.decisions,
          {
            askSet: askSetBasis(signals),
            askBases: captureAskBases(signals),
            witnesses: witnesses(signals),
          },
          signals,
        ),
      );
    const predicted = combine(defaultPolicy, formal);
    attention.scored++;
    importance.scored++;
    attention.confusion[expected.attention][predicted.attention]++;
    importance.confusion[expected.importance][predicted.importance]++;
    attention.agreed += Number(expected.attention === predicted.attention);
    importance.agreed += Number(expected.importance === predicted.importance);
    if (
      expected.attention !== predicted.attention ||
      expected.importance !== predicted.importance
    )
      disagreements.push({
        caseId: candidate.id,
        expected,
        predicted: {
          attention: predicted.attention,
          importance: predicted.importance,
        },
        rules: predicted.matches.map(({ name }) => name),
      });
  }
  return {
    mode: model ? 'configured-model' : 'formal-only',
    attention,
    importance,
    disagreements,
    missing: input.missing,
    skipped: {
      ...input.skipped,
      unscored,
      ...(model && { missingNormalized }),
    },
    coverage: {
      eligible: input.cases.length - missingNormalized,
      scored: attention.scored,
    },
  };
}

export const evaluationCacheEntry = z.strictObject({
  asks: z.array(ask).nullable(),
  topics: z.array(topic).nullable(),
});
