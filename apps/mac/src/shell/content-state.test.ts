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
  ['AI off', { ai: 'off' }, 'To do needs AI', true],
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

test.each([
  [
    'setup',
    'AI isn’t set up yet. Set it up in Settings › AI. Until then, your conversations are in All.',
    'To do also needs AI, which isn’t set up yet.',
  ],
  [
    'off',
    'AI is off. Turn it on in Settings › AI. Until then, your conversations are in All.',
    'To do also needs AI, which is off.',
  ],
] as const)('To do says what AI needs: %s', (ai, alone, importing) => {
  expect(emptyState({ ...todo, ai }).detail).toBe(alone);
  // The import comes first, and mentions AI only in passing.
  const { title, detail } = emptyState({ ...todo, ai, importing: 'running' });
  expect(title).toBe('Still importing from Slack');
  expect(detail).toBe('Conversations imported so far are in All. ' + importing);
});

test.each([{ importing: undefined }, { ai: undefined }])(
  'says nothing until it knows: %o',
  (change) => {
    expect(emptyState({ ...todo, ...change })).toMatchObject({ pending: true });
  },
);

const state: ConnectionState = {
  phase: 'unavailable',
  healthy: false,
  session: undefined,
};
const view = { status: 'held' } as const;

test('update shows the phase-specific copy and guidance for a proved older copy', () => {
  for (const [phase, detail] of [
    ['saving-copy', 'Saving a copy of your data…'],
    ['getting-ready', 'Getting your data ready…'],
  ] as const) {
    expect(
      contentState(
        { ...state, replacement: { state: phase, version: '1.2.0' } },
        view,
      ),
    ).toMatchObject({ title: 'Updating to Accomplice 1.2.0', detail });
  }
  expect(
    contentState({ ...state, replacement: { state: 'wrong-copy' } }, view),
  ).toMatchObject({
    detail:
      'The update is installed and your data is safe. Quit Accomplice, restart your Mac, then open it from Applications.',
  });
});

test('migration failure only calls the saved copy safe if verification was recorded', () => {
  expect(
    contentState(
      { ...state, replacement: { state: 'migration-failed' } },
      view,
    ),
  ).toMatchObject({
    detail: 'Check the saved copy before going back to the previous version.',
  });
  expect(
    contentState(
      {
        ...state,
        replacement: { state: 'migration-failed', backupVerified: true },
      },
      view,
    ),
  ).toMatchObject({
    detail:
      'The copy saved before the update is safe. You can go back to the previous version and keep working.',
  });
});

test('a Terminal replay gives its own command without an in-app resume', () => {
  const command =
    'tools/reingestion/installed.sh restore-update recovery-id <original-image-path>';
  for (const approval of [true, false]) {
    expect(
      contentState(
        {
          ...state,
          replacement: {
            state: 'pending',
            approval,
            resume: false,
            command,
          },
        },
        view,
      ),
    ).toMatchObject({
      detail: expect.stringContaining(command),
      action: approval ? 'approval' : null,
    });
  }
});

test('a retired restore gives fixed-build recovery, with the restart step only while guarded', () => {
  const command =
    'tools/reingestion/installed.sh restore-update recovery-id /absolute/path/to/fixed.dmg';
  for (const restart of [true, false]) {
    const content = contentState(
      {
        ...state,
        replacement: {
          state: 'retired',
          restart,
          restored: true,
          command,
        },
      },
      view,
    );
    expect(content).toMatchObject({
      kind: 'update-start',
      title: 'Accomplice couldn’t start after restoring your data.',
      detail: expect.stringContaining(command),
      action: null,
    });
    expect(
      JSON.stringify(content).includes(
        'Restart your Mac before running this recovery command.',
      ),
    ).toBe(restart);
  }
});
