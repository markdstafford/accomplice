// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OverlayScope } from '@accomplice/ui';
import { createClient } from '@accomplice/sdk';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  accounts,
  createAiFixture,
  type AiScenario,
} from '../settings/ai.test-support.js';
import { AiSetup } from './setup.js';

let host: HTMLElement;
let root: Root;
let cache: QueryClient;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // Radix asks for these, and jsdom has none of them.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
    ],
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  cache.clear();
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const tick = (ms = 20) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
/** React shows nothing new until each step ends, so take seconds one by one. */
async function seconds(count: number) {
  for (let i = 0; i < count; i++) await tick(1000);
}
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent) === label,
  )!;
async function click(label: string) {
  await act(async () => button(label).click());
  await tick();
}
const key = (target: Element, name: string) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: name, bubbles: true }),
    );
  });
async function options(label: string) {
  await key(button(label), 'Enter');
  await tick();
  return [...document.querySelectorAll('[role="option"]')];
}
async function choose(label: string, option: string) {
  const found = (await options(label)).find(
    (node) => node.textContent === option,
  )!;
  await key(found, 'Enter');
  await tick();
}
async function type(label: string, value: string) {
  const id = [...document.querySelectorAll('label')].find(
    (node) => node.textContent === label,
  )!.htmlFor;
  const input = document.getElementById(id) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}
type Reply = (
  path: string,
  init: RequestInit | undefined,
) => Response | undefined;
/** Open Settings on this scenario. `reply` answers before the service does. */
async function open(scenario: AiScenario, reply: Reply = () => undefined) {
  const ai = createAiFixture(scenario);
  const sent: { path: string; body: unknown }[] = [];
  const client = createClient({
    baseUrl: 'http://127.0.0.1:42042',
    secret: 'synthetic',
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname.replace('/v1/ai/', '');
      if (init?.body)
        sent.push({ path, body: JSON.parse(String(init.body)) as unknown });
      return reply(path, init) ?? (await ai.fetch(url, init))!;
    },
  });
  cache = new QueryClient();
  const ready = vi.fn();
  const session = { id: 1, client };
  const show = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={cache}>
          <OverlayScope target={host}>
            <AiSetup
              session={session}
              healthy
              cache={cache}
              reportReady={ready}
            />
          </OverlayScope>
        </QueryClientProvider>,
      ),
    );
  await show();
  await tick();
  return {
    ai,
    sent,
    ready,
    async reopen() {
      await act(async () => root.render(null));
      await show();
      await tick();
    },
  };
}
const text = () => host.textContent;
const refuse = (code: string, status: number) =>
  Response.json({ error: { code, message: 'Invented' } }, { status });

test('one row sets every step of its checks, and different models show as such', async () => {
  const { ai, sent } = await open('connected');
  await choose('Grouping', 'Careful · ' + accounts.second);
  const careful = ai.profiles.find(
    ({ current }) => current.name === 'Careful',
  )!;
  expect(sent.at(-1)).toEqual({
    path: 'configuration',
    body: {
      expectedVersion: 1,
      checks: ['pair', 'split', 'cut-recheck'].map((step) => ({
        check: 'grouping',
        step,
        profileId: careful.id,
      })),
    },
  });
  expect(button('Attention').textContent).toBe('Metered · Anthropic API key');
  // Something other than this page set one step on its own.
  ai.configure({
    checks: [{ check: 'attention', step: 'rules', profileId: careful.id }],
  });
  await tick(1000);
  expect(button('Attention').textContent).toBe('Different models');
  await choose('Attention', 'Use main model');
  expect(sent.at(-1)!.body).toMatchObject({
    checks: [
      { check: 'new-requests', profileId: null },
      { check: 'answered-requests', profileId: null },
      { check: 'attention', profileId: null },
    ],
  });
  expect(button('Attention').textContent).toBe('Use main model');
});

test('AI turns on after a question, and off at once', async () => {
  const { sent } = await open('off');
  expect(text()).toContain('AI is off. Your model choices are saved.');
  await click('Turn AI on');
  expect(sent).toEqual([]);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain(
    'Send checks to the providers you chose?',
  );
  await act(async () =>
    [...dialog.querySelectorAll('button')]
      .find((node) => node.textContent === 'Turn AI on')!
      .click(),
  );
  await tick();
  expect(text()).toContain('AI is on.');
  await click('Turn AI off');
  expect(text()).toContain('AI is off. Your model choices are saved.');
});

test('AI cannot be turned on without a main model that works', async () => {
  const { ai } = await open('off');
  await click('Clear main model');
  expect(button('Main model').textContent).toBe('Choose a main model');
  expect(button('Turn AI on').disabled).toBe(true);
  const metered = ai.profiles.find(
    ({ current }) => current.name === 'Metered',
  )!;
  Object.assign(metered.check, { status: 'invalid', reason: 'unreachable' });
  await tick(1000);
  await choose('Main model', 'Metered · Anthropic API key');
  expect(button('Turn AI on').disabled).toBe(true);
  expect(text()).toContain('Could not reach the provider.');
});

test('a key whose models could not be read asks for a test and offers it', async () => {
  await open('unchecked');
  expect(text()).toContain(
    'Needs setup: Test the endpoint to validate this route.',
  );
  await click('Edit endpoint');
  await click('Check configuration');
  await click('Routing');
  expect(text()).not.toContain('Test the endpoint');
});

test.each([
  [
    'waiting',
    'Waiting for sign-in… You need a paid Claude plan.',
    ['Cancel sign-in'],
  ],
  [
    'timed-out',
    'Sign-in timed out. Try signing in again.',
    ['Sign in', 'Cancel'],
  ],
  ['failed', 'Could not sign in. Try signing in again.', ['Sign in', 'Cancel']],
  [
    'already-connected',
    'This account is already connected.',
    ['Sign in', 'Cancel'],
  ],
  [
    'confirm',
    `Use ${accounts.other} instead? Accomplice will send messages to this account.`,
    ['Confirm account', 'Cancel'],
  ],
  [
    'signed-out',
    "Accomplice couldn't connect to this account.Check this connection or sign in again.",
    ['Sign in again', 'Check connection'],
  ],
] as const)(
  'a sign-in that is %s shows the same after Settings reopens, with a way out',
  async (scenario, message, exits) => {
    const page = await open(scenario);
    for (const reopened of [false, true]) {
      if (reopened) await page.reopen();
      await click('Subscriptions');
      expect(text()).toContain(message);
      for (const exit of exits) expect(button(exit).disabled).toBe(false);
    }
    await click(exits[0]);
    if (scenario !== 'waiting' && scenario !== 'confirm')
      expect(text()).toContain('Waiting for sign-in…');
    else expect(text()).not.toContain(message);
    if (scenario === 'confirm') expect(text()).toContain(accounts.other);
  },
);

test('adding a subscription signs in, and its account names it', async () => {
  const { ai, sent } = await open('empty');
  await click('Subscriptions');
  await click('Add subscription');
  expect(sent).toEqual([]);
  expect(text()).toContain('Accomplice does not ask for your password.');
  expect(host.querySelector('input')).toBeNull();
  await click('Sign in');
  expect(sent.map(({ body }) => body)).toEqual([
    { kind: 'claude-subscription' },
    { action: 'start-sign-in', expectedVersion: 1 },
  ]);
  ai.finishSignIn(accounts.first);
  await tick(1000);
  expect(text()).toContain(accounts.first);
  expect(text()).toContain('Connected');
  expect(text()).toContain(
    'checks can cost money after the allowance runs out.',
  );
});

test('a held request resumes only after a review', async () => {
  const { sent } = await open('review');
  await click('Review connection');
  expect(text()).toContain(
    'Accomplice is keeping this check for review.Review the account',
  );
  expect(button('Acknowledge and resume').disabled).toBe(true);
  await click('I reviewed the account and billing settings.');
  await click('Acknowledge and resume');
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('A retry may use your allowance again.');
  await act(async () =>
    dialog.querySelector<HTMLElement>('[data-variant="primary"]')!.click(),
  );
  await tick();
  expect(sent.at(-1)!.body).toMatchObject({
    action: 'review-hold',
    call: 'call-1',
    acknowledge: true,
  });
  expect(text()).toContain('Connected');
});

test('disconnecting asks first and says which account', async () => {
  const { ai } = await open('confirm');
  await click('Subscriptions');
  await click('Disconnect');
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain(accounts.first);
  expect(dialog.textContent).toContain('AI will turn off.');
  await act(async () =>
    dialog.querySelector<HTMLElement>('[data-variant="primary"]')!.click(),
  );
  await tick();
  expect(ai.connections).toEqual([]);
  expect(text()).not.toContain(accounts.first);
  await click('Routing');
  expect(text()).toContain('AI is off.');
});

test('a profile names its account, and each listed model once', async () => {
  const { ai, sent } = await open('connected');
  await click('Profiles');
  await click('Add profile');
  expect(
    (await options('Provider')).map(({ textContent }) => textContent),
  ).toEqual([accounts.first, accounts.second, 'Anthropic API key']);
  await key(document.querySelector('[role="option"]')!, 'Escape');
  await choose('Provider', accounts.second);
  expect(text()).toContain(
    "This subscription model's limits are not verified.",
  );
  expect(text()).not.toContain('Output limit');
  const models = (await options('Model')).map(({ textContent }) => textContent);
  expect(new Set(models).size).toBe(models.length);
  await key(document.querySelector('[role="option"]')!, 'Escape');
  await choose('Model', 'claude-opus-5-6');
  await type('Name', 'Deep');
  await click('Save profile');
  expect(sent.at(-1)!.body).toEqual({
    kind: 'language',
    name: 'Deep',
    model: 'claude-opus-5-6',
    settings: {},
    target: {
      kind: 'remote',
      connectionId: ai.connections.find(
        ({ account }) => account === accounts.second,
      )!.id,
    },
  });
});

test('a provider without a model list takes a typed name', async () => {
  const { ai, sent } = await open('connected');
  const api = ai.connections.find(
    ({ label }) => label === 'Anthropic API key',
  )!;
  api.capabilities.listsModels = false;
  await tick(1000);
  await click('Profiles');
  await click('Add profile');
  await type('Name', 'Typed');
  await choose('Provider', 'Anthropic API key');
  expect((await type('Model', 'my-model')).placeholder).toBe(
    'Enter model name',
  );
  await click('Save profile');
  expect(sent.slice(-2).map(({ body }) => body)).toMatchObject([
    {
      action: 'edit-typed-models',
      models: ['claude-haiku-5-5', 'claude-sonnet-5-6', 'my-model'],
    },
    { model: 'my-model' },
  ]);
});

test('a list that cannot be read says so and can be tried again', async () => {
  let broken = true;
  const { sent } = await open('connected', (path) =>
    broken && path === 'models'
      ? refuse('storage_unavailable', 503)
      : undefined,
  );
  await click('Profiles');
  await click('Careful');
  await seconds(5);
  expect(text()).toContain('Models are unavailable');
  // The saved choice stays.
  expect(button('Model').textContent).toBe('claude-sonnet-5-6');
  broken = false;
  await click('Retry');
  await seconds(5);
  expect(sent.at(-1)!.body).toMatchObject({ action: 'recheck' });
  expect(text()).not.toContain('Models are unavailable');
});

test.each([
  ['a stale edit', () => refuse('ai_edit_conflict', 409), /Settings changed/],
  [
    'a lost reply',
    () => {
      throw new Error('reply lost');
    },
    /Could not save AI settings/,
  ],
] as const)('%s keeps what the owner typed', async (_, answer, message) => {
  let failing = true;
  const { ai, sent } = await open('connected', (path, init) =>
    failing && init?.method === 'PUT' && path.startsWith('profiles/')
      ? answer()
      : undefined,
  );
  await click('Profiles');
  await click('Fast');
  const name = await type('Name', 'Quick');
  const fast = ai.profiles[0]!;
  const opened = fast.current.id;
  // It changes elsewhere while the form is open.
  fast.current = { ...fast.current, id: 'newer', name: 'Faster' };
  await tick(1000);
  await click('Save profile');
  await seconds(10);
  expect(text()).toMatch(message);
  expect(name.isConnected && name.value).toBe('Quick');
  // What is saved shows beside it, and the edit was not made from it.
  expect(button('Faster')).toBeDefined();
  const edits = () =>
    sent.map(({ body }) => body as { expectedRevisionId?: string });
  expect(edits()[0]!.expectedRevisionId).toBe(opened);
  failing = false;
  await click('Save profile');
  expect(edits().at(-1)).toMatchObject({
    name: 'Quick',
    expectedRevisionId: 'newer',
  });
});

test('a failed refresh keeps the page and what was typed', async () => {
  let failing = false;
  await open('connected', () =>
    failing ? refuse('storage_unavailable', 503) : undefined,
  );
  await click('Profiles');
  await click('Fast');
  const name = await type('Name', 'Quick');
  failing = true;
  await seconds(20);
  expect(text()).toContain('AI settings are unavailable.');
  expect(text()).toContain('Subscriptions are unavailable.');
  expect(name.isConnected && name.value).toBe('Quick');
  await click('Routing');
  expect(button('Main model').textContent).toBe('Fast · ' + accounts.first);
  failing = false;
  await seconds(20);
  expect(text()).not.toContain('unavailable');
});

test('subscriptions that never loaded can be tried again', async () => {
  let failing = true;
  await open('connected', (path) =>
    failing && path === 'connections'
      ? refuse('storage_unavailable', 503)
      : undefined,
  );
  expect(text()).toContain('Subscriptions are unavailable.');
  expect(button('Main model')).toBeUndefined();
  failing = false;
  await click('Retry');
  expect(button('Main model').textContent).toBe('Fast · ' + accounts.first);
});

test('setup is ready only once AI is on', async () => {
  const { ai, ready } = await open('off');
  expect(
    [...document.querySelectorAll('[role="tab"]')].map(
      ({ textContent }) => textContent,
    ),
  ).toEqual([
    'Routing',
    'Profiles',
    'Endpoints and credentials',
    'Subscriptions',
  ]);
  expect(ready).toHaveBeenLastCalledWith(false);
  ai.configure({ enabled: true });
  await tick(1000);
  expect(ready).toHaveBeenLastCalledWith(true);
});

test('a key is saved again under the same identity after a lost reply, and never kept', async () => {
  const key = 'ui-test-provider-key-2e9714ed';
  const identities: (string | null)[] = [];
  await open('empty', (path, init) => {
    if (path !== 'credentials' || init?.method !== 'POST') return undefined;
    identities.push(new Headers(init.headers).get('idempotency-key'));
    if (identities.length === 1) throw new Error('reply lost');
    return undefined;
  });
  await click('Endpoints and credentials');
  await type('Credential name', 'Provider');
  const secret = await type('Provider key', key);
  const cached = () =>
    JSON.stringify(
      cache
        .getQueryCache()
        .getAll()
        .map((query) => query.state),
    );
  await click('Save credential');
  await seconds(2);
  expect(secret.value).toBe('');
  expect(text()).toContain('re-enter the same key');
  expect(cached()).not.toContain(key);
  expect(cache.getMutationCache().getAll()).toEqual([]);
  await type('Provider key', key);
  await click('Replay credential save');
  await seconds(1);
  expect(secret.value).toBe('');
  expect(identities).toHaveLength(2);
  expect(identities[0]).toBe(identities[1]);
  await type('Provider key', key);
  await click('Routing');
  expect(secret.isConnected).toBe(false);
  expect(secret.value).toBe('');
});
