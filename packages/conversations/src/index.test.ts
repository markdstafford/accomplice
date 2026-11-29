import { expect, test } from 'vitest';
import { packageName } from './index.js';

test('exports its workspace package name', () => {
  expect(packageName).toBe('@accomplice/conversations');
});
