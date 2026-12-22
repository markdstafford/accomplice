import { extractPlainText } from '@accomplice/markdown';
import {
  assertSynchronousCallback,
  assertSynchronousResult,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ReadDatabase,
  type Synchronous,
} from '@accomplice/store';
import { and, eq, sql } from 'drizzle-orm';
import {
  referenceTargets,
  type ItemRef,
  type PropertyDefinition,
  type ValueState,
} from './definitions.js';
import {
  captureExternal,
  direct,
  isAccessible,
  PropertyAccessError,
  versionMatches,
  type MaterialEvidence,
} from './evidence.js';
import { nameEvidenceRows, projectionRows } from './schema/properties.js';
import type { Address } from './storage.js';

export type ReadMaterial = <T>(
  ref: string,
  read: (db: ReadDatabase) => Synchronous<T>,
) => T;
export type ReferenceNameProvider = (
  target: ItemRef,
  readMaterial: ReadMaterial,
) => string | null;
type Projection = {
  text: string;
  kind: 'text' | 'name';
  evidence: MaterialEvidence[];
};

export class SearchIndex {
  #provider: ReferenceNameProvider | undefined;
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly visibilityRef: (item: ItemRef) => string,
  ) {}
  register(provider: ReferenceNameProvider): void {
    if (this.#provider || typeof provider !== 'function')
      throw new TypeError('Invalid or duplicate name provider');
    assertSynchronousCallback(provider);
    this.#provider = provider;
  }

  #names(
    db: ReadDatabase,
    addr: Address,
    value: ValueState,
  ): Projection | undefined {
    if (!this.#provider) return;
    const names: string[] = [];
    const evidence = new Map<string, MaterialEvidence>();
    for (const target of referenceTargets(addr.def, value)) {
      const inputs = new Map<string, MaterialEvidence>();
      let live = true;
      let denied = false;
      const read: ReadMaterial = (ref, fn) => {
        if (!live) throw new Error('Name read context is closed');
        try {
          inputs.set(ref, captureExternal(db, ref));
        } catch (error) {
          denied = true;
          throw error;
        }
        assertSynchronousCallback(fn);
        const result = fn(db);
        assertSynchronousResult(result);
        return result;
      };
      try {
        const targetRef = this.visibilityRef(target);
        inputs.set(targetRef, captureExternal(db, targetRef));
        const name = this.#provider(Object.freeze(target), read);
        assertSynchronousResult(name);
        if (name === null || denied) continue;
        if (typeof name !== 'string')
          throw new TypeError('Invalid reference name projection');
        names.push(name);
        for (const [ref, entry] of inputs) evidence.set(ref, entry);
      } catch (error) {
        if (!(error instanceof PropertyAccessError)) throw error;
      } finally {
        live = false;
      }
    }
    if (names.length)
      return {
        text: names.join('\n'),
        kind: 'name',
        evidence: [...evidence.values()],
      };
  }

  remove(
    tx: DatabaseTransaction,
    key: string,
    scope?: PropertyDefinition['scope'],
  ): void {
    const db = this.database.requireTransaction(tx);
    for (const candidate of scope
      ? [scope]
      : (['shared', 'personal'] as const)) {
      const removed = db
        .delete(projectionRows)
        .where(
          and(
            eq(projectionRows.scope, candidate),
            eq(projectionRows.propertyRef, key),
          ),
        )
        .returning({ id: projectionRows.id })
        .get();
      if (removed)
        db.run(sql`DELETE FROM property_text_fts WHERE rowid = ${removed.id}`);
    }
  }

  rebuild(
    tx: DatabaseTransaction,
    addr: Address,
    version: number,
    value: ValueState,
    validatedMarkdown: boolean,
  ): void {
    const db = this.database.requireTransaction(tx);
    this.remove(tx, addr.key, addr.def.scope);
    if (
      value.state !== 'set' ||
      (addr.def.kind === 'text' && addr.def.textProjection === 'none')
    )
      return;
    const projection: Projection | undefined =
      addr.def.kind === 'text'
        ? {
            text:
              validatedMarkdown &&
              addr.def.textProjection === 'validated-markdown'
                ? extractPlainText(value.value as string)
                : (value.value as string),
            kind: 'text',
            evidence: [],
          }
        : addr.def.kind === 'reference' && this.#provider
          ? this.database.read((read) => this.#names(read, addr, value))
          : undefined;
    if (
      !projection ||
      (validatedMarkdown &&
        addr.def.kind === 'text' &&
        addr.def.textProjection === 'validated-markdown' &&
        !projection.text)
    )
      return;

    const { id } = db
      .insert(projectionRows)
      .values({
        scope: addr.def.scope,
        propertyRef: addr.key,
        valueVersion: version,
        kind: projection.kind,
        evidenceCount: projection.evidence.length,
      })
      .returning({ id: projectionRows.id })
      .get();
    db.run(sql`INSERT INTO property_text_fts (rowid, text, scope, property_ref, value_version, kind)
      VALUES (${id}, ${projection.text}, ${addr.def.scope}, ${addr.key}, ${version}, ${projection.kind})`);
    for (const entry of projection.evidence)
      db.insert(nameEvidenceRows)
        .values({ projectionId: id, ...entry })
        .run();
  }

  usingNameMaterial(db: ReadDatabase, ref: string): string[] {
    return db
      .select({ key: projectionRows.propertyRef })
      .from(nameEvidenceRows)
      .innerJoin(
        projectionRows,
        eq(nameEvidenceRows.projectionId, projectionRows.id),
      )
      .where(eq(nameEvidenceRows.materialRef, ref))
      .groupBy(projectionRows.propertyRef)
      .all()
      .map(({ key }) => key);
  }

  matches(db: ReadDatabase, query: string, itemKind: string) {
    if (typeof query !== 'string')
      throw new TypeError('Invalid property search query');
    if (!query.trim()) return [];
    let rows;
    try {
      const prefix = `property:${itemKind}:`;
      rows = db.all<{
        id: number;
        scope: string;
        key: string;
        version: number;
        kind: 'text' | 'name';
        evidenceCount: number;
      }>(sql`SELECT p.id, p.scope, p.property_ref AS key, p.value_version AS version, p.kind,
        p.evidence_count AS evidenceCount FROM property_text_fts f
        INNER JOIN property_projections p ON f.rowid = p.id
          AND f.scope = p.scope AND f.property_ref = p.property_ref
          AND f.value_version = p.value_version AND f.kind = p.kind
        WHERE property_text_fts MATCH ${query}
          AND substr(p.property_ref, 1, length(${prefix})) = ${prefix}`);
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'SQLITE_ERROR' &&
        /fts5:|unterminated string|no such column|syntax error|malformed MATCH/i.test(
          error.message,
        )
      ) {
        // eslint-disable-next-line preserve-caught-error -- SQLite's message can include query tokens.
        throw new TypeError('Invalid property search query');
      }
      throw error;
    }
    return rows.filter((row) => {
      if (row.kind === 'text') return true;
      const evidence = db
        .select()
        .from(nameEvidenceRows)
        .where(eq(nameEvidenceRows.projectionId, row.id))
        .all();
      return (
        evidence.length === row.evidenceCount &&
        evidence.every(
          (entry) =>
            isAccessible(db, entry) && versionMatches(db, direct(entry)),
        )
      );
    });
  }
}
