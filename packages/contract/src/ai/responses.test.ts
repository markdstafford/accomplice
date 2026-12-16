import { expect, test } from 'vitest';
import { z } from 'zod';
import { routes } from '../routes.js';
import { errorResponse } from '../service.js';
import { createProfileBody } from './index.js';

const secretField =
  /^(?:secret(?:ref|slot|bytes|value)?|slot|(?:api)?key|password|authorization|bearer|(?:access|refresh)?token)$/i;

function assertClosed(value: unknown, path: string) {
  if (!value || typeof value !== 'object') return;
  const node = value as Record<string, unknown>;
  if (node.type === 'object' || node.properties !== undefined) {
    expect(node.additionalProperties, path).toBe(false);
    for (const field of Object.keys(node.properties ?? {}))
      expect(field, path).not.toMatch(secretField);
  }
  for (const [key, part] of Object.entries(node))
    assertClosed(part, path + '/' + key);
}

test('AI reply schemas reject secret fields, including on nested rows, lists and conflicts', () => {
  const ai = Object.values(routes).filter((route) =>
    route.path.startsWith('/v1/ai/'),
  );
  expect(ai.length).toBeGreaterThan(0);
  for (const route of ai) {
    for (const [status, { schema }] of Object.entries(route.responses))
      assertClosed(
        z.toJSONSchema(schema, { io: 'input' }),
        route.operationId + '/' + status,
      );
  }
  assertClosed(z.toJSONSchema(errorResponse, { io: 'input' }), 'error');
  const response = routes.createAiCredential.responses[201].schema;
  const safe = {
    id: 'fixture',
    name: 'Example',
    version: 1,
    keyPresent: true,
    check: { status: 'unchecked', checkedAt: null },
  };
  expect(response.safeParse(safe).success).toBe(true);
  expect(response.safeParse({ ...safe, secret: 'unexpected' }).success).toBe(
    false,
  );
  expect(
    response.safeParse({
      ...safe,
      check: { ...safe.check, secretRef: 'unexpected' },
    }).success,
  ).toBe(false);
});

test('the subscription profile target accepts Team only and cannot serve embeddings', () => {
  const profile = {
    kind: 'language',
    name: 'Synthetic subscription',
    model: 'claude-haiku-5-5',
    settings: {},
    target: {
      kind: 'subscription',
      connectionId: 'claude-team',
      bindingRevision: 1,
    },
  };
  expect(createProfileBody.safeParse(profile).success).toBe(true);
  expect(
    createProfileBody.safeParse({
      ...profile,
      target: { ...profile.target, connectionId: 'chatgpt-business' },
    }).success,
  ).toBe(false);
  expect(
    createProfileBody.safeParse({
      ...profile,
      kind: 'embedding',
      settings: { dimension: 4 },
    }).success,
  ).toBe(false);
});
