import { and, asc, eq, gt, lte } from 'drizzle-orm';
import { z } from 'zod';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
  Synchronous,
} from './database.js';
import { changeLogRows, meta } from './schema/core.js';

const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
const envelope = z.strictObject({
  kind: identifier,
  subjectKind: identifier,
  subjectId: identifier,
  viewHints: z.array(identifier).nullish(),
  withdrawal: z.boolean().optional(),
  requiresResnapshot: z.boolean().optional(),
  data: z.record(z.string(), z.unknown()),
});

type Field = 'id' | 'ids' | readonly [string, ...string[]];
export type ChangeEntry = z.input<typeof envelope>;
export type ChangeRow = typeof changeLogRows.$inferSelect;
type Listener = (head: number) => void;

export class ChangeLog {
  readonly #schemas = new Map<string, z.ZodType<Record<string, unknown>>>();
  readonly #writers = new Set<
    (tx: DatabaseTransaction, change: Omit<ChangeRow, 'committedAt'>) => void
  >();
  readonly #listeners = new Set<Listener>();

  constructor(private readonly database: ApplicationDatabase) {}

  /** Only identifiers, lists of identifiers, and closed change-kind enums. */
  registerKind(kind: string, fields: Readonly<Record<string, Field>>): void {
    identifier.parse(kind);
    if (this.#schemas.has(kind)) throw new Error('Duplicate change kind');
    const shape: Record<string, z.ZodType> = Object.create(null);
    for (const [key, rule] of Object.entries(fields)) {
      identifier.parse(key);
      shape[key] =
        rule === 'id'
          ? identifier
          : rule === 'ids'
            ? z.array(identifier)
            : z.enum(z.tuple([identifier], identifier).parse(rule));
    }
    this.#schemas.set(kind, z.strictObject(shape));
  }

  validate(entry: ChangeEntry): Omit<ChangeRow, 'position' | 'committedAt'> {
    const value = envelope.parse(entry);
    const schema = this.#schemas.get(value.kind);
    if (!schema) throw new Error('Unknown change kind');
    return {
      ...value,
      viewHints: value.viewHints ?? null,
      withdrawal: value.withdrawal ?? false,
      requiresResnapshot: value.requiresResnapshot ?? false,
      data: schema.parse(value.data),
    };
  }

  /** Let dependent projections schedule work in the transaction that changes their inputs. */
  onRecord(
    listener: (
      tx: DatabaseTransaction,
      change: Omit<ChangeRow, 'committedAt'>,
    ) => void,
  ): void {
    this.#writers.add(listener);
  }

  /** @internal The change has a reserved position but is not committed. */
  recorded(
    tx: DatabaseTransaction,
    change: Omit<ChangeRow, 'committedAt'>,
  ): void {
    for (const write of this.#writers) write(tx, change);
  }

  head(): number {
    return this.snapshot((_db, head) => head);
  }

  oldestRetained(): number {
    return this.database.readCommitted(
      (db) =>
        db.select({ oldest: meta.changeLogOldestRetained }).from(meta).get()!
          .oldest,
    );
  }

  readAfter(position: number, limit: number): ChangeRow[] {
    if (
      !Number.isSafeInteger(position) ||
      position < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1
    )
      throw new RangeError('Invalid change log range');
    return this.database.readCommitted((db) =>
      db
        .select()
        .from(changeLogRows)
        .where(gt(changeLogRows.position, position))
        .orderBy(asc(changeLogRows.position))
        .limit(limit)
        .all(),
    );
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** @internal Capture the receivers at commit, before a listener can reenter the writer. */
  notification(head: number): () => void {
    const listeners = [...this.#listeners];
    return () => {
      for (const listener of listeners) {
        try {
          const result: unknown = listener(head);
          if (result instanceof Promise) void result.catch(() => undefined);
        } catch {
          /* Wake listeners cannot affect the writer. */
        }
      }
    };
  }

  /** Drop one expired prefix, returning whether another batch is necessary. */
  prune(tx: DatabaseTransaction, cutoff: number, limit: number): boolean {
    const db = this.database.requireTransaction(tx);
    if (
      !Number.isSafeInteger(cutoff) ||
      !Number.isSafeInteger(limit) ||
      limit < 1
    )
      throw new RangeError('Invalid retention range');
    const rows = db
      .select({
        position: changeLogRows.position,
        time: changeLogRows.committedAt,
      })
      .from(changeLogRows)
      .orderBy(asc(changeLogRows.position))
      .limit(limit + 1)
      .all();
    const last = rows
      .slice(0, limit)
      .filter(({ time }) => time < cutoff)
      .at(-1);
    if (last) {
      db.delete(changeLogRows)
        .where(lte(changeLogRows.position, last.position))
        .run();
      db.update(meta)
        .set({ changeLogOldestRetained: last.position + 1 })
        .run();
    }
    return rows[limit] !== undefined && rows[limit].time < cutoff;
  }

  /** Head and arbitrary snapshot reads in the same SQLite read transaction. */
  snapshot<T>(read: (db: ReadDatabase, head: number) => Synchronous<T>): T {
    return this.database.readCommitted((db): Synchronous<T> =>
      read(db, db.select({ head: meta.changeLogHead }).from(meta).get()!.head),
    );
  }
}

/** Helpers for publication: all reads must share the caller's WAL snapshot. */
export function readLogHead(db: ReadDatabase) {
  return db
    .select({
      databaseId: meta.databaseId,
      head: meta.changeLogHead,
      oldestRetained: meta.changeLogOldestRetained,
    })
    .from(meta)
    .get()!;
}

export function readLogPage(
  db: ReadDatabase,
  after: number,
  limit: number,
): ChangeRow[] {
  return db
    .select()
    .from(changeLogRows)
    .where(gt(changeLogRows.position, after))
    .orderBy(asc(changeLogRows.position))
    .limit(limit)
    .all();
}

export function readLogEntry(db: ReadDatabase, position: number) {
  return db
    .select()
    .from(changeLogRows)
    .where(eq(changeLogRows.position, position))
    .get();
}

export function readLogRange(
  db: ReadDatabase,
  after: number,
  head: number,
): ChangeRow[] {
  return db
    .select()
    .from(changeLogRows)
    .where(
      and(gt(changeLogRows.position, after), lte(changeLogRows.position, head)),
    )
    .orderBy(asc(changeLogRows.position))
    .all();
}

export function logRequiresResnapshot(
  db: ReadDatabase,
  after: number,
  head: number,
): boolean {
  return (
    db
      .select({ position: changeLogRows.position })
      .from(changeLogRows)
      .where(
        and(
          eq(changeLogRows.requiresResnapshot, true),
          gt(changeLogRows.position, after),
          lte(changeLogRows.position, head),
        ),
      )
      .get() !== undefined
  );
}
