import { expect, test } from 'vitest';
import { encodeGeneratedExcerpt, projectModelBody } from './index.js';

const fixtures = [
  ['**Ship** ~~old~~ plan', 'Ship old plan'],
  [
    'The \x60checkout-service\x60 fails with \x60ECONNRESET\x60',
    'The checkout-service fails with ECONNRESET',
  ],
  [
    '\x60\x60\x60\nFetchError: ECONNRESET\n\x60\x60\x60',
    'FetchError: ECONNRESET',
  ],
  [
    '| Area | State |\n| --- | --- |\n| Checkout | Ready |',
    'Area State Checkout Ready',
  ],
  [
    '[Fix checkout timeout on Safari](https://tracker.example.test/item/42)',
    'Fix checkout timeout on Safari',
  ],
  ['<https://git.example.test/team/app/pull/42>', ''],
  ['<https://team.slack.com/archives/C123/p1234567890000000>', ''],
  ['[Private Name](accomplice://accounts/opaque-id)', ''],
  ['[private-place](accomplice://places/opaque-id)', ''],
  ['@group @here @channel @everyone', ''],
  ['![:shipit:](accomplice://emoji/E1)', ''],
  ['✅', '✅'],
  [
    '[launch-notes.pdf](https://files.example.test/launch-notes.pdf)',
    'launch-notes.pdf',
  ],
  ['Ask Robin Vale', 'Ask Robin Vale'],
  [
    'one[secret](accomplice://accounts/opaque-id)two reference :shipit:',
    'one two reference',
  ],
] as const;

test.each(fixtures)(
  'projects %s without changing excerpt serialization',
  (body, expected) => {
    const projected = projectModelBody(body);
    expect(projected.plain).toBe(expected);
    expect(projected.excerpt).toBe(
      encodeGeneratedExcerpt(body, () => undefined),
    );
  },
);

test.each([750, 1500])(
  'retains the projections for a fitting %i-message reread',
  (size) => {
    const bodies = Array.from(
      { length: size },
      (_, i) => 'Rehearsal ' + i + ' **ready** ✅',
    );
    const cold = bodies.map(projectModelBody);
    bodies.forEach((body, i) => expect(projectModelBody(body)).toBe(cold[i]));
  },
);
