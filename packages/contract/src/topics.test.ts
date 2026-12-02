import { expect, it } from 'vitest';
import { routes } from './routes.js';
import { mapping, topicCreate, topicPatch } from './topics.js';

it('allows name-only create, empty/blank descriptions and an explicit clear', () => {
  expect(topicCreate.parse({ name: ' Launch ' })).toEqual({ name: 'Launch' });
  expect(
    topicCreate.parse({ name: 'Launch', description: '' }).description,
  ).toBe('');
  expect(topicPatch.parse({ revision: 1, description: '  ' })).toEqual({
    revision: 1,
    description: '',
  });
  expect(
    topicPatch.parse({ revision: 1, description: 'x'.repeat(4000) })
      .description,
  ).toHaveLength(4000);
  for (const description of [null, 'x'.repeat(4001)]) {
    expect(topicCreate.safeParse({ name: 'Launch', description }).success).toBe(
      false,
    );
    expect(topicPatch.safeParse({ revision: 1, description }).success).toBe(
      false,
    );
  }
  for (const bad of [
    { revision: 1 },
    { revision: 1, name: ' ' },
    { revision: 1, relationship: ['owner', 'owner'] },
    { revision: 1, viewer: 'other', description: '' },
  ])
    expect(topicPatch.safeParse(bad).success).toBe(false);
});

it('does not permit unavailable mappings with identifying details', () => {
  const id = 'e96fed9b-6126-4b98-bf48-42f1c6ab0921';
  expect(mapping.parse({ id, available: false })).toEqual({
    id,
    available: false,
  });
  expect(
    mapping.safeParse({ id, available: false, label: 'Private channel' })
      .success,
  ).toBe(false);
  expect(routes.listTopicMappingOptions.path).toBe('/v1/topic-mapping-options');
  expect(routes.getTopic.path).toBe('/v1/topics/:topicId');
});
