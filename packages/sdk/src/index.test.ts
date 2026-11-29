import { packageName as contractName } from '@accomplice/contract';
import { expect, test } from 'vitest';
import { packageName } from './index.js';

test('exports its workspace package name', () => {
  expect(packageName).toBe('@accomplice/sdk');
});

test('can load the contract through its workspace root export', () => {
  expect(contractName).toBe('@accomplice/contract');
});
