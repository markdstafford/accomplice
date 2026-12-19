import { expect, test } from 'vitest';
import { resolveIdentity, type IdentityFact } from './joins.js';
import { Trust } from './trust.js';
import { resolveChoices, destination, type Choice } from './choices.js';
import { accountSet, allocateComponents } from './topology.js';

const accounts = [
  { id: 'a', kind: 'person' },
  { id: 'b', kind: 'person' },
  { id: 'c', kind: 'person' },
] as const;
const trust = new Trust([
  {
    sourceId: 'directory',
    subjects: ['person', 'bot', 'agent'],
    kinds: [
      'source-account-link',
      'different-actor',
      'relay',
      'actor-key',
      'email-verified',
      'email-exclusive',
      'agent-kind',
    ],
  },
]);
const link = (id: string, subject: string, account: string): IdentityFact => ({
  id,
  sourceId: 'directory',
  subject,
  account,
  kind: 'source-account-link',
});
const groups = (facts: IdentityFact[], rules = trust) =>
  resolveIdentity(accounts, facts, rules)
    .components.map((group) => group.join(''))
    .sort();

test('does not join lookalikes, untrusted sources, links to hidden endpoints, or incompatible kinds', () => {
  expect(groups([])).toEqual(['a', 'b', 'c']);
  expect(groups([link('1', 'a', 'b')], new Trust())).toEqual(['a', 'b', 'c']);
  expect(groups([{ ...link('1', 'a', 'b'), sourceId: 'vendor' }])).toEqual([
    'a',
    'b',
    'c',
  ]);
  expect(groups([link('1', 'a', 'hidden')])).toEqual(['a', 'b', 'c']);
  expect(
    resolveIdentity(
      [
        { id: 'a', kind: 'person' },
        { id: 'b', kind: 'bot' },
      ],
      [link('1', 'a', 'b')],
      trust,
    ).unresolved,
  ).toHaveLength(1);
});

test('alternate links survive withdrawal; contradictions veto the full transitive component regardless of order', () => {
  const a = link('1', 'a', 'b'),
    b = link('2', 'b', 'c'),
    c = link('3', 'a', 'c');
  expect(groups([a, b, c])).toEqual(['abc']);
  expect(groups([a, c])).toEqual(['abc']);
  expect(groups([a])).toEqual(['ab', 'c']);
  for (const kind of ['different-actor', 'relay'] as const) {
    const disagreement = {
      id: '4',
      sourceId: 'directory',
      subject: 'a',
      account: 'c',
      kind,
    };
    expect(groups([a, b, disagreement])).toEqual(['a', 'b', 'c']);
    expect(groups([disagreement, b, a])).toEqual(['a', 'b', 'c']);
  }
});
test('one authority stable key joins; distinct keys from that authority are conflicting', () => {
  const actor = (id: string, subject: string, key: string): IdentityFact => ({
    id,
    sourceId: 'directory',
    subject,
    key,
    kind: 'actor-key',
  });
  expect(groups([actor('1', 'a', 'actor'), actor('2', 'b', 'actor')])).toEqual([
    'ab',
    'c',
  ]);
  expect(
    groups([
      actor('1', 'a', 'actor'),
      actor('2', 'b', 'later'),
      link('3', 'a', 'b'),
    ]),
  ).toEqual(['a', 'b', 'c']);
});
test('same email requires endpoint verification and a single exclusive owner for the same assignment', () => {
  const fact = (
    id: string,
    subject: string,
    kind: 'email-verified' | 'email-exclusive',
    assignment = 'first',
  ): IdentityFact => ({
    id,
    sourceId: 'directory',
    subject,
    kind,
    assignment,
    email: 'actor@example.invalid',
  });
  const a = fact('1', 'a', 'email-verified'),
    b = fact('2', 'b', 'email-verified');
  const owner = fact('3', 'a', 'email-exclusive');
  expect(groups([a, b])).toEqual(['a', 'b', 'c']);
  expect(groups([a, owner])).toEqual(['a', 'b', 'c']);
  expect(groups([a, b, owner])).toEqual(['ab', 'c']);
  expect(
    groups([a, fact('2', 'b', 'email-verified', 'second'), owner]),
  ).toEqual(['a', 'b', 'c']);
  expect(groups([a, b, owner, fact('4', 'b', 'email-exclusive')])).toEqual([
    'a',
    'b',
    'c',
  ]);
});

test('unchanged memberships keep their public IDs; after split the other exact retired ID is restored', () => {
  const left = {
    id: 'left',
    accountSet: accountSet(['a']),
    retiredAt: null,
    nameAccount: 'a',
  };
  const right = {
    id: 'right',
    accountSet: accountSet(['b']),
    retiredAt: null,
    nameAccount: 'b',
  };
  const rank = (a: string, b: string) => b.localeCompare(a);
  expect(allocateComponents([['a', 'b']], [left, right], rank)[0]?.id).toBe(
    'right',
  );
  const previous = { ...right, accountSet: accountSet(['a', 'b']) };
  expect(
    allocateComponents([['a', 'b']], [previous], (a, b) =>
      a.localeCompare(b),
    )[0]?.id,
  ).toBe('right');
  expect(
    allocateComponents(
      [['a'], ['b']],
      [previous, { ...left, retiredAt: 5 }],
      rank,
    ).map((row) => row.id),
  ).toEqual(['left', 'right']);
});

test('latest operations contend per exact anchor set; a joined clear is not an older setting', () => {
  const a: Choice = {
    operation: 'importance-set',
    value: 'high',
    id: '1',
    at: 1,
    order: 1,
    anchors: ['a'],
  };
  const b: Choice = {
    operation: 'importance-set',
    value: 'low',
    id: '2',
    at: 1,
    order: 2,
    anchors: ['b'],
  };
  const c: Choice = {
    operation: 'importance-clear',
    id: '3',
    at: 1,
    order: 3,
    anchors: ['b', 'a'],
  };
  expect(resolveChoices([a, b]).winner).toBe(b);
  expect(resolveChoices([a, b, c]).winner).toBe(c);
  expect(destination(c, new Map([['a', 'left']]))).toBeNull();
  expect(
    destination(
      c,
      new Map([
        ['a', 'left'],
        ['b', 'right'],
      ]),
    ),
  ).toEqual(['left', 'right']);
});

test('unknown endpoints do not admit a known-kind link or participate in an agent override', () => {
  const result = resolveIdentity(
    [
      { id: 'a', kind: 'person' },
      { id: 'b', kind: 'unknown' },
    ],
    [
      link('outward', 'a', 'b'),
      link('inward', 'b', 'a'),
      { id: 'agent', sourceId: 'directory', subject: 'b', kind: 'agent-kind' },
    ],
    trust,
  );
  expect(result.components).toEqual([['a'], ['b']]);
  expect(result.kinds.get('b')).toBe('unknown');
  expect(result.proofs).toEqual([]);
});
