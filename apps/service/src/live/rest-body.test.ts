import { expect, test } from 'vitest';
import { encodeJson, RestBody } from './rest-body.js';

test('block encoding preserves a full JSON buffer including Unicode and lone surrogates', () => {
  const body = new RestBody();
  const text = 'z'.repeat(4095) + '🧩\udc00"\\\n';
  const input = { items: Array<string>(34).fill(text) };
  const encoding = encodeJson(body, input);
  for (let step = encoding.next(); !step.done; step = encoding.next()) {
    // Advance bounded fragments.
  }
  const assembly = body.assemble();
  let copies = 0;
  for (;;) {
    const part = assembly.next();
    if (part.done) {
      expect(JSON.parse(part.value.toString('utf8'))).toEqual(input);
      break;
    }
    copies++;
  }
  expect(copies).toBeGreaterThan(3);
});
