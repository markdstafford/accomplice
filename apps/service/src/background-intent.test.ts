import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  backgroundWorkAllowed,
  InvalidBackgroundIntent,
} from './background-intent.js';
import { boot } from './boot.js';
import { acquireLocks } from './lock.js';
import { canonicalDirectory } from './settings.js';

test('only a missing or enabled v1 record permits work; invalid bytes remain untouched', async () => {
  const accountHome = mkdtempSync(join(tmpdir(), 'accomplice-intent-'));
  const dir = canonicalDirectory(accountHome);
  const path = join(dir, 'background-service.json');
  try {
    expect(backgroundWorkAllowed(dir)).toBe(true);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    expect(backgroundWorkAllowed(dir)).toBe(true);
    for (const intent of [
      'enabled',
      'maintenance-hold',
      'removal-pending',
      'removed',
      'setup-pending',
    ]) {
      writeFileSync(path, JSON.stringify({ version: 1, intent }), {
        mode: 0o600,
      });
      expect(backgroundWorkAllowed(dir)).toBe(intent === 'enabled');
    }
    expect(
      await boot('standard', {
        accountHome,
        installed: true,
        secrets: {
          get: async () => {
            throw new Error('Boot touched Keychain while removed');
          },
          has: async () => {
            throw new Error('Boot touched Keychain while removed');
          },
          set: async () => {
            throw new Error('Boot touched Keychain while removed');
          },
          delete: async () => {
            throw new Error('Boot touched Keychain while removed');
          },
        },
      }),
    ).toBe(0);
    expect(() => readFileSync(join(dir, 'accomplice.sqlite'))).toThrow();
    for (const bad of [
      '{',
      '{"version":2,"intent":"enabled"}',
      '{"version":1,"intent":"enabled","intent":"enabled"}',
      '{"version":1,"intent":"enabled","unexpected":true}',
    ]) {
      writeFileSync(path, bad);
      expect(() => backgroundWorkAllowed(dir)).toThrow(InvalidBackgroundIntent);
      expect(readFileSync(path, 'utf8')).toBe(bad);
    }
    writeFileSync(path, '{"version":1,"intent":"enabled"}');
    chmodSync(path, 0o644);
    expect(() => backgroundWorkAllowed(dir)).toThrow(InvalidBackgroundIntent);
    rmSync(path);
    const external = join(accountHome, 'enabled');
    writeFileSync(external, '{"version":1,"intent":"enabled"}', {
      mode: 0o600,
    });
    symlinkSync(external, path);
    expect(() => backgroundWorkAllowed(dir)).toThrow(InvalidBackgroundIntent);
  } finally {
    rmSync(accountHome, { recursive: true, force: true });
  }
});

test('the development agent ignores installed removal intent but still takes the account lock', async () => {
  const accountHome = mkdtempSync(join(tmpdir(), 'accomplice-dev-intent-'));
  const dir = canonicalDirectory(accountHome);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(dir, 'background-service.json'),
      JSON.stringify({ version: 1, intent: 'removed' }),
      { mode: 0o600 },
    );
    const release = acquireLocks(dir, dir);
    try {
      // Lock contention proves development boot continued, without binding a port.
      expect(await boot('development', { accountHome })).toBe(2);
    } finally {
      release();
    }
  } finally {
    rmSync(accountHome, { recursive: true, force: true });
  }
});
