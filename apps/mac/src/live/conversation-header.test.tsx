import { expect, test } from 'vitest';
import {
  previewBody,
  type ItemPreview,
  type ViewPreset,
  type ViewProperty,
} from '@accomplice/contract';
import { headerFacts } from './conversation-header.js';

const ask = (id: string) => ({
  id,
  text: 'Confirm the package order.',
  since: 1,
  kind: 'decision',
  status: 'outstanding',
  asker: {
    itemKind: 'participant',
    itemId: '00000000-0000-4000-8000-000000000001',
  },
  restored: false,
  mergeOrigin: false,
});
const ready = {
  state: 'set',
  checking: false,
  stale: true,
  headlineAskId: 'first',
  value: [ask('first'), ask('second')],
  handled: [],
};
const empty = { state: 'empty', checking: false, stale: false, handled: [] };
const pending = { state: 'pending', checking: false, stale: false };
const pin = (property: string, value: string | number): ViewProperty => ({
  property,
  value,
  state: 'set',
  stale: false,
});
const pins = [
  pin('whyHeadline', 'Why wording'),
  pin('state', 'Waiting for you'),
  pin('messageCount', 12),
];
const preview = (
  asks: unknown,
  properties: ViewProperty[] = pins,
): ItemPreview =>
  previewBody.parse({
    itemRef: { kind: 'conversation', id: 'example' },
    marker: 'fixture',
    title: 'Only one title',
    place: null,
    places: [],
    messages: [],
    pins: properties,
    asks,
    attention: null,
    links: [],
  });
const preset = (
  pinnedPreviewProperties: string[],
  previewFold?: number,
): ViewPreset => ({
  key: 'todo',
  counts: { unread: 1, total: 1 },
  catalog: [
    {
      property: 'state',
      label: 'State',
      kind: 'text',
      sortable: false,
      groupable: false,
    },
    {
      property: 'messageCount',
      label: 'Message count',
      kind: 'number',
      sortable: true,
      groupable: false,
    },
    {
      property: 'whyHeadline',
      label: 'Why',
      kind: 'text',
      sortable: false,
      groupable: false,
    },
  ],
  definition: {
    id: 'todo',
    ownerId: 'local',
    itemKind: 'eligible',
    name: 'To do',
    sort: [],
    pinnedPreviewProperties,
    ...(previewFold !== undefined && { previewFold }),
    rowProperties: ['title'],
    pinned: false,
    shipped: true,
  },
});
const format = (pin: ViewProperty) =>
  pin.state === 'set' ? String(pin.value) : '';

test('order is independent of the wire order, Title counts and matching wording does not merge ask IDs', () => {
  const result = headerFacts(
    preview(ready),
    preset(['messageCount', 'topAsk', 'title', 'state', 'whyHeadline'], 3),
    format,
  );
  expect(result.above).toEqual([
    expect.objectContaining({
      key: 'messageCount',
      label: 'Message count',
      value: '12',
    }),
    expect.objectContaining({
      key: 'topAsk',
      ask: true,
      stale: true,
      value: ready.value[0]?.text,
    }),
  ]);
  expect(result.details.map(({ key }) => key)).toEqual([
    'state',
    'whyHeadline',
    'also-asked:second',
  ]);
  expect(result.details[0]).toMatchObject({ key: 'state', label: 'State' });
  const unlisted = headerFacts(
    preview(ready),
    preset(['title', 'state'], 0),
    format,
  );
  expect(unlisted.above).toEqual([]);
  expect(unlisted.details.map(({ key }) => key)).toEqual([
    'state',
    'whyHeadline',
    'also-asked:first',
    'also-asked:second',
  ]);
  expect(
    headerFacts(preview(ready), preset(['topAsk'], 0), format).details.map(
      ({ key }) => key,
    ),
  ).toEqual(['topAsk', 'whyHeadline', 'also-asked:second']);
});

test('only the first eligible unfinished slot shows pending wording; an empty or denied ask is silent', () => {
  const definition = preset(['topAsk', 'state']);
  const statePending = [
    { property: 'state', state: 'pending' },
  ] satisfies ViewProperty[];
  expect(headerFacts(preview(pending), definition, format).above).toEqual([
    expect.objectContaining({ key: 'topAsk', pending: true }),
    { key: 'state', value: 'Waiting for you', stale: false },
  ]);
  expect(
    headerFacts(preview(ready, statePending), definition, format).above,
  ).toEqual([
    expect.objectContaining({ key: 'topAsk', generated: true }),
    expect.objectContaining({ key: 'state', pending: true }),
  ]);
  expect(
    headerFacts(preview(pending, statePending), definition, format).above,
  ).toHaveLength(1);
  for (const asks of [empty, null]) {
    const shown = headerFacts(preview(asks, [pins[1]!]), definition, format);
    expect(shown.above).toEqual([
      { key: 'state', value: 'Waiting for you', stale: false, generated: true },
    ]);
    expect(shown.details).toEqual([]);
  }
});
