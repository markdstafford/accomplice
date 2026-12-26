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

test('Enable needs only a checked connection and a chosen task', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      (node) => node.textContent === label,
    )!;
  try {
    await act(async () =>
      root.render(
        <OverlayScope target={container}>
          <ClaudeTeamSettings
            state={{
              ...empty,
              status: 'ready-to-enable',
              checkedAt: 1,
              binding: {
                revision: 1,
                label: 'Invented Team',
                model: 'claude-haiku-5-5',
                code: '1',
                sdk: '1',
              },
              routes: [
                {
                  task: 'conversation-summary',
                  revisionId: 'team:1',
                  routeVersion: 1,
                  profileName: 'Team summary',
                  compatible: ['summary'],
                  unavailable: [],
                  reason: null,
                },
              ],
            }}
            client={createClient({ baseUrl: 'http://127.0.0.1:1', secret: '' })}
            change={async () => undefined}
            disabled={false}
          />
        </OverlayScope>,
      ),
    );
    expect(container.querySelector('form')).toBeNull();
    expect(container.textContent).toContain(
      'If your provider charges for use beyond it, checks can cost money after the allowance runs out.',
    );
    expect(button('Enable').disabled).toBe(true);
    await act(async () =>
      container.querySelector<HTMLElement>('[role="checkbox"], input')!.click(),
    );
    expect(button('Enable').disabled).toBe(false);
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
