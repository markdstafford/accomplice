import { createHash } from 'node:crypto';
import type { ReadDatabase, WriteDatabase } from '@accomplice/store';
import { eq, inArray, placeholder } from 'drizzle-orm';
import { z } from 'zod';
import { externalRef, externalRefSchema } from './definitions.js';
import { materialRows, materialSourceGates } from './schema/properties.js';

export const versionSchema = z.number().int().nonnegative();
const time = z.number().int();
const id = z.string().min(1);
export const sourceDetails = z.strictObject({
  sourceId: id,
  recordRef: externalRefSchema,
  lastReportedAt: time,
});
export const ruleDetails = z.strictObject({
  ruleId: id,
  ruleVersion: versionSchema,
  basis: z.string().optional(),
});
const modelRoute = z.strictObject({
  task: id,
  provider: id,
  model: id,
  profileId: id,
  profileRevision: versionSchema,
  /** The provider and model. Absent on results saved before it was recorded. */
  identity: id.optional(),
});
const inputFingerprint = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .optional();
type Producer = Pick<
  z.infer<typeof modelRoute>,
  'profileId' | 'profileRevision' | 'identity'
>;
/** The model a step would use now. */
export type ModelRecipeRoute = Producer & {
  identity: string;
  /** Whether the same provider and model made this saved result. */
  made(saved: Producer): boolean;
};

export function modelRecipeFingerprint(
  task: string,
  version: number,
  producer: Producer,
  prompt: string,
  referenceTargets?: readonly string[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        task,
        version,
        ...(producer.identity === undefined
          ? [producer.profileId, producer.profileRevision]
          : [producer.identity]),
        prompt,
        ...(referenceTargets === undefined ? [] : [referenceTargets]),
      ]),
    )
    .digest('hex');
}

/** Would running the recipe again with this model repeat a saved result? */
export const recipeUnchanged = <
  T extends Producer & { inputFingerprint?: string | undefined },
>(
  route: ModelRecipeRoute,
  saved: T,
  fingerprint: (producer: Producer) => string,
): saved is T & { inputFingerprint: string } =>
  saved.inputFingerprint !== undefined &&
  route.made(saved) &&
  fingerprint(saved) === saved.inputFingerprint;

const coverage = z.strictObject({
  excerpts: z.array(
    z.strictObject({
      id: z.uuid(),
      bodyRevision: z.strictObject({
        kind: z.enum(['original', 'edited', 'deleted', 'inferred-deleted']),
        observation: z.int().positive().optional(),
        edited: z.string().optional(),
        revision: z.string().optional(),
      }),
      sourceExtent: z.int().positive(),
      partial: z.boolean(),
    }),
  ),
  missingNormalized: versionSchema,
  unusable: versionSchema,
  omitted: versionSchema,
});
export type ConversationCoverage = z.infer<typeof coverage>;

export const conversationModelDetails = modelRoute.extend({
  promptVersion: z.int().positive(),
  inputFingerprint,
  coverage: coverage
    .extend({ excerpts: coverage.shape.excerpts.min(1) })
    .optional(),
  messagesRead: z
    .array(z.strictObject({ id: z.uuid(), version: versionSchema }))
    .min(1),
});
export const outcomeModelDetails = modelRoute.extend({
  task: z.literal('outcome-evidence'),
  inputFingerprint,
  witnessSelector: z
    .array(
      z.strictObject({
        kind: z.enum(['message', 'activity']),
        id: z.uuid(),
      }),
    )
    .max(8)
    .optional(),
  promptVersion: z.int().positive(),
  inputsRead: z.array(
    z.strictObject({
      kind: z.enum(['message', 'activity']),
      id: z.uuid(),
      version: versionSchema,
      excerptLength: versionSchema,
      actor: z.boolean(),
      edited: z.boolean(),
      reactions: versionSchema.optional(),
    }),
  ),
  outcomeVersion: versionSchema.optional(),
  outcomeExcerptLength: versionSchema.optional(),
});
export const attentionMessagesRead = z.array(
  z.strictObject({
    id: z.uuid(),
    version: versionSchema,
    tombstone: z.literal(true).optional(),
  }),
);
export const attentionCoverage = coverage.extend({
  priorDescriptions: z.array(
    z.strictObject({
      id: z.uuid(),
      revision: versionSchema,
      support: z.array(
        z.strictObject({
          materialRef: id,
          observedVersion: versionSchema,
          accessEpoch: versionSchema,
          sourceGateGeneration: versionSchema.optional(),
          visibilityEpoch: versionSchema.optional(),
        }),
      ),
    }),
  ),
});
export type AttentionCoverage = z.infer<typeof attentionCoverage>;
export const asksModelDetails = modelRoute.extend({
  task: z.literal('asks'),
  routingKey: z.literal('attention'),
  /** Which asks recipe made it. Absent on results saved before it was recorded. */
  mode: z.enum(['generate', 'check']).optional(),
  promptVersion: z.int().positive(),
  inputFingerprint,
  coverage: attentionCoverage.optional(),
  messagesRead: attentionMessagesRead,
});
export type AsksModelDetails = z.infer<typeof asksModelDetails>;
export const modelDetails = z.union([
  modelRoute,
  conversationModelDetails,
  outcomeModelDetails,
  asksModelDetails,
]);
export type OutcomeModelDetails = z.infer<typeof outcomeModelDetails>;
export type ConversationModelDetails = z.infer<typeof conversationModelDetails>;
export const userDetails = z.strictObject({
  setAt: time,
  note: z.string().optional(),
});
export type SourceDetails = z.infer<typeof sourceDetails>;
export type RuleDetails = z.infer<typeof ruleDetails>;
export type ModelDetails = z.infer<typeof modelDetails>;
export type UserDetails = z.infer<typeof userDetails>;
export type OriginDetails =
  SourceDetails | RuleDetails | ModelDetails | UserDetails;

export interface MaterialEvidence {
  readonly materialRef: string;
  readonly observedVersion: number;
  readonly accessEpoch: number;
  readonly sourceGateGeneration?: number | undefined;
  readonly visibilityEpoch?: number | undefined;
}
export type Support = MaterialEvidence & {
  readonly role: 'direct' | 'inherited-access' | 'withdrawn-hint';
  readonly contentVersion: number | null;
};
type Material = typeof materialRows.$inferSelect;
export class PropertyAccessError extends Error {
  constructor() {
    super('Property access denied');
  }
}
function materialLookup(db: ReadDatabase) {
  return db
    .select()
    .from(materialRows)
    .where(eq(materialRows.materialRef, placeholder('ref')))
    .prepare();
}
// A snapshot checks many property values and often revisits the same material.
// Reuse the statement within the database scope, never the rows or access results.
const materialLookups = new WeakMap<
  ReadDatabase,
  ReturnType<typeof materialLookup>
>();
export function getMaterial(
  db: ReadDatabase,
  ref: string,
): Material | undefined {
  let lookup = materialLookups.get(db);
  if (!lookup) {
    lookup = materialLookup(db);
    materialLookups.set(db, lookup);
  }
  return lookup.get({ ref });
}
export function putMaterial(db: WriteDatabase, row: Material): void {
  db.insert(materialRows)
    .values(row)
    .onConflictDoUpdate({ target: materialRows.materialRef, set: row })
    .run();
}
export function propertyClock(db: ReadDatabase, ref: string): Material {
  return (
    getMaterial(db, ref) ?? {
      materialRef: ref,
      sourceId: null,
      visibilityRef: null,
      currentVersion: 0,
      deleted: false,
      accessible: true,
      accessEpoch: 0,
      contentVersion: 0,
    }
  );
}
export function externalClock(db: ReadDatabase, ref: string): Material {
  return (
    getMaterial(db, ref) ?? {
      materialRef: ref,
      sourceId: null,
      visibilityRef: null,
      currentVersion: null,
      deleted: false,
      accessible: false,
      accessEpoch: 0,
      contentVersion: null,
    }
  );
}
export function materialSourceHeld(
  db: ReadDatabase,
  sourceId: string,
): boolean {
  return materialGate(db, sourceId)?.held ?? false;
}

export function materialGate(db: ReadDatabase, sourceId: string | null) {
  if (sourceId === null) return;
  return db
    .select()
    .from(materialSourceGates)
    .where(eq(materialSourceGates.sourceId, sourceId))
    .get();
}
export const gateOpen = (
  gate:
    | Pick<
        NonNullable<ReturnType<typeof materialGate>>,
        'held' | 'validFrom' | 'monotonicFrom' | 'validUntil'
      >
    | undefined,
  now = Date.now(),
  mono = Number(process.hrtime.bigint() / 1_000_000n),
) => {
  if (!gate) return true;
  if (gate.held) return false;
  if (
    gate.validFrom === null ||
    gate.monotonicFrom === null ||
    gate.validUntil === null
  )
    return true;
  const elapsed = now - gate.validFrom;
  const monotonic = mono - gate.monotonicFrom;
  return (
    elapsed >= 0 &&
    monotonic >= 0 &&
    now <= gate.validUntil &&
    monotonic <= gate.validUntil - gate.validFrom &&
    Math.abs(elapsed - monotonic) <= 1000
  );
};
function visibility(db: ReadDatabase, row: Material) {
  return row.visibilityRef ? getMaterial(db, row.visibilityRef) : undefined;
}
/** Material inputs scoped to one synchronous read, including known-missing keys. */
export function readMaterials(db: ReadDatabase, refs: Iterable<string>) {
  const material = new Map<string, Material>();
  const load = (keys: string[]) => {
    for (let i = 0; i < keys.length; i += 512)
      for (const row of db
        .select()
        .from(materialRows)
        .where(inArray(materialRows.materialRef, keys.slice(i, i + 512)))
        .all())
        material.set(row.materialRef, row);
  };
  const keys = new Set(refs);
  load([...keys]);
  const parents = new Set(
    [...material.values()].flatMap(({ visibilityRef }) =>
      visibilityRef && !keys.has(visibilityRef) ? [visibilityRef] : [],
    ),
  );
  load([...parents]);
  const gates = new Map<string, NonNullable<ReturnType<typeof materialGate>>>();
  const sources = [
    ...new Set(
      [...material.values()].flatMap(({ sourceId }) =>
        sourceId ? [sourceId] : [],
      ),
    ),
  ];
  for (let i = 0; i < sources.length; i += 512)
    for (const gate of db
      .select()
      .from(materialSourceGates)
      .where(inArray(materialSourceGates.sourceId, sources.slice(i, i + 512)))
      .all())
      gates.set(gate.sourceId, gate);
  return {
    material: (ref: string) => material.get(ref),
    gate: (sourceId: string | null) =>
      sourceId === null ? undefined : gates.get(sourceId),
  };
}

type MaterialRead = ReturnType<typeof readMaterials>;

export function captureExternal(
  db: ReadDatabase,
  ref: string,
  trustedWrite = false,
  lastKnown = false,
  batch?: MaterialRead,
  lookup?: (ref: string) => void,
): MaterialEvidence {
  const key = externalRef(ref);
  lookup?.(key);
  const row = batch ? batch.material(key) : getMaterial(db, key);
  if (!row?.accessible || row.deleted || row.currentVersion === null)
    throw new PropertyAccessError();
  const gate =
    trustedWrite || lastKnown
      ? undefined
      : batch
        ? batch.gate(row.sourceId)
        : materialGate(db, row.sourceId);
  if (row.visibilityRef) lookup?.(row.visibilityRef);
  const parent = batch
    ? row.visibilityRef
      ? batch.material(row.visibilityRef)
      : undefined
    : visibility(db, row);
  if (
    (row.visibilityRef && (!parent?.accessible || parent.deleted)) ||
    (!trustedWrite && !lastKnown && !gateOpen(gate))
  )
    throw new PropertyAccessError();
  return Object.freeze({
    materialRef: ref,
    observedVersion: row.currentVersion,
    accessEpoch: row.accessEpoch,
    ...(!trustedWrite && !lastKnown && gate
      ? { sourceGateGeneration: gate.generation }
      : {}),
    ...(!trustedWrite && parent ? { visibilityEpoch: parent.accessEpoch } : {}),
  });
}
export function captureProperty(db: ReadDatabase, ref: string): Support {
  const row = propertyClock(db, ref);
  return {
    materialRef: ref,
    observedVersion: row.currentVersion!,
    contentVersion: row.contentVersion!,
    accessEpoch: row.accessEpoch,
    role: 'direct',
  };
}
export function direct(evidence: MaterialEvidence): Support {
  return { ...evidence, role: 'direct', contentVersion: null };
}
export function isAccessible(
  db: ReadDatabase,
  entry: MaterialEvidence,
  epochs = true,
  trustedWrite = false,
  batch?: MaterialRead,
): boolean {
  const row = batch
    ? batch.material(entry.materialRef)
    : getMaterial(db, entry.materialRef);
  if (!row)
    return (
      entry.materialRef.startsWith('property:') &&
      entry.observedVersion === 0 &&
      entry.accessEpoch === 0
    );
  const gate = trustedWrite
    ? undefined
    : batch
      ? batch.gate(row.sourceId)
      : materialGate(db, row.sourceId);
  const parent = batch
    ? row.visibilityRef
      ? batch.material(row.visibilityRef)
      : undefined
    : visibility(db, row);
  return (
    (trustedWrite ||
      (gateOpen(gate) &&
        (entry.sourceGateGeneration === undefined ||
          entry.sourceGateGeneration === gate?.generation))) &&
    (!row.visibilityRef ||
      (!!parent?.accessible &&
        !parent.deleted &&
        (entry.visibilityEpoch === undefined ||
          entry.visibilityEpoch === parent.accessEpoch))) &&
    row.accessible &&
    !row.deleted &&
    row.currentVersion !== null &&
    (!epochs || row.accessEpoch === entry.accessEpoch)
  );
}
export function captureGate(db: ReadDatabase, edge: Support): Support {
  const material = getMaterial(db, edge.materialRef);
  const gate = material ? materialGate(db, material.sourceId) : undefined;
  if (!gateOpen(gate)) throw new PropertyAccessError();
  const parent = material ? visibility(db, material) : undefined;
  return {
    ...edge,
    ...(gate ? { sourceGateGeneration: gate.generation } : {}),
    ...(parent ? { visibilityEpoch: parent.accessEpoch } : {}),
  };
}
/** The embedding ledger records exact clocks, not freshness hints. */
export function materialEvidenceCurrent(
  db: ReadDatabase,
  entry: MaterialEvidence,
): boolean {
  const row = getMaterial(db, entry.materialRef);
  return (
    !!row &&
    row.accessible &&
    !row.deleted &&
    row.accessEpoch === entry.accessEpoch &&
    row.currentVersion === entry.observedVersion
  );
}

export function versionMatches(db: ReadDatabase, entry: Support): boolean {
  if (entry.contentVersion !== null)
    return (
      propertyClock(db, entry.materialRef).contentVersion ===
      entry.contentVersion
    );
  return (
    getMaterial(db, entry.materialRef)?.currentVersion === entry.observedVersion
  );
}
export function nextVersion(version: number): number {
  const next = version + 1;
  if (!Number.isSafeInteger(next))
    throw new RangeError('Property version overflow');
  return next;
}
export function uniqueSupport(support: readonly Support[]): Support[] {
  const unique = new Map<string, Support>();
  for (const edge of support) {
    const key = JSON.stringify([
      edge.materialRef,
      edge.role,
      edge.observedVersion,
      edge.accessEpoch,
    ]);
    if (edge.contentVersion !== null || !unique.has(key)) unique.set(key, edge);
  }
  return [...unique.values()];
}

export class ReadSet {
  readonly #direct = new Map<string, Support>();
  readonly #inherited: Support[] = [];

  add(edge: Support): void {
    const before = this.#direct.get(edge.materialRef);
    if (
      before &&
      (before.observedVersion !== edge.observedVersion ||
        before.accessEpoch !== edge.accessEpoch ||
        before.sourceGateGeneration !== edge.sourceGateGeneration ||
        before.visibilityEpoch !== edge.visibilityEpoch ||
        before.contentVersion !== edge.contentVersion)
    )
      throw new Error('Inconsistent property input snapshot');
    this.#direct.set(edge.materialRef, edge);
  }
  require(db: ReadDatabase, ref: string, trustedWrite = false): void {
    if (!this.#direct.has(ref))
      this.add(direct(captureExternal(db, ref, trustedWrite)));
  }
  inherit(support: readonly Support[]): void {
    for (const edge of support)
      this.#inherited.push({ ...edge, role: 'inherited-access' });
  }
  snapshot(): Support[] {
    return uniqueSupport([...this.#direct.values(), ...this.#inherited]);
  }
}
