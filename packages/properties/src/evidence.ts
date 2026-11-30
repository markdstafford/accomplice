import type { ReadDatabase, WriteDatabase } from '@accomplice/store';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { externalRef, externalRefSchema } from './definitions.js';
import { materialRows } from './schema/properties.js';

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
});
export const modelDetails = z.strictObject({
  task: id,
  provider: id,
  model: id,
  profileId: id,
  profileRevision: versionSchema,
});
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
export function getMaterial(
  db: ReadDatabase,
  ref: string,
): Material | undefined {
  return db
    .select()
    .from(materialRows)
    .where(eq(materialRows.materialRef, ref))
    .get();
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
      currentVersion: null,
      deleted: false,
      accessible: false,
      accessEpoch: 0,
      contentVersion: null,
    }
  );
}
export function captureExternal(
  db: ReadDatabase,
  ref: string,
): MaterialEvidence {
  const row = getMaterial(db, externalRef(ref));
  if (!row?.accessible || row.deleted || row.currentVersion === null)
    throw new PropertyAccessError();
  return Object.freeze({
    materialRef: ref,
    observedVersion: row.currentVersion,
    accessEpoch: row.accessEpoch,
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
): boolean {
  const row = getMaterial(db, entry.materialRef);
  if (!row)
    return (
      entry.materialRef.startsWith('property:') &&
      entry.observedVersion === 0 &&
      entry.accessEpoch === 0
    );
  return (
    row.accessible &&
    !row.deleted &&
    row.currentVersion !== null &&
    (!epochs || row.accessEpoch === entry.accessEpoch)
  );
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
        before.contentVersion !== edge.contentVersion)
    )
      throw new Error('Inconsistent property input snapshot');
    this.#direct.set(edge.materialRef, edge);
  }
  require(db: ReadDatabase, ref: string): void {
    if (!this.#direct.has(ref)) this.add(direct(captureExternal(db, ref)));
  }
  inherit(support: readonly Support[]): void {
    for (const edge of support)
      this.#inherited.push({ ...edge, role: 'inherited-access' });
  }
  snapshot(): Support[] {
    return uniqueSupport([...this.#direct.values(), ...this.#inherited]);
  }
}
