import { expect, test } from 'vitest';
import { defaultLocal } from './defaults.js';
import { identityKey } from './embedding-space.js';
import type { Target } from './config.js';

test('embedding identity binds dimensions, each recipe, model file, checksum, and target kind', () => {
  const key = identityKey(defaultLocal);
  for (const edit of [
    { ...defaultLocal, model: 'another' },
    { ...defaultLocal, settings: { ...defaultLocal.settings, dimension: 512 } },
    {
      ...defaultLocal,
      settings: { ...defaultLocal.settings, unitRecipeId: 'unit:v1' },
    },
    {
      ...defaultLocal,
      settings: { ...defaultLocal.settings, topicRecipeId: 'topic:v1' },
    },
    {
      ...defaultLocal,
      target: { ...defaultLocal.target, fileName: 'other.gguf' },
    },
    {
      ...defaultLocal,
      target: { ...defaultLocal.target, checksum: 'sha256:' + 'a'.repeat(64) },
    },
  ])
    expect(identityKey(edit)).not.toBe(key);
  const remote: Extract<Target, { endpointId: string }> = {
    kind: 'remote',
    protocol: 'openai-compatible',
    endpointId: 'one',
    baseAddress: 'https://one.test',
    credentialId: 'cred',
    allowInsecureLoopback: false,
  };
  const a = identityKey({ ...defaultLocal, target: remote });
  expect(a).not.toBe(key);
  expect(
    identityKey({
      ...defaultLocal,
      target: { ...remote, credentialId: 'rotated' },
    }),
  ).toBe(a);
  expect(
    identityKey({
      ...defaultLocal,
      target: { ...remote, baseAddress: 'https://two.test' },
    }),
  ).not.toBe(a);
  const pinned = { ...remote, pinnedModelVersion: 'exact' };
  const b = identityKey({ ...defaultLocal, target: pinned });
  expect(
    identityKey({
      ...defaultLocal,
      target: { ...pinned, baseAddress: 'https://two.test', endpointId: 'two' },
    }),
  ).toBe(b);
  expect(
    identityKey({
      ...defaultLocal,
      target: { ...pinned, pinnedModelVersion: 'other' },
    }),
  ).not.toBe(b);
});
