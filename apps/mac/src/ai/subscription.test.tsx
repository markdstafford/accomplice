// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { OverlayScope } from '@accomplice/ui';
import { createClient } from '@accomplice/sdk';
import type { AiSubscriptionState } from '@accomplice/contract';
import { ClaudeTeamSettings, SubscriptionNotice } from './subscription.js';

const empty: AiSubscriptionState = {
  version: 0,
  evidence: 0,
  status: 'not-connected',
  candidate: null,
  checkedAt: null,
  binding: null,
  billing: 'unknown',
  policyStatus: 'missing',
  policy: null,
  authorized: null,
  enabled: [],
  pause: null,
  routes: [],
};

test('Connect gives sign-in instructions, and Check alone submits a non-inference action', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let finish!: (value: Response) => void;
  const fetch = vi.fn<typeof globalThis.fetch>(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  const client = createClient({
    baseUrl: 'http://127.0.0.1:42042',
    secret: 'synthetic',
    fetch,
  });
  const change = async (run: () => Promise<unknown>) => {
    await run();
  };
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      (node) => node.textContent === label,
    )!;
  try {
    await act(async () =>
      root.render(
        <OverlayScope target={container}>
          <ClaudeTeamSettings
            state={empty}
            client={client}
            change={change}
            disabled={false}
          />
        </OverlayScope>,
      ),
    );
    expect(container.textContent).toContain('Not connected');
    await act(async () => button('Connect Claude Team').click());
    expect(fetch).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Sign in to Claude Code');
    expect(container.querySelector('input')).toBeNull();
    await act(async () => button('Check connection').click());
    expect(container.textContent).toContain('Checking…');
    const [, request] = fetch.mock.calls[0]!;
    expect(JSON.parse(String(request?.body))).toEqual({
      action: 'check',
      expectedVersion: 0,
    });
    await act(async () => finish(Response.json(empty)));
    expect(container.textContent).not.toContain('Checking…');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

test('Routing tells the owner which subrecipe is held and why an ambiguous input awaits review', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        <SubscriptionNotice
          state={{
            ...empty,
            status: 'paused',
            pause: {
              reason: 'ambiguous',
              at: 1,
              generation: 1,
              independentReview: true,
            },
          }}
          route={{
            task: 'attention',
            revisionId: 'profile:2',
            routeVersion: 2,
            profileName: 'Team attention',
            compatible: ['ask-generation'],
            unavailable: ['ask-reply'],
            reason: 'controls',
          }}
        />,
      ),
    );
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      'Accomplice is keeping this check for your review',
    );
    expect(container.textContent).toContain(
      'Partially compatible. Waiting: ask reply check',
    );
    expect(container.textContent).toContain(
      'Signing in again cannot clear this pause',
    );
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
