import { expect, test } from 'vitest';
import type { ConnectionState } from '../connection/controller.js';
import { contentState, emptyState } from './content-state.js';

const held = { status: 'held' } as const;

test.each([
  ['connecting', 'Connecting to Accomplice…'],
  ['waiting-for-keychain', 'Waiting for Keychain access…'],
  ['starting', 'Starting Accomplice…'],
  ['reconnecting', 'Reconnecting…'],
  ['ready', 'Catching up…'],
] satisfies [ConnectionState['phase'], string][])(
  '%s announces the correct loading reason during holdback',
  (phase, message) => {
    expect(
      contentState(
        { phase, healthy: phase === 'ready', session: undefined },
        held,
      ),
    ).toEqual({ kind: 'loading', message });
  },
);

test('not-installed stays a service error with its existing guidance', () => {
  expect(
    contentState(
      {
        phase: 'not-installed',
        healthy: false,
        session: undefined,
        guidance: 'Install the service, then retry.',
      },
      held,
    ),
  ).toEqual({
    kind: 'error',
    serviceDown: true,
    title: 'Accomplice service isn’t installed.',
    detail: 'Install the service, then retry.',
  });
});

const todo = {
  key: 'todo',
  name: 'To do',
  importing: 'idle',
  ai: 'ready',
  cleared: false,
} as const;

test.each([
  ['nothing to do', {}, 'No items yet', false],
  [
    'importing, no AI',
    { importing: 'running', ai: 'setup' },
    'Still importing from Slack',
    true,
  ],
  ['importing', { importing: 'running' }, 'Still importing from Slack', true],
  [
    'import stopped',
    { importing: 'stopped' },
    'The Slack import isn’t finished',
    true,
  ],
  [
    'All emptied',
    { key: 'all', name: 'All', cleared: true },
    'No items yet',
    false,
  ],
  ['AI not set up', { ai: 'setup' }, 'To do needs AI', true],
  ['AI broken', { ai: 'unavailable' }, 'To do needs AI', true],
  ['AI unknown', { ai: null }, 'No items yet', false],
  ['source unknown', { importing: null }, 'No items yet', false],
  ['cleared', { cleared: true }, 'To do is clear', false],
  [
    'cleared, then AI broke',
    { cleared: true, ai: 'unavailable' },
    'To do needs AI',
    true,
  ],
  [
    'another view without AI',
    { key: 'catch-up', name: 'Catch up', ai: undefined },
    'No items yet',
    false,
  ],
  [
    'another view while importing',
    { key: 'all', name: 'All', importing: 'running' },
    'Still importing from Slack',
    false,
  ],
] as const)('an empty view is honest: %s', (_, change, title, showAll) => {
  const state = emptyState({ ...todo, ...change });
  expect(state.title).toBe(title);
  expect('showAll' in state && state.showAll).toBe(showAll);
});

test.each([{ importing: undefined }, { ai: undefined }])(
  'says nothing until it knows: %o',
  (change) => {
    expect(emptyState({ ...todo, ...change })).toMatchObject({ pending: true });
  },
);
