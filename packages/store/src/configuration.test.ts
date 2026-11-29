import { z } from 'zod';
import { expect, test } from 'vitest';
import { ApplicationDatabase } from './database.js';
import {
  ConfigurationStore,
  NamespaceRegistry,
  secretRef,
} from './configuration.js';

test('persists parsed values, revises identical updates, and refuses invalid nested secret slots', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    const registry = new NamespaceRegistry();
    const schema = z.strictObject({
      list: z.array(z.strictObject({ credential: secretRef })),
      enabled: z.boolean().default(false),
    });
    registry.register('test', schema);
    expect(() => registry.register('test', schema)).toThrow('Duplicate');
    const store = new ConfigurationStore(db, registry);
    expect(store.list('Test')).toEqual({
      ok: false,
      code: 'unknown_namespace',
    });
    expect(store.put('Test', 'a', {}, 0)).toEqual({
      ok: false,
      code: 'unknown_namespace',
    });
    expect(store.list('test')).toEqual({ ok: true, value: [] });

    const value = { list: [{ credential: { secretRef: 'absent-but-valid' } }] };
    expect(store.put('test', 'z', value, 1)).toMatchObject({
      ok: true,
      value: { revision: 1 },
    });
    expect(store.put('test', 'z', value, 2)).toEqual({
      ok: true,
      value: {
        namespace: 'test',
        key: 'z',
        value: { ...value, enabled: false },
        revision: 2,
        updatedAtMs: 2,
      },
    });
    store.put('test', 'a', value, 3);
    const before = store.list('test');
    for (const credential of [
      'synthetic-secret',
      { secretRef: 'valid', password: 'synthetic-secret' },
    ]) {
      expect(store.put('test', 'z', { list: [{ credential }] }, 4)).toEqual({
        ok: false,
        code: 'invalid_config',
      });
    }
    expect(store.list('test')).toEqual(before);
    expect(before.ok && before.value.map((record) => record.key)).toEqual([
      'a',
      'z',
    ]);
  } finally {
    db.close();
  }
});
