import { expect, test } from 'vitest';
import { sql } from 'drizzle-orm';
import { executeAction, pruneActionReceipts } from './actions.js';
import { ApplicationDatabase } from './database.js';

test('receipt, effect and log share a transaction; no-body replies and strict retention cutoffs survive retries', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    db.changeLog.registerKind('changed', {});
    db.transaction(({ db }) => db.run(sql`CREATE TABLE effect (n int)`));
    const identity = {
      identity: 'one',
      route: 'example',
      requestHash: 'canonical',
    };
    const apply = (
      at: number,
      validate: (value: unknown) => unknown = () => undefined,
      action = identity,
    ) =>
      executeAction(
        db,
        action,
        () => at,
        (tx) => {
          tx.db.run(sql`INSERT INTO effect VALUES (1)`);
          tx.recordChange({
            kind: 'changed',
            subjectKind: 'example',
            subjectId: 'one',
            data: {},
          });
          return { status: 204 };
        },
        validate,
      );
    expect(() =>
      apply(100, () => {
        throw new Error('before commit');
      }),
    ).toThrow('before commit');
    expect(db.changeLog.head()).toBe(0);
    expect(apply(100)).toEqual({ status: 204, body: undefined });
    expect(apply(200)).toEqual({ status: 204, body: undefined });
    expect(
      apply(200, undefined, { ...identity, route: 'different' }),
    ).toBeUndefined();
    expect(db.changeLog.head()).toBe(1);
    expect(
      db.read((db) =>
        db.get(sql`SELECT response_body_json FROM action_requests`),
      ),
    ).toEqual({ response_body_json: null });
    expect(db.transaction((tx) => pruneActionReceipts(tx, 100, 1))).toBe(false);
    expect(db.transaction((tx) => pruneActionReceipts(tx, 101, 1))).toBe(true);
    expect(apply(200)).toEqual({ status: 204, body: undefined });
    expect(db.changeLog.head()).toBe(2);
    expect(db.read((db) => db.all(sql`SELECT * FROM effect`))).toEqual([
      { n: 1 },
      { n: 1 },
    ]);
  } finally {
    db.close();
  }
});
