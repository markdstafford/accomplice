import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { adaptReview, evaluateDefaults } from './evaluation.js';

const file = (name: string) =>
  new URL('../../../data/lab/' + name + '.json', import.meta.url);
const review = file('attention_review');
const answers = file('attention_answers');
const optional = (name: string) =>
  existsSync(file(name))
    ? JSON.parse(readFileSync(file(name), 'utf8'))
    : undefined;
describe.skipIf(
  !!process.env.CI || !existsSync(review) || !existsSync(answers),
)('local attention labels', () => {
  test('reports a nonempty formal-only denominator', () => {
    const result = evaluateDefaults(
      adaptReview(
        optional('attention_review'),
        optional('attention_answers'),
        optional('conversations'),
        optional('attention_policy'),
      ),
    );
    expect(result.attention.scored).toBeGreaterThan(0);
    expect(result.importance.scored).toBe(result.attention.scored);
  });
});
