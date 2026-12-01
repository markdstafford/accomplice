import { expect, test } from 'vitest';
import type { ConnectionState } from '../connection/controller.js';
import { contentState } from './content-state.js';

const held = { status: 'held' } as const;

test.each([
  ['connecting', 'Connecting to Accomplice…'],
  ['waiting-for-keychain', 'Waiting for Keychain access…'],
  ['starting', 'Starting Accomplice…'],
  ['reconnecting', 'Reconnecting…'],
  ['ready', 'Reconnecting…'],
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
