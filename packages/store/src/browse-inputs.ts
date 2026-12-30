import { sql } from 'drizzle-orm';
import type { ReadDatabase } from './database.js';

const capacity = 8192;
const kinds = {
  row: 2,
  member: 3,
  membership: 3,
  place: 1,
  grant: 3,
  message: 1,
  account: 1,
  'account-grant': 2,
  evidence: 1,
  material: 1,
  global: 0,
} as const;
export type BrowseInputKind = keyof typeof kinds;
export type BrowseInputLookup = (
  kind: BrowseInputKind,
  ...parts: string[]
) => void;
export function browseInputKey(kind: BrowseInputKind, ...parts: string[]) {
  return kind + ':' + JSON.stringify(parts);
}

/** Undefined (including a pre-upgrade schema) is never a reusable revision. */
export function browseInputRevision(db: ReadDatabase): bigint | undefined {
  try {
    const row = db.get<{ seq: string }>(
      sql`SELECT CAST(revision AS TEXT) AS seq FROM browse_input_revision WHERE id = 1`,
    );
    return row && /^(0|[1-9]\d*)$/.test(row.seq) ? BigInt(row.seq) : undefined;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === 'no such table: browse_input_revision'
    )
      return;
    throw error;
  }
}

export function browseInputPage(
  db: ReadDatabase,
  after: bigint,
  through: bigint,
) {
  if (after > through || through - after > BigInt(capacity)) return;
  const count = Math.min(128, Number(through - after));
  if (!count) return [];
  let rows;
  try {
    rows = db.all<{ seq: string; kind: string; key: string }>(sql`
      SELECT CAST(sequence AS TEXT) AS seq, kind, key
      FROM browse_input_changes
      WHERE sequence > ${after} AND sequence <= ${through}
      ORDER BY sequence LIMIT ${count}
    `);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === 'no such table: browse_input_changes'
    )
      return;
    throw error;
  }
  if (rows.length !== count) return;
  const result: { kind: BrowseInputKind; parts: string[] }[] = [];
  for (const [i, { seq, kind, key }] of rows.entries()) {
    if (seq !== String(after + BigInt(i + 1)) || !Object.hasOwn(kinds, kind))
      return;
    let parts: unknown;
    try {
      parts = JSON.parse(key);
    } catch {
      return;
    }
    const type = kind as BrowseInputKind;
    if (
      !Array.isArray(parts) ||
      parts.length !== kinds[type] ||
      !parts.every((part): part is string => typeof part === 'string')
    )
      return;
    result.push({ kind: type, parts });
  }
  return result;
}
