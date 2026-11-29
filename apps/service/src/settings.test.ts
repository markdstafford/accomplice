import { userInfo } from 'node:os';
import { expect, test, vi } from 'vitest';
import { canonicalDirectory, DEFAULT_PORT, readSettings } from './settings.js';
import { loadAccessSecret } from './access.js';
import { LOCAL_ACCESS_ITEM, MemorySecretStore } from '@accomplice/store';
import { composeNamespaces } from './namespaces.js';
import { z } from 'zod';

test('reads only validated launch settings and ignores HOME', () => {
  vi.stubEnv('HOME', '/not-the-account-home');
  try {
    expect(readSettings(process.env).dataDirectory).toBe(
      canonicalDirectory(userInfo().homedir),
    );
  } finally {
    vi.unstubAllEnvs();
  }
  expect(readSettings({}, '/fixture home')).toEqual({
    dataDirectory: '/fixture home/Library/Application Support/Accomplice',
    port: DEFAULT_PORT,
    logLevel: 'info',
    secretStore: 'keychain',
    devFixtures: false,
    replayLimit: 1000,
    receiptRetentionMs: 2592000000,
  });
  expect(
    readSettings(
      {
        ACCOMPLICE_DATA_DIR: '~/my dir',
        ACCOMPLICE_PORT: '0052',
        ACCOMPLICE_SECRET_STORE: 'memory',
        ACCOMPLICE_LOG_LEVEL: 'trace',
        ACCOMPLICE_DEV_FIXTURES: '1',
        ACCOMPLICE_STREAM_REPLAY_LIMIT: '10000',
        ACCOMPLICE_ACTION_RECEIPT_RETENTION_MS: '900',
      },
      '/fixture home',
    ),
  ).toEqual({
    dataDirectory: '/fixture home/my dir',
    port: 52,
    secretStore: 'memory',
    devFixtures: true,
    replayLimit: 10000,
    receiptRetentionMs: 900,
    logLevel: 'trace',
  });
  const invalid = {
    ACCOMPLICE_PORT: [
      '0',
      '65536',
      '-1',
      '1.2',
      '0xff',
      '1e4',
      ' 123 ',
      'sensitive-port',
    ],
    ACCOMPLICE_DATA_DIR: ['', 'sensitive-path', '~someone/data', '/test\0path'],
    ACCOMPLICE_SECRET_STORE: ['sensitive-store'],
    ACCOMPLICE_LOG_LEVEL: ['sensitive-level'],
    ACCOMPLICE_DEV_FIXTURES: ['true'],
    ACCOMPLICE_STREAM_REPLAY_LIMIT: ['0', '10001'],
    ACCOMPLICE_ACTION_RECEIPT_RETENTION_MS: ['0', '9007199254740992'],
  };
  for (const [setting, values] of Object.entries(invalid)) {
    for (const value of values) {
      expect(() => readSettings({ [setting]: value })).toThrow(setting);
      if (value.startsWith('sensitive')) {
        expect(() => readSettings({ [setting]: value })).not.toThrow(value);
      }
    }
  }
});

test('reuses a well-formed bootstrap credential and never rotates invalid contents', async () => {
  const secrets = new MemorySecretStore();
  expect(await secrets.has(LOCAL_ACCESS_ITEM)).toBe(false);
  const original = await loadAccessSecret(secrets);
  expect(original.length).toBe(32);
  expect(original.equals(await loadAccessSecret(secrets))).toBe(true);
  await secrets.set(LOCAL_ACCESS_ITEM, 'invalid synthetic credential');
  await expect(loadAccessSecret(secrets)).rejects.toThrow(
    'Invalid stored local access credential',
  );
  expect(
    (await secrets.get(LOCAL_ACCESS_ITEM)) === 'invalid synthetic credential',
  ).toBe(true);
  vi.spyOn(secrets, 'get').mockRejectedValueOnce(new Error('backend error'));
  await expect(loadAccessSecret(secrets)).rejects.toThrow();
  vi.spyOn(secrets, 'get').mockResolvedValueOnce(undefined);
  vi.spyOn(secrets, 'set').mockRejectedValueOnce(new Error('backend error'));
  await expect(loadAccessSecret(secrets)).rejects.toThrow();
});

test('selects development registrations in code and rejects duplicate composition', () => {
  expect(composeNamespaces('standard').get('dev.test')).toBeUndefined();
  expect(composeNamespaces('development').get('dev.test')).toBeDefined();
  expect(() =>
    composeNamespaces('development', [
      (registry) => registry.register('dev.test', z.boolean()),
    ]),
  ).toThrow('Duplicate');
});
