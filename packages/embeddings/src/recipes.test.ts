import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { recipeText } from './recipes.js';

test('keeps v2 vector formatting and omits empty lines', () => {
  const fields = {
    kind: 'unit' as const,
    fidelity: 'full' as const,
    places: ['launch'],
    messages: [{ text: '' }, { text: 'checkout-service fails' }],
  };
  expect(recipeText(fields, 'unit:v2')).toBe(
    'Conversation in launch: \nsomeone: checkout-service fails',
  );
  expect(recipeText({ ...fields, places: [] }, 'unit:v2')).toBe(
    'Conversation in : \nsomeone: checkout-service fails',
  );
  expect(
    recipeText({ ...fields, messages: [{ text: ' ' }] }, 'unit:v2'),
  ).toBeNull();
  expect(() => recipeText(fields, 'unit:v1')).toThrow();
  expect(
    recipeText(
      { kind: 'topic', name: 'Launch', description: 'Review plans' },
      'topic:v2',
    ),
  ).toBe('Launch\nReview plans');
});

test('production modules cannot import the historical recipe or Slack parser', () => {
  const root = fileURLToPath(new URL('.', import.meta.url));
  const sources = readdirSync(root, { recursive: true, withFileTypes: true });
  for (const entry of sources) {
    if (
      !entry.isFile() ||
      !entry.name.endsWith('.ts') ||
      entry.name.endsWith('.test.ts')
    )
      continue;
    if (entry.parentPath.startsWith(join(root, 'archive'))) continue;
    const code = readFileSync(join(entry.parentPath, entry.name), 'utf8');
    expect(code).not.toMatch(/archive\/experiment9|function slackText\b/u);
  }
});
