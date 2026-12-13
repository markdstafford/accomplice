import { expect, test } from 'vitest';
import { decodeReadJson } from './view-read-json.js';

test('the read decoder preserves long lists and escaped strings across chunks', () => {
  const text = 'x'.repeat(4095) + '\\"\r\n🧩\ud800' + 'y'.repeat(8000);
  const original = [
    { text },
    ...Array.from({ length: 600 }, (_, i) => ({
      i,
      checked: i % 2 === 0,
      none: null,
    })),
  ];
  const cursor = decodeReadJson(JSON.stringify(original));
  let steps = 0;
  for (;;) {
    const next = cursor.next();
    if (next.done) {
      expect(next.value).toEqual(original);
      break;
    }
    steps++;
  }
  expect(steps).toBeGreaterThan(600);
});
