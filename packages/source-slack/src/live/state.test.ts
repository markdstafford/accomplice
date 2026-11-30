import { expect, test } from 'vitest';
import { sources } from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import { limits, recordLimit } from './state.js';

test('coverage merges overlapping periods only within their source and kind', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    db.transaction((tx) => {
      // The service supports one Slack source per store.
      tx.db
        .insert(sources)
        .values({
          id: 'loaded-source',
          kind: 'slack',
          displayName: 'Synthetic',
          status: 'connected',
          createdAt: 10,
        })
        .run();
      recordLimit(tx, 'loaded-source', 'older-thread-replies', 10, 20);
      recordLimit(tx, 'loaded-source', 'older-thread-replies', 30, 40);
      recordLimit(tx, 'loaded-source', 'older-thread-replies', 100, 200);
      recordLimit(tx, 'loaded-source', 'older-thread-replies', 15, 35);
      recordLimit(tx, 'loaded-source', 'older-thread-replies', 12, 13);
      recordLimit(tx, 'loaded-source', 'gap-edits-deletions', 10, 35);
      recordLimit(tx, 'loaded-source', 'gap-history-scan-only', 10, 40);
    });
    expect(
      db
        .read((d) => limits(d, 'loaded-source'))
        .map(({ kind, period }) => ({ kind, ...period })),
    ).toEqual([
      { kind: 'gap-edits-deletions', from: 10, to: 35 },
      { kind: 'gap-history-scan-only', from: 10, to: 40 },
      { kind: 'older-thread-replies', from: 10, to: 40 },
      { kind: 'older-thread-replies', from: 100, to: 200 },
    ]);
    expect(db.read((d) => limits(d, 'different-source'))).toEqual([]);
  } finally {
    db.close();
  }
});
