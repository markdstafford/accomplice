import { Jobs } from '@accomplice/jobs';
import { ApplicationDatabase } from '@accomplice/store';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import {
  conversationHistory,
  conversationOperationConversion,
  conversationOperationParts,
} from '../schema/conversations.js';
import type { Delta } from './facts.js';
import {
  normalizedOperations,
  operationPartsReady,
  readOperationPartPage,
  registerOperationConversion,
  restoreDelta,
  scanDelta,
} from './operation-parts.js';

const members = Array.from({ length: 1_500 }, (_, index) => 'm' + index);
const delta: Delta = {
  cutVersion: 1,
  imported: true,
  closed: ['edge-0'],
  opened: [
    {
      id: 'edge-1',
      left: members,
      right: ['m-extra'],
      proof: [
        [],
        [
          {
            materialRef: 'directory/é🦖/\\"',
            observedVersion: 3,
            accessEpoch: 1,
          },
        ],
      ],
    },
  ],
  modelCuts: [{ id: 'group-split', cohort: members, proof: [] }],
  withdrawnCuts: [],
  access: [{ key: 'place', viewer: 'viewer', visible: false }],
};

test('subdivides large edges and cuts without losing order, unicode or empty containers', () => {
  const raw = Buffer.from(JSON.stringify(delta));
  let cursor = { offset: 0, frames: [] } as Parameters<typeof scanDelta>[1];
  const parts = [];
  for (;;) {
    const next = scanDelta(
      (start, length) => raw.subarray(start, start + length),
      cursor,
      41,
    );
    expect(next.rows.length).toBeLessThanOrEqual(41);
    expect(next.cursor.offset).toBeGreaterThan(cursor.offset);
    parts.push(...next.rows);
    cursor = JSON.parse(JSON.stringify(next.cursor)) as typeof cursor;
    if (next.done) break;
  }
  expect(
    parts.filter(
      ({ kind, path }) =>
        kind === 'modelCuts' && path[1] === 'cohort' && path.length === 3,
    ),
  ).toHaveLength(1_500);
  expect(new Set(parts.map(({ offset }) => offset)).size).toBe(parts.length);
  expect(restoreDelta(parts)).toEqual(delta);
});

test('commits the conversion subcursor, resumes a large operation and publishes it once', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const dir = mkdtempSync(join(tmpdir(), 'accomplice-operation-parts-'));
  const filename = join(dir, 'db.sqlite');
  let db = new ApplicationDatabase(filename);
  let jobs: Jobs | undefined;
  const start = () => {
    const clock = {
      now: Date.now,
      timer(ms: number, fn: () => void) {
        const handle = setTimeout(fn, ms);
        return () => clearTimeout(handle);
      },
    };
    const worker = new Jobs(db, { clock });
    registerOperationConversion(worker);
    worker.start();
    return worker;
  };
  const stop = async () => {
    if (!jobs) return;
    const stopped = jobs.stop();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    jobs = undefined;
  };
  try {
    db.migrate();
    db.transaction((tx) => {
      tx.db
        .insert(conversationHistory)
        .values({
          id: 'historical-merge',
          time: 1,
          logPosition: 1,
          kind: 'merge',
          reason: 'legacy-fixture',
          affected: [],
          support: [],
          delta,
        })
        .run();
    });
    jobs = start();
    await vi.advanceTimersByTimeAsync(1);
    const first = db.read((snapshot) =>
      snapshot.select().from(conversationOperationConversion).get()!,
    );
    expect(first).toMatchObject({
      completed: 0,
      operation: 1,
      cursor: { offset: expect.any(Number) },
    });
    expect(first.cursor.offset).toBeGreaterThan(0);
    expect(db.read((snapshot) => operationPartsReady(snapshot, 1))).toBe(false);
    expect(
      db.read((snapshot) => readOperationPartPage(snapshot, 0, 1)),
    ).toEqual({ kind: 'converting', sequence: 1 });
    const before = db.read((snapshot) =>
      snapshot.select().from(conversationOperationParts).all(),
    );
    expect(before.length).toBeGreaterThan(0);
    await stop();
    db.close();
    db = new ApplicationDatabase(filename);
    jobs = start();
    await vi.advanceTimersByTimeAsync(1000);
    const result = db.read((snapshot) => [
      ...normalizedOperations(snapshot, 0, 1),
    ]);
    expect(result).toEqual([
      { sequence: 1, id: 'historical-merge', kind: 'merge', delta },
    ]);
    const paged = db.read((snapshot) => {
      let cursor: { sequence: number; offset: number } | undefined;
      const all = [];
      for (;;) {
        const page = readOperationPartPage(snapshot, 0, 1, cursor);
        if (page.kind !== 'page')
          throw new Error('Missing converted operation');
        expect(page.records.length).toBeLessThanOrEqual(100);
        all.push(...page.records);
        if (page.done) return all;
        cursor = { sequence: 1, offset: page.records.at(-1)!.offset };
      }
    });
    expect(paged.slice(0, before.length)).toEqual(before);
    expect(restoreDelta(paged)).toEqual(delta);
    expect(
      db.read((snapshot) =>
        snapshot.select().from(conversationOperationConversion).get(),
      ),
    ).toMatchObject({ completed: 1, operation: null, cursor: { offset: 0 } });
  } finally {
    await stop();
    db.close();
    rmSync(dir, { recursive: true, force: true });
    vi.useRealTimers();
  }
});
