import { expect, test } from 'vitest';
import { ApplicationDatabase } from './database.js';
import { executeAction, type ActionIdentity } from './actions.js';
import { SecretMetadata } from './secret-metadata.js';

const same = (identity: string, route = 'putSecret'): ActionIdentity => ({
  identity,
  route,
  requestHash: 'synthetic-hash',
});

test('boot-local credentials do not share older memory receipts or bindings; durable keys still conflict', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    const first = new SecretMetadata(db, 'first');
    const apply = (meta: SecretMetadata, id: ActionIdentity, secret = false) =>
      executeAction(
        db,
        id,
        Date.now,
        () => ({ status: 200, body: { ok: true } }),
        ({ body }) => body,
        secret ? meta.secretReceipts : meta.installationReceipts,
      );
    const local = same('local');
    const durable = same('durable', 'putConfig');
    const stage = first.prepare(local, true);
    if (stage.state !== 'new' || stage.slot === null)
      throw new Error('Expected new slot');
    db.transaction((tx) => first.bind(tx, 'test', stage.slot));
    expect(apply(first, local, true)).toBeDefined();
    expect(apply(first, same('local', 'putConfig'))).toBeUndefined();
    expect(apply(first, durable)).toBeDefined();
    expect(first.prepare(same('durable'), true)).toEqual({ state: 'conflict' });

    const restarted = new SecretMetadata(db, 'later');
    expect(restarted.locate('test')).toEqual({ kind: 'legacy' });
    expect(restarted.prepare(local, false)).toEqual({
      state: 'new',
      slot: null,
    });
    expect(restarted.prepare(same('durable'), true)).toEqual({
      state: 'conflict',
    });
    expect(apply(restarted, durable)).toEqual({
      status: 200,
      body: { ok: true },
    });

    // The worker's maintenance path forgets old boot pointers, not durable ones.
    const native = new SecretMetadata(db);
    const nativeSlot = native.prepare(same('different'), true);
    if (nativeSlot.state !== 'new' || nativeSlot.slot === null)
      throw new Error('Expected new slot');
    db.transaction((tx) => native.bind(tx, 'test', nativeSlot.slot));
    expect(db.transaction((tx) => native.pruneRetiredBoots(tx, 100))).toBe(
      false,
    );
    expect(native.locate('test')).toEqual({
      kind: 'slot',
      key: nativeSlot.slot,
    });
    expect(restarted.garbage('slot', '')).toBeNull();
    expect(restarted.garbage('legacy', '')).toBeNull();
  } finally {
    db.close();
  }
});
