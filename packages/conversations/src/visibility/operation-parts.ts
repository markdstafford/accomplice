import { and, asc, eq, gt, lte, sql } from 'drizzle-orm';
import { continueWith, type Jobs } from '@accomplice/jobs';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import {
  conversationHistory as ledger,
  conversationOperationConversion as conversion,
  conversationOperationParts as parts,
} from '../schema/conversations.js';
import type { Delta } from './facts.js';
import { currentConversationBinding } from './read-port.js';
import { refreshCut, replayNormalizationHold } from './cuts.js';

type Key = string | number;
type Frame = {
  kind: 'object' | 'array';
  next: 'entry' | 'value' | 'comma';
  entry: Key;
};
export type DeltaCursor = { offset: number; frames: Frame[] };
export type DeltaPartValue =
  | { kind: 'container'; container: Frame['kind'] }
  | { kind: 'value'; value: unknown };
type Part = Omit<typeof parts.$inferInsert, 'sequence'>;
type Fetch = (offset: number, length: number) => Buffer;
const sliceBytes = 4096;
const stepBytes = 48 * 1024;
const leafBytes = 32 * 1024;
const maxStepRecords = 100;
const stepCpuMicros = 20_000;
const decode = (bytes: Buffer): unknown => JSON.parse(bytes.toString('utf8'));
const initial = (): DeltaCursor => ({ offset: 0, frames: [] });
const ascii = (char: string) => char.charCodeAt(0);
const ws = (b: number | undefined) =>
  b === 32 || b === 10 || b === 13 || b === 9;

// Offset counts bytes; a slice may break in a multibyte scalar.
class Bytes {
  #start = -1;
  #bytes: Buffer = Buffer.alloc(0);

  constructor(private fetch: Fetch) {}

  at(offset: number): number | undefined {
    if (offset < this.#start || offset >= this.#start + this.#bytes.length) {
      this.#start = offset;
      this.#bytes = this.fetch(offset, sliceBytes);
    }
    return this.#bytes[offset - this.#start];
  }

  decode(from: number, to: number): unknown {
    const bytes =
      from >= this.#start && to <= this.#start + this.#bytes.length
        ? this.#bytes.subarray(from - this.#start, to - this.#start)
        : this.fetch(from, to - from);
    return decode(bytes);
  }
}

function endOfValue(bytes: Bytes, from: number): number {
  let depth = 0;
  let quoted = false;
  let escape = false;
  const rootString = bytes.at(from) === ascii('"');
  for (let offset = from; offset < from + leafBytes; offset++) {
    const c = bytes.at(offset);
    if (c === undefined) throw new Error('Incomplete operation part');
    if (quoted) {
      if (escape) escape = false;
      else if (c === 92) escape = true;
      else if (c === ascii('"')) {
        quoted = false;
        if (rootString) return offset + 1;
      }
    } else if (c === ascii('"')) quoted = true;
    else if (c === ascii('{') || c === ascii('[')) depth++;
    else if (c === ascii('}') || c === ascii(']')) {
      if (depth === 0) return offset;
      if (!--depth) return offset + 1;
    } else if (depth === 0 && (ws(c) || c === ascii(','))) return offset;
  }
  // Delta leaves are small references, not entire cohorts or bundles.
  throw new Error('Oversized operation part');
}

const containers = new Set([
  'access',
  'facts',
  'proofs',
  'removedProofs',
  'withdrawnCuts',
  'closed',
  'opened',
  'modelCuts',
]);

function expand(path: Key[]) {
  if (!path.length) return true;
  const [field, , nested] = path;
  if (path.length === 1) return containers.has(field as string);
  if (field !== 'opened' && field !== 'modelCuts') return false;
  if (path.length === 2) return true; // Edge or model cut.
  return path.length === 3
    ? nested === 'left' ||
        nested === 'right' ||
        nested === 'cohort' ||
        nested === 'proof'
    : path.length === 4 && nested === 'proof'; // Witness bundle.
}

/** A checkpoint ends between parts, including inside an edge or cohort. */
export function scanDelta(
  fetch: Fetch,
  cursor: DeltaCursor,
  maxRecords: number,
  shouldYield: () => boolean = () => false,
  bytesBudget = stepBytes,
) {
  let { offset } = cursor;
  const frames = cursor.frames.map((frame) => ({ ...frame }));
  const origin = offset;
  const bytes = new Bytes(fetch);
  const rows: Part[] = [];
  let done = false;
  while (
    rows.length < maxRecords &&
    (!rows.length || !shouldYield()) &&
    offset - origin < bytesBudget
  ) {
    const b = bytes.at(offset);
    if (b === undefined) throw new Error('Missing operation value');
    if (ws(b)) {
      offset++;
      continue;
    }
    const frame = frames.at(-1);
    if (frame && b === ascii(frame.kind === 'object' ? '}' : ']')) {
      if (frame.next === 'value') throw new Error('Incomplete operation field');
      frames.pop();
      offset++;
      if (!frames.length) {
        done = true;
        break;
      }
      continue;
    }
    if (frame?.next === 'comma') {
      if (b !== ascii(',')) throw new Error('Invalid operation separator');
      offset++;
      if (frame.kind === 'array') frame.entry = (frame.entry as number) + 1;
      frame.next = 'entry';
      continue;
    }
    if (frame?.kind === 'object' && frame.next === 'entry') {
      if (b !== ascii('"')) throw new Error('Invalid operation field');
      const end = endOfValue(bytes, offset);
      frame.entry = bytes.decode(offset, end) as string;
      offset = end;
      while (offset - end < sliceBytes && ws(bytes.at(offset))) offset++;
      if (bytes.at(offset++) !== ascii(':'))
        throw new Error('Invalid operation field separator');
      frame.next = 'value';
      continue;
    }
    const path = frames.map(({ entry }) => entry);
    const start = offset;
    if (frame) frame.next = 'comma';
    if (expand(path) && (b === ascii('{') || b === ascii('['))) {
      const kind = b === ascii('{') ? 'object' : 'array';
      frames.push({ kind, next: 'entry', entry: kind === 'object' ? '' : 0 });
      offset++;
      if (path.length)
        rows.push({
          kind: String(path[0]),
          path: path.slice(1),
          offset: start,
          value: { kind: 'container', container: kind },
        });
    } else {
      if (!frame) throw new Error('Invalid operation root');
      offset = endOfValue(bytes, offset);
      rows.push({
        kind: String(path[0]),
        path: path.slice(1),
        offset: start,
        value: { kind: 'value', value: bytes.decode(start, offset) },
      });
    }
  }
  return { rows, cursor: { offset, frames }, done };
}

export function restoreDelta(
  rows: readonly Pick<Part, 'kind' | 'path' | 'value'>[],
): Delta {
  const root: Record<Key, unknown> = Object.create(null);
  for (const { kind, path, value } of rows) {
    let parent = root;
    if (path.length) {
      parent = root[kind] as typeof root;
      for (const piece of path.slice(0, -1))
        parent = parent[piece] as typeof root;
    }
    parent[path.at(-1) ?? kind] =
      value.kind === 'value'
        ? value.value
        : value.container === 'object'
          ? Object.create(null)
          : [];
  }
  return root as Delta;
}

const progress = (db: ReadDatabase) =>
  db.select().from(conversion).where(eq(conversion.key, 1)).get();

function prepare(db: ReadDatabase) {
  const base = progress(db);
  let completed = base?.completed ?? 0;
  let operation = base?.operation ?? null;
  let cursor = base?.cursor ?? initial();
  const rows: (typeof parts.$inferInsert)[] = [];
  let scanned = 0;
  let bytesLeft = stepBytes;
  const start = process.threadCpuUsage();
  const expired = () => {
    const cpu = process.threadCpuUsage(start);
    return cpu.user + cpu.system >= stepCpuMicros;
  };
  for (
    ;
    bytesLeft > 0 && rows.length + scanned + 1 < maxStepRecords;
    scanned++
  ) {
    if (scanned && expired()) break;
    operation ??=
      db
        .select({ sequence: ledger.sequence })
        .from(ledger)
        .where(gt(ledger.sequence, completed))
        .orderBy(asc(ledger.sequence))
        .limit(1)
        .get()?.sequence ?? null;
    if (operation === null) break;
    const sequence = operation;
    const fetch = (offset: number, length: number) =>
      db.get<{
        chunk: Buffer;
      }>(sql`SELECT substr(CAST(delta AS BLOB), ${offset + 1}, ${length}) AS chunk
        FROM ${ledger} WHERE ${ledger.sequence} = ${sequence}`)!.chunk;
    const step = scanDelta(
      fetch,
      cursor,
      maxStepRecords - scanned - rows.length - 1,
      expired,
      bytesLeft,
    );
    bytesLeft -= step.cursor.offset - cursor.offset;
    for (const row of step.rows) rows.push({ ...row, sequence });
    cursor = step.cursor;
    if (!step.done) break;
    completed = sequence;
    operation = null;
    cursor = initial();
  }
  return { base, rows, next: { key: 1, completed, operation, cursor } };
}

const type = 'conversations.normalize';
const work = { type, key: type + ':ledger', payload: {} };
export const normalizeReplayKey = work.key;

export function registerOperationConversion(jobs: Jobs) {
  jobs.defineJobType({
    type,
    payload: z.strictObject({}),
    priorityClass: 'background',
    debounceMs: 0,
    maxWaitMs: 0,
    onLeaseExpired: 'reclaim',
    retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
    handler(ctx) {
      ctx.signal.throwIfAborted();
      const batch = ctx.read(prepare);
      ctx.signal.throwIfAborted();
      ctx.commitIfCurrent(
        {
          accessIntact: () => true,
          inputsUnchanged: () => true,
          notSuperseded: (db) => {
            const current = progress(db);
            return (
              current?.completed === batch.base?.completed &&
              current?.operation === batch.base?.operation &&
              current?.cursor.offset === batch.base?.cursor.offset
            );
          },
        },
        (tx) => {
          if (batch.rows.length) tx.db.insert(parts).values(batch.rows).run();
          if (
            batch.base?.completed !== batch.next.completed ||
            batch.next.operation !== null
          )
            tx.db
              .insert(conversion)
              .values(batch.next)
              .onConflictDoUpdate({ target: conversion.key, set: batch.next })
              .run();
          const binding = currentConversationBinding(tx.db);
          const target = binding && refreshCut(tx.db, binding)?.target;
          if (
            target != null &&
            target > (batch.base?.completed ?? 0) &&
            target <= batch.next.completed
          )
            jobs.unblock(tx, replayNormalizationHold);
          if (operationConversionPending(tx.db)) return continueWith({});
        },
      );
    },
  });
  jobs.registerRecovery((tx) => scheduleOperationConversion(jobs, tx));
}

function operationConversionPending(db: ReadDatabase) {
  return !!db
    .select({ sequence: ledger.sequence })
    .from(ledger)
    .where(gt(ledger.sequence, progress(db)?.completed ?? 0))
    .limit(1)
    .get();
}

export function scheduleOperationConversion(
  jobs: Jobs,
  tx: DatabaseTransaction,
) {
  if (!jobs.hasObligation(tx, work.key) && operationConversionPending(tx.db))
    jobs.enqueue(tx, work);
}

export function operationPartsReady(db: ReadDatabase, through: number) {
  return (progress(db)?.completed ?? 0) >= through;
}

export type OperationPartCursor = { sequence: number; offset: number };

/** Read one normalized operation page, never a partial conversion or a raw
 * delta. Keep the outer completed sequence separate from the part offset. */
export function readOperationPartPage(
  db: ReadDatabase,
  completed: number,
  target: number,
  cursor?: OperationPartCursor,
) {
  const header = db
    .select({ sequence: ledger.sequence, id: ledger.id, kind: ledger.kind })
    .from(ledger)
    .where(
      and(
        cursor
          ? eq(ledger.sequence, cursor.sequence)
          : gt(ledger.sequence, completed),
        lte(ledger.sequence, target),
      ),
    )
    .orderBy(asc(ledger.sequence))
    .limit(1)
    .get();
  if (!header) return { kind: 'end' } as const;
  const { sequence } = header;
  if ((progress(db)?.completed ?? 0) < sequence)
    return { kind: 'converting', sequence } as const;
  const batch = db
    .select()
    .from(parts)
    .where(
      and(
        eq(parts.sequence, sequence),
        cursor && gt(parts.offset, cursor.offset),
      ),
    )
    .orderBy(asc(parts.offset))
    .limit(maxStepRecords)
    .all();
  const done =
    batch.length < maxStepRecords ||
    !db
      .select({ offset: parts.offset })
      .from(parts)
      .where(
        and(
          eq(parts.sequence, sequence),
          gt(parts.offset, batch.at(-1)!.offset),
        ),
      )
      .limit(1)
      .get();
  return { kind: 'page', header, records: batch, done } as const;
}

/** Committed-reader input for graph planning. Keep only one operation's
 * normalized parts in memory, even when an authority pass needs the prefix. */
export function* normalizedOperations(
  db: ReadDatabase,
  after: number,
  through: number,
) {
  let completed = after;
  let cursor: OperationPartCursor | undefined;
  let records: Part[] = [];
  while (completed < through) {
    const next = readOperationPartPage(db, completed, through, cursor);
    if (next.kind === 'end') return;
    if (next.kind === 'converting')
      throw new Error('Replay target is not normalized');
    for (const record of next.records) records.push(record);
    if (!next.done) {
      cursor = {
        sequence: next.header.sequence,
        offset: next.records.at(-1)!.offset,
      };
      continue;
    }
    const delta = restoreDelta(records);
    records = [];
    cursor = undefined;
    completed = next.header.sequence;
    yield { ...next.header, delta };
  }
}
