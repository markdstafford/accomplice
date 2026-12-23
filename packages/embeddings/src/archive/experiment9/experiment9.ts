import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { readExperimentVectors } from './experiment9-npz.js';
import { recipeText, type Names } from './recipes.js';
import { fileIdentity, sha256File } from '../../runtime/download.js';
import { LlamaRuntime } from '../../runtime/llama.js';

const primary = [
  'units.json',
  'unit_embeddings.npz',
  'grouping_candidates.json',
  'grouping_review.json',
] as const;
const sha256 = /^[a-f0-9]{64}$/;
const rulesName = 'experiment9-rules.json';
const dimension = 1024;
const name = 'Qwen3-Embedding-0.6B-f16.gguf';
const id = z.string().min(1);
const instant = z.iso.datetime({ offset: true });
const observed = z.number().min(-1).max(1);
const count = z.number().nonnegative();
const bool = z.boolean();
const pair = z.tuple([id, id]);
const unitsSchema = z.object({
  people: z.record(
    id,
    z.object({
      is_bot: bool,
      display_name: z.string().nullish(),
      real_name: z.string().nullish(),
      name: z.string().nullish(),
    }),
  ),
  conversations: z
    .array(
      z.object({
        id,
        title: z.string(),
        places: z.array(z.object({ name: z.string(), url: id })).min(1),
        participants: z.array(id),
        started_at: instant,
        last_activity_at: instant,
        messages: z.array(
          z.object({
            user: id.nullable(),
            bot_name: z.string().nullable(),
            text: z.string(),
          }),
        ),
      }),
    )
    .length(1104),
});
type Unit = z.infer<typeof unitsSchema>['conversations'][number];
const candidatesSchema = z
  .array(
    z.object({
      pair,
      cos: observed,
      gap_h: count,
      structural: bool,
      embedding: bool,
      ambiguous: bool,
      known: bool,
    }),
  )
  .min(1);
const reviewSchema = z.object({
  cases: z
    .array(
      z.object({
        id,
        cos: observed,
        gap_h: count,
        a: z.object({ id }),
        b: z.object({ id }),
        decisions: z.object({ structure: bool, embedding: bool }),
      }),
    )
    .length(15),
});
const judgedSchema = z.array(pair).length(185);

// The format describes the archived script's operators and guard order, not
// arbitrary executable expressions. The owner supplies thresholds and provenance.
const rulesSchema = z.strictObject({
  version: z.literal(1),
  provenance: z.strictObject({ source: id, sha256: z.string().regex(sha256) }),
  timeGap: z.literal('nonoverlap-start-to-last-activity-hours'),
  timeWindow: z.strictObject({
    operator: z.literal('<='),
    hours: z.number().positive(),
  }),
  sharedHuman: z.strictObject({
    required: z.literal(true),
    botEvidence: z.literal('people.is_bot'),
    unknownPeople: z.enum(['human', 'exclude']),
    excludedParticipantIds: z.array(id),
  }),
  placeGuard: z.literal('different-first-place-url'),
  lower: z.strictObject({ operator: z.literal('>='), cosine: observed }),
  upper: z.strictObject({ operator: z.literal('>='), cosine: observed }),
  ordering: z.tuple([
    z.literal('structural'),
    z.literal('place'),
    z.literal('lower'),
    z.literal('time'),
    z.literal('shared-human'),
    z.literal('upper'),
  ]),
});

export type ExperimentPaths = { lab: string; model: string; digest: string };
export function missingExperimentPrimary(config: ExperimentPaths): string[] {
  return [
    ...(config.model && sha256.test(config.digest) && existsSync(config.model)
      ? []
      : [name]),
    ...primary.filter((file) => !existsSync(join(config.lab, file))),
  ];
}
const cosine = (a: Float32Array, b: Float32Array) => {
  let sum = 0;
  for (let i = 0; i < dimension; i++) sum += a[i]! * b[i]!;
  return Math.max(-1, Math.min(1, sum));
};
const proximity = (a: number, b: number, tolerance: number) =>
  Math.abs(a - b) <= tolerance + 1e-12;
const band = (value: number) => (value < 0.65 ? 0 : value < 0.8 ? 1 : 2);
const key = (a: string, b: string) => JSON.stringify([a, b].sort());

function records<T>(
  list: Iterable<T>,
  identify: (item: T) => string,
  filename: string,
): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of list) {
    const id = identify(item);
    if (map.has(id))
      throw new Error('Duplicate identifier in data/lab/' + filename);
    map.set(id, item);
  }
  return map;
}

export async function checkExperiment9(config: ExperimentPaths) {
  const missing = missingExperimentPrimary(config);
  if (missing.length)
    throw new Error(
      'Missing Experiment 9 prerequisites: ' + missing.join(', '),
    );
  async function readJson(file: string): Promise<unknown> {
    try {
      return JSON.parse(await readFile(join(config.lab, file), 'utf8'));
    } catch {
      throw new Error('Provide a valid data/lab/' + file);
    }
  }
  async function load<T>(file: string, schema: z.ZodType<T>): Promise<T> {
    const result = schema.safeParse(await readJson(file));
    if (!result.success) {
      // Zod issue paths can contain dictionary keys from local data.
      const field =
        file === rulesName
          ? '. Invalid rule field: ' +
            String(result.error.issues[0]?.path[0] ?? 'document')
          : '';
      throw new Error('Invalid data/lab/' + file + field);
    }
    return result.data;
  }
  const rules = await load(rulesName, rulesSchema);
  const incompatible = (field: string): never => {
    throw new Error(
      'data/lab/experiment9-rules.json does not reproduce the archive; check rule field: ' +
        field,
    );
  };
  if (rules.lower.cosine >= rules.upper.cosine) incompatible('lower / upper');
  const original = readExperimentVectors(
    await readFile(join(config.lab, 'unit_embeddings.npz')),
  );
  const input = await load('units.json', unitsSchema);
  const candidates = await load('grouping_candidates.json', candidatesSchema);
  const review = (await load('grouping_review.json', reviewSchema)).cases;
  const judged = await load('judged_pairs.json', judgedSchema);
  const units = records(input.conversations, (unit) => unit.id, 'units.json');
  const candidatesByPair = records(
    candidates,
    ({ pair: [a, b] }) => key(a, b),
    'grouping_candidates.json',
  );
  records(review, (item) => item.id, 'grouping_review.json');
  records(review, (item) => key(item.a.id, item.b.id), 'grouping_review.json');
  const judgedPairs = records(
    judged,
    ([a, b]) => key(a, b),
    'judged_pairs.json',
  );
  const humanSets = new Map<string, Set<string>>();
  const excluded = new Set(rules.sharedHuman.excludedParticipantIds);
  const dates = new Map<string, [number, number]>();
  for (const unit of units.values()) {
    const start = Date.parse(unit.started_at),
      end = Date.parse(unit.last_activity_at);
    if (!original.has(unit.id) || start > end)
      throw new Error('Invalid unit join or dates in data/lab/units.json');
    dates.set(unit.id, [start, end]);
    humanSets.set(
      unit.id,
      new Set(
        unit.participants.filter(
          (id) =>
            !excluded.has(id) &&
            (input.people[id]
              ? !input.people[id].is_bot
              : rules.sharedHuman.unknownPeople === 'human'),
        ),
      ),
    );
  }
  const evidence = (a: string, b: string) => {
    const left = units.get(a),
      right = units.get(b);
    if (!left || !right || a === b)
      throw new Error('Invalid pair join in Experiment 9 inputs');
    const [x0, x1] = dates.get(a)!,
      [y0, y1] = dates.get(b)!;
    const gap = Math.max(0, Math.max(x0, y0) - Math.min(x1, y1)) / 3_600_000;
    const guarded =
      left.places[0]!.url !== right.places[0]!.url &&
      gap <= rules.timeWindow.hours &&
      [...humanSets.get(a)!].some((id) => humanSets.get(b)!.has(id));
    return { gap, guarded };
  };
  type Evidence = ReturnType<typeof evidence>;
  const decision = (
    score: number,
    structural: boolean,
    { guarded }: Evidence,
  ) =>
    structural ||
    (guarded && score >= rules.lower.cosine && score >= rules.upper.cosine);
  const archived = (a: string, b: string, score: number, gap: number) => {
    const guard = evidence(a, b);
    const baseline = cosine(original.get(a)!, original.get(b)!);
    if (
      !proximity(score, baseline, 0.00051) ||
      !proximity(gap, guard.gap, 0.051)
    )
      throw new Error(
        'Archived score or time gap does not match the input join',
      );
    return { guard, baseline };
  };
  for (const row of candidates) {
    const { guard, baseline } = archived(...row.pair, row.cos, row.gap_h);
    if (
      row.embedding !== (guard.guarded && baseline >= rules.upper.cosine) ||
      row.ambiguous !==
        (guard.guarded &&
          baseline >= rules.lower.cosine &&
          baseline < rules.upper.cosine)
    )
      incompatible('thresholds / placeGuard / timeWindow / sharedHuman');
  }
  for (const row of review) {
    const { guard, baseline } = archived(
      row.a.id,
      row.b.id,
      row.cos,
      row.gap_h,
    );
    if (
      decision(baseline, row.decisions.structure, guard) !==
      row.decisions.embedding
    )
      incompatible('ordering / thresholds / guards (reviewed baseline)');
  }
  for (const [a, b] of judged) evidence(a, b);
  if (!candidates.some(({ known }) => known))
    throw new Error(
      'Invalid data/lab/grouping_candidates.json: no known comparisons',
    );
  const rows = [...units.values()];
  const eligiblePairs: [string, string, number][] = [];
  for (let i = 0; i < rows.length; i++) {
    const a = rows[i]!.id;
    for (let j = i + 1; j < rows.length; j++) {
      const b = rows[j]!.id;
      if (!evidence(a, b).guarded) continue;
      const score = cosine(original.get(a)!, original.get(b)!);
      eligiblePairs.push([a, b, score]);
      if (score >= rules.lower.cosine && !candidatesByPair.has(key(a, b)))
        incompatible(
          'missing candidate comparison / archived guard or lower threshold',
        );
    }
  }

  const identity = await fileIdentity(config.model);
  if (
    !identity ||
    (await sha256File(config.model)) !== config.digest ||
    (await fileIdentity(config.model)) !== identity
  )
    throw new Error(
      'Verify the pinned ' + name + ' before running Experiment 9',
    );
  const names: Names = {
    users: new Map(
      Object.entries(input.people).flatMap(([id, row]) => {
        const name = row.display_name || row.real_name || row.name;
        return name ? [[id, name]] : [];
      }),
    ),
    channels: new Map(),
    groups: new Map(),
  };
  for (const unit of units.values())
    for (const place of unit.places)
      if (place.name.startsWith('#')) {
        // Place names come from authorized archived records. Mention labels for
        // non-place channels/groups are recovered below from authorized lab text.
        const channel = /\/(?:archives|client)\/([A-Z0-9]+)(?:\/|$)/.exec(
          place.url,
        )?.[1];
        if (channel)
          (names.channels as Map<string, string>).set(
            channel,
            place.name.slice(1),
          );
      }
  // The archived exporter substituted labels contained in Slack markup. This
  // input is the owner's comparison corpus, not a production provider lookup.
  function archiveNames(unit: Unit): Names {
    const channels = new Map(names.channels),
      groups = new Map(names.groups);
    for (const msg of unit.messages) {
      for (const m of msg.text.matchAll(/<#(\w+)\|([^>]+)>/g))
        channels.set(m[1]!, m[2]!);
      for (const m of msg.text.matchAll(/<!subteam\^(\w+)\|([^>]+)>/g))
        groups.set(m[1]!, m[2]!);
    }
    return { users: names.users, channels, groups };
  }
  const runtime = new LlamaRuntime();
  const vectors = new Map<string, Float32Array>();
  let seconds: number;
  try {
    await runtime.verify(config.model, identity, dimension);
    const start = performance.now();
    const engine = runtime.forArtifact(config.model, identity, dimension);
    for (let i = 0; i < rows.length; i += 16) {
      const group = rows.slice(i, i + 16);
      const texts = group.map((unit) => {
        const text = recipeText(
          {
            kind: 'unit',
            fidelity: 'full',
            title: unit.title,
            names: archiveNames(unit),
            places: unit.places.map((place) => place.name),
            messages: unit.messages.map((m) => ({
              text: m.text,
              ...(m.user && { user: m.user }),
              ...(m.bot_name && { botName: m.bot_name }),
            })),
          },
          'unit:v1',
        );
        if (text === null)
          throw new Error('Archived unit has no readable recipe text');
        return text;
      });
      const results = await engine.embed(texts);
      group.forEach((unit, j) => vectors.set(unit.id, results[j]!));
    }
    seconds = (performance.now() - start) / 1000;
    if ((await fileIdentity(config.model)) !== identity)
      throw new Error('Model changed during Experiment 9');
  } finally {
    await runtime.dispose();
  }

  const agreement = [...original]
    .map(([id, vector]) => cosine(vector, vectors.get(id)!))
    .sort((a, b) => a - b);
  const minimum = agreement[0]!;
  const median = (agreement[551]! + agreement[552]!) / 2;
  const detail = (a: string, b: string, baseline: number, current: number) => ({
    pair: [a, b],
    baseline,
    current,
    judged: judgedPairs.has(key(a, b)),
  });
  type PairDetail = ReturnType<typeof detail>;
  const exceptions: PairDetail[] = [],
    bandFailures: PairDetail[] = [],
    flips: PairDetail[] = [],
    newCandidates: PairDetail[] = [];
  for (const {
    pair: [a, b],
    known,
    structural,
  } of candidatesByPair.values()) {
    const current = cosine(vectors.get(a)!, vectors.get(b)!);
    const baseline = cosine(original.get(a)!, original.get(b)!);
    const item = detail(a, b, baseline, current);
    if (band(baseline) !== band(current)) {
      const exception = [0.65, 0.8].some((edge) =>
        proximity(edge, baseline, 0.01),
      );
      (exception ? exceptions : bandFailures).push(item);
    }
    const guard = evidence(a, b);
    if (
      known &&
      decision(baseline, structural, guard) !==
        decision(current, structural, guard)
    )
      flips.push(item);
  }
  for (const row of review) {
    const a = row.a.id,
      b = row.b.id;
    const current = cosine(vectors.get(a)!, vectors.get(b)!);
    if (
      decision(current, row.decisions.structure, evidence(a, b)) !==
      row.decisions.embedding
    )
      flips.push(
        detail(a, b, cosine(original.get(a)!, original.get(b)!), current),
      );
  }
  for (const [a, b, baseline] of eligiblePairs) {
    if (baseline >= 0.65) continue;
    const current = cosine(vectors.get(a)!, vectors.get(b)!);
    if (current >= 0.65) newCandidates.push(detail(a, b, baseline, current));
  }
  const pass =
    minimum >= 0.98 && median >= 0.995 && !bandFailures.length && !flips.length;
  const summary = {
    pass,
    minimum,
    median,
    bandFailures: bandFailures.length,
    exceptions: exceptions.length,
    ownerDecisionFlips: flips.length,
    newCandidates: newCandidates.length,
    seconds,
    unitsPerSecond: rows.length / seconds,
    prototypeSeconds: 56,
  };
  const report = join(config.lab, 'experiment9-check.json');
  const temp = report + '.tmp';
  await writeFile(
    temp,
    JSON.stringify(
      { summary, exceptions, bandFailures, flips, newCandidates },
      null,
      2,
    ),
    { mode: 0o600 },
  );
  await rename(temp, report);
  return summary;
}
