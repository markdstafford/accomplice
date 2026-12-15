import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, parseTime } from './compare.mjs';

test('accepts one complete import and rejects missing or duplicate readings', () => {
  const line = '12-place uninterrupted import: 13081 ms';
  assert.equal(parseTime('\x1b[39m' + line + '\n'), 13081);
  for (const output of ['', line + '\n' + line, line.replace('13081', '0')])
    assert.throws(() => parseTime(output));
});

test('requires two independent slow medians in opposite orders', () => {
  const run = (times) => {
    const order = [];
    const result = compare('A', 'B', (side) => {
      order.push(side);
      return side === 'A' ? 100 : times.shift();
    });
    return [result.confirmed, order.join('')];
  };
  assert.deepEqual(run([100, 500, 100]), [false, 'ABABAB']);
  assert.deepEqual(run([130, 125, 100, 100, 101, 200]), [
    false,
    'ABABABBABABA',
  ]);
  assert.deepEqual(run([120, 125, 100, 120, 121, 95]), [true, 'ABABABBABABA']);
});

test('two independent unchanged-build batches stay below the alert threshold', () => {
  const samples = [
    [13072, 13081, 13336, 13173, 12945, 13151],
    [13025, 13119, 14107, 14106, 12770, 13558],
  ];
  for (const batch of samples) {
    const result = compare('A', 'B', () => batch.shift());
    assert.equal(result.confirmed, false);
    assert.equal(result.rounds.length, 1);
  }
});
