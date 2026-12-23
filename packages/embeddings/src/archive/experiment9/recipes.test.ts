import { expect, test } from 'vitest';
import { recipeText, type UnitFields } from './recipes.js';
import { normalized, requireNormalized } from '../../vectors.js';

const unit: UnitFields = {
  kind: 'unit',
  fidelity: 'full',
  places: ['#build', 'Project chat'],
  title: 'Sample',
  messages: [
    {
      user: 'U1',
      text: '<@U2> <#C1|unsafe-label> <!subteam^G1|old-group> <https://example.test|label> &lt;x&gt; &amp; <!here>',
    },
    {
      user: 'U3',
      text: '<@SECRET> <#DENIED|private> <!subteam^DENIED|restricted>',
    },
  ],
  names: {
    users: new Map([
      ['U1', 'Asha'],
      ['U2', 'Ben'],
    ]),
    channels: new Map([['C1', 'public']]),
    groups: new Map([['G1', '@team']]),
  },
};

test('unit v1 preserves prototype formatting without trusting unauthorized mention labels', () => {
  expect(recipeText(unit, 'unit:v1')).toBe(
    'Conversation in #build, Project chat: Sample\nAsha: @Ben #public @team label <x> & @here\nsomeone: @someone  ',
  );
  expect(
    recipeText(
      {
        ...unit,
        fidelity: 'partial',
        summary: 'Retained summary',
        messages: [],
      },
      'unit:v1',
    ),
  ).toBe('Conversation in #build, Project chat: Sample\nRetained summary');
  expect(
    recipeText(
      { ...unit, title: '', messages: [{ user: 'U1', text: '  ' }] },
      'unit:v1',
    ),
  ).toBeNull();
  expect(() => recipeText(unit, 'unit:v2')).toThrow('Unsupported unit recipe');
});

test('unit limits count Unicode code points, topic omits unreadable fields', () => {
  const emoji = '🚀'.repeat(601);
  const text = recipeText(
    {
      ...unit,
      messages: [
        { botName: 'Agent', text: emoji },
        ...Array.from({ length: 40 }, (_, index) => ({ text: String(index) })),
      ],
    },
    'unit:v1',
  )!;
  expect(text.split('\n')).toHaveLength(41);
  expect(text.split('\n')[1]).toBe('Agent: ' + '🚀'.repeat(600));
  expect(text).not.toContain('\nsomeone: 39');
  expect(
    Array.from(recipeText({ ...unit, title: emoji.repeat(20) }, 'unit:v1')!),
  ).toHaveLength(6000);
  expect(
    recipeText(
      {
        kind: 'topic',
        name: 'Build',
        description: '',
        people: ['Zoe', '', 'Asha'],
      },
      'topic:v1',
    ),
  ).toBe('Build\nZoe\nAsha');
});

test('vectors reject malformed, nonfinite and zero values and normalize without overflow', () => {
  expect([...normalized([3, 4], 2)]).toEqual([...new Float32Array([0.6, 0.8])]);
  expect([...normalized([1e308, 0], 2)]).toEqual([1, 0]);
  expect(() => normalized([0, 0], 2)).toThrow();
  expect(() => normalized([NaN, 0], 2)).toThrow();
  expect(() => normalized([1], 2)).toThrow();
  expect(() => requireNormalized(new Float32Array([1, 1]), 2)).toThrow();
});
