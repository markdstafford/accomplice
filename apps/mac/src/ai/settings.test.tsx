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
  rejectedKey,
  silentAddress,
  silentKey,
  type AiScenario,
} from '../settings/ai.test-support.js';
import { AiSettings } from './settings.js';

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
const menuItem = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (node) => node.textContent === label,
  )!;
async function pick(menu: string, item: string) {
  await key(button(menu), 'Enter');
  await tick();
  await act(async () => menuItem(item).click());
  await tick(50);
}
const field = (label: string) =>
  document.querySelector<HTMLInputElement>(
    `[role="combobox"][aria-label="${label}"]`,
  )!;
const listed = () =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].map(
    (node) => node.textContent,
  );
async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function search(label: string, words: string) {
  await act(async () => {
    field(label).focus();
    field(label).click();
  });
  await fill(field(label), words);
}
/** Search for a model, then take the option with this exact name. */
async function choose(label: string, option: string) {
  await search(label, option === same ? '' : option);
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')]
      .find((node) => node.textContent === option)!
      .click(),
  );
  await tick(50);
}
const same = 'Same as everything else';
const leave = (label: string) => act(async () => field(label).blur());
async function submit(label: string) {
  await act(async () =>
    document
      .querySelector(`form[aria-label="${label}"]`)!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  await tick(50);
}
const dialog = () => document.querySelector('[role="dialog"]');
async function answer(label: string) {
  await act(async () =>
    [...dialog()!.querySelectorAll('button')]
      .find((node) => node.textContent === label)!
      .click(),
  );
  await tick(50);
}
const entry = (name: string, index = 0) =>
  [...document.querySelectorAll('[aria-label="Providers"] > li')].filter(
    (node) => node.firstElementChild!.textContent!.startsWith(name),
  )[index]!;
const warnings = () =>
  [...document.querySelectorAll('.ac-ui-banner')].map(
    (node) => node.textContent,
  );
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
) => Response | Promise<Response> | undefined;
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
      return (await reply(path, init)) ?? (await ai.fetch(url, init))!;
    },
  });
  cache = new QueryClient();
  const session = { id: 1, client };
  const show = () =>
    act(async () =>
      root.render(
        <QueryClientProvider client={cache}>
          <OverlayScope target={host}>
            <AiSettings session={session} healthy cache={cache} />
          </OverlayScope>
        </QueryClientProvider>,
      ),
    );
  await show();
  await tick();
  return {
    ai,
    sent,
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

const subscriptionModel = 'Haiku 5.5 · Anthropic subscription';

test('the sections come in order, with no tabs, and usage reads nothing until it is shown', async () => {
  const asked: string[] = [];
  await open('catalog-paged', (path) => {
    asked.push(path);
    return undefined;
  });
  expect(document.querySelector('[role="tab"]')).toBeNull();
  expect(
    [...host.querySelectorAll('[role="switch"], h2, h3')].map(
      (node) => node.textContent,
    ),
  ).toEqual([
    'Use AI',
    'Model',
    'Except',
    'Daily limit',
    'Providers',
    'Supporting models',
    'Usage',
  ]);
  await seconds(6);
  expect(asked).not.toContain('usage');
  await click('Show usage');
  expect(asked).toContain('usage');
  expect(document.querySelector('[aria-label="AI usage"]')).not.toBeNull();
  await click('Hide usage');
  expect(document.querySelector('[aria-label="AI usage"]')).toBeNull();
});

test('a fresh page asks for a provider, then a model, and turns nothing on by itself', async () => {
  const { ai, sent } = await open('empty');
  expect(text()).toContain(
    'Connect a subscription or an API key to use AI in Accomplice.',
  );
  expect(field('Use for everything').placeholder).toBe(
    'Connect a provider first',
  );
  expect(button('Use AI').disabled).toBe(true);
  await pick('Connect a provider…', 'Anthropic');
  expect(button('Connect a provider…')).toBeUndefined();
  await submit('Connect Anthropic');
  expect(sent.map(({ body }) => body)).toEqual([
    { kind: 'claude-subscription' },
    { action: 'start-sign-in', expectedVersion: 1 },
  ]);
  expect(text()).toContain(
    'Waiting for you to sign in. Finish in your browser, then come back.',
  );
  expect(text()).toContain('You need a paid plan to connect a subscription.');
  ai.finishSignIn(accounts.first);
  await seconds(6);
  expect(entry('Anthropic subscription').textContent).toContain(
    'Subscription · ' + accounts.first,
  );
  expect(field('Use for everything').value).toBe('');
  expect(field('Use for everything').placeholder).toBe('Choose a model');
  expect(text()).toContain('AI is off. Nothing is sent to your providers.');
  expect(button('Use AI').disabled).toBe(true);
  await choose('Use for everything', subscriptionModel);
  expect(field('Use for everything').value).toBe(subscriptionModel);
  expect(button('Use AI').getAttribute('aria-checked')).toBe('false');
  await click('Use AI');
  expect(button('Use AI').getAttribute('aria-checked')).toBe('true');
  expect(text()).toContain('AI is on.');
});

test('a search covers every page, by model, provider or account, and leaving keeps the choice', async () => {
  await open('catalog-paged');
  const main = 'Use for everything';
  await search(main, '');
  // Thirty at a time, and one more to ask for the rest.
  expect(listed()).toHaveLength(31);
  expect(listed().at(-1)).toBe('More results');
  await fill(field(main), 'flint-20b');
  expect(listed()).toEqual(['flint-20b · OpenRouter API key']);
  await fill(field(main), 'claude-opus subscription');
  expect(listed()).toEqual(['Opus 5.6 · Anthropic subscription']);
  await leave(main);
  expect(field(main).value).toBe(subscriptionModel);
  await search(main, 'nothing like it');
  expect(document.body.textContent).toContain('No matches.');
  await key(field(main), 'Escape');
  expect(field(main).value).toBe(subscriptionModel);
});

test('an area takes its own model for every step, and goes back to the main one', async () => {
  const { ai, sent } = await open('catalog-paged');
  await pick('Use a different model for…', 'Requests and attention');
  const area = 'Requests and attention';
  expect(document.activeElement).toBe(field(area));
  // Leaving it unset gives the area back.
  await leave(area);
  expect(field(area)).toBeNull();
  await pick('Use a different model for…', area);
  await choose(area, subscriptionModel);
  const main = ai.profiles[0]!;
  // The same model again makes no second profile, and is still a choice.
  expect(sent.filter(({ path }) => path === 'profiles')).toEqual([]);
  expect(sent.at(-1)!.body).toEqual({
    expectedVersion: 1,
    checks: [
      { check: 'new-requests', step: 'generation', profileId: main.id },
      { check: 'answered-requests', step: 'reply', profileId: main.id },
      { check: 'attention', step: 'rules', profileId: main.id },
    ],
  });
  await choose('Use for everything', 'Opus 5.6 · Anthropic subscription');
  expect(field(area).value).toBe(subscriptionModel);
  await choose('Summaries and outcomes', same);
  expect(sent.at(-1)!.body).toMatchObject({
    checks: [
      { check: 'details', profileId: null },
      { check: 'outcome', profileId: null },
    ],
  });
  expect(field('Summaries and outcomes')).toBeNull();
  // Something other than this page set one step on its own.
  ai.configure({
    checks: [{ check: 'attention', step: 'rules', profileId: null }],
  });
  await seconds(6);
  expect(field(area).value).toBe('');
  expect(field(area).placeholder).toBe('Different models');
});

test('a choice that cannot be saved keeps the old one, and a retry makes no second profile', async () => {
  let failing = true;
  const { sent } = await open('catalog-paged', (path, init) =>
    failing && path === 'configuration' && init?.method === 'PATCH'
      ? refuse('ai_edit_conflict', 409)
      : undefined,
  );
  const opus = 'Opus 5.6 · Anthropic subscription';
  await choose('Use for everything', opus);
  expect(field('Use for everything').value).toBe(subscriptionModel);
  expect(text()).toContain('Could not save');
  expect(text()).toContain(
    'Settings changed. Review the current values before trying again.',
  );
  failing = false;
  await choose('Use for everything', opus);
  expect(field('Use for everything').value).toBe(opus);
  expect(sent.filter(({ path }) => path === 'profiles')).toHaveLength(1);
});

test('the switch shows On only once the service accepts it', async () => {
  let failing = true;
  const { sent } = await open('off', (path, init) =>
    failing && path === 'configuration' && init?.method === 'PATCH'
      ? refuse('invalid_config', 400)
      : undefined,
  );
  await click('Use AI');
  await seconds(1);
  expect(button('Use AI').getAttribute('aria-checked')).toBe('false');
  expect(text()).toContain(
    'Could not turn on AI. Check the model and its provider.',
  );
  failing = false;
  await click('Use AI');
  expect(sent.at(-1)!.body).toEqual({ enabled: true, expectedVersion: 1 });
  expect(button('Use AI').getAttribute('aria-checked')).toBe('true');
});

test('a warning and its entry share the status, the action and what is under way', async () => {
  let held: (() => void) | undefined;
  const { ai } = await open('multiple-stops');
  expect(warnings()).toEqual([
    'OpenAI needs attention. The provider rejected the API key or its permissions. 340 checks are waiting.Replace key…',
    "OpenRouter isn't answering. Accomplice will keep trying. 93 checks are waiting.Try now",
  ]);
  expect(entry('OpenAI API key').textContent).toContain(
    'Pay as you go · Key ending 7d3e · Key rejected',
  );
  const tries = () =>
    [...document.querySelectorAll('button')].filter(({ textContent }) =>
      ['Try now', 'Trying…'].includes(textContent),
    );
  expect(tries()).toHaveLength(2);
  const real = ai.fetch;
  ai.fetch = async (url, init) => {
    if (init?.method === 'POST')
      await new Promise<void>((resolve) => (held = resolve));
    return real(url, init);
  };
  await act(async () => tries()[0]!.click());
  expect(tries().map((node) => [node.textContent, node.disabled])).toEqual([
    ['Trying…', true],
    ['Trying…', true],
  ]);
  await act(async () => held!());
  await tick(50);
  expect(tries()).toEqual([]);
  expect(warnings()).toHaveLength(1);
  // The other opens the editor in its entry, and moves the keyboard there.
  await act(async () => button('Replace key…').click());
  const input = entry('OpenAI API key').querySelector('input')!;
  expect(document.activeElement).toBe(input);
});

test('the count of waiting conversations is shown but not announced', async () => {
  await open('multiple-stops');
  expect(text()).toContain(
    'AI is on. 1,250 conversations are waiting to be checked.',
  );
  const announced = [...document.querySelectorAll('[role="status"]')].map(
    ({ textContent }) => textContent,
  );
  expect(announced).toContain('AI is on.');
  expect(announced.join()).not.toContain('1,250');
});

test('the grouping explanation follows the existing checked-conversation count', async () => {
  const { ai } = await open('multiple-stops');
  const sentence =
    'Accomplice groups messages into conversations before checking them.';
  expect(text()).not.toContain(sentence);
  ai.waiting.grouping = true;
  await seconds(5);
  expect(text()).toContain(sentence);
  ai.waiting.grouping = false;
  await seconds(5);
  expect(text()).not.toContain(sentence);
  ai.waiting.grouping = true;
  await seconds(5);
  expect(text()).toContain(sentence);
  await click('Use AI');
  await tick(50);
  expect(text()).not.toContain(sentence);
});

test('a stopped provider leaves AI on, and shows while AI is off too', async () => {
  await open('off-with-stop');
  expect(warnings()).toHaveLength(1);
  expect(button('Use AI').disabled).toBe(false);
  expect(text()).toContain('AI is off. Nothing is sent to your providers.');
});

test('Check connection clears the Claude Code stop without changing the selected model', async () => {
  const { ai, sent } = await open('catalog-paged');
  const original = field('Use for everything').value;
  const connection = ai.connections[0]!;
  connection.reason = 'version-unsupported';
  connection.requiredVersion = '2.1.328';
  await seconds(20);
  expect(text()).toContain(
    'Accomplice needs Claude Code 2.1.328 or later. Install or update it, then choose Check connection.',
  );
  expect(text()).toContain('Claude Code needed');
  await click('Check connection');
  expect(sent.at(-1)!.body).toMatchObject({ action: 'recheck' });
  expect(text()).not.toContain('Claude Code needed');
  expect(field('Use for everything').value).toBe(original);
});

test('a held request resumes only after the owner says it was reviewed', async () => {
  const { ai, sent } = await open('review');
  ai.connections[0]!.review!.ready = false;
  await seconds(20);
  await click('Check connection');
  expect(sent.at(-1)!.body).toMatchObject({ action: 'recheck' });
  expect(ai.connections[0]!.review).toEqual({ call: 'call-1', ready: true });
  expect(text()).toContain('Needs review');
  await act(async () => button('Review…').click());
  const review = document.querySelector(
    'form[aria-label="Review held request"]',
  )!;
  expect(review.contains(document.activeElement)).toBe(true);
  expect(review.textContent).toContain('A retry may use your allowance again.');
  expect(button('Acknowledge and resume').disabled).toBe(true);
  await click('I reviewed the account and billing settings.');
  await submit('Review held request');
  expect(sent.at(-1)!.body).toMatchObject({
    action: 'review-hold',
    call: 'call-1',
    acknowledge: true,
  });
  expect(warnings()).toEqual([]);
});

test('signing in as someone else changes nothing until the owner agrees', async () => {
  const { ai, sent } = await open('confirm');
  expect(dialog()!.textContent).toContain('Use priya@example.test instead?');
  expect(dialog()!.textContent).toContain(
    'You signed in as priya@example.test. This provider uses morgan@example.test. If you switch, your messages go to the new account.',
  );
  await answer('Cancel');
  expect(sent.at(-1)!.body).toMatchObject({ action: 'cancel-sign-in' });
  expect(ai.connections[0]!.account).toBe(accounts.first);
  expect(dialog()).toBeNull();
});

test('two accounts are told apart wherever one is named', async () => {
  const { ai } = await open('duplicate-accounts');
  expect(warnings()[0]).toContain(
    'Claude signed out morgan@personal.example.test. 52 checks are waiting.',
  );
  expect(field('Summaries and outcomes').value).toBe(
    'Sonnet 5.6 · morgan@personal.example.test · Anthropic subscription',
  );
  await pick(
    'Actions for Anthropic subscription · morgan@personal.example.test',
    'Disconnect…',
  );
  expect(dialog()!.textContent).toContain(
    'Disconnect Anthropic subscription · morgan@personal.example.test?',
  );
  expect(dialog()!.textContent).toContain(
    'Summaries and outcomes will use Haiku 5.5 · morgan@example.test · Anthropic subscription instead.',
  );
  // It changed while the question was open, so the answer is asked for again.
  ai.connections[1]!.version++;
  await seconds(6);
  await answer('Disconnect');
  expect(dialog()!.textContent).toContain('Settings changed.');
  expect(ai.connections).toHaveLength(2);
  await answer('Disconnect');
  expect(ai.connections).toHaveLength(1);
  // The name that is left needs nothing more.
  expect(field('Use for everything').value).toBe(subscriptionModel);
});

test('a refused key keeps the form and leaves no provider behind', async () => {
  const { ai } = await open('empty');
  await pick('Connect a provider…', 'OpenRouter');
  const input = () =>
    document.querySelector<HTMLInputElement>('input[name="key"]')!;
  await fill(input(), rejectedKey);
  await submit('Connect OpenRouter');
  expect(text()).toContain("OpenRouter didn't accept this key.");
  expect(input().value).toBe(rejectedKey);
  expect(ai.connections).toEqual([]);
  await fill(input(), 'invented-key-91c0');
  await submit('Connect OpenRouter');
  expect(entry('OpenRouter API key').textContent).toContain(
    'Pay as you go · Key ending 91c0',
  );
  expect(button('Connect a provider…')).toBeDefined();
});

test('a new key that is not accepted leaves the provider as it was', async () => {
  const { ai } = await open('catalog-paged');
  const name = 'OpenRouter API key';
  const before = structuredClone(ai.connections);
  await pick('Actions for ' + name, 'Replace key…');
  const input = () => entry(name).querySelector('input')!;
  for (const [key, message] of [
    [rejectedKey, "OpenRouter didn't accept this key."],
    [
      silentKey,
      "OpenRouter isn't answering. Check your connection, then try again.",
    ],
  ] as const) {
    await fill(input(), key);
    await submit('Replace key');
    expect(entry(name).textContent.split(message)).toHaveLength(2);
    expect(entry(name).textContent).toContain('Key ending 91c0');
    expect(ai.connections).toEqual(before);
    expect(warnings()).toEqual([]);
  }
  await fill(input(), 'invented-key-5b1d');
  await submit('Replace key');
  expect(entry(name).textContent).toContain('Key ending 5b1d');
  expect(entry(name).querySelector('input')).toBeNull();
});

test('another address keeps its rules, and asks for models it cannot list', async () => {
  const { ai, sent } = await open('empty');
  await pick('Connect a provider…', 'Another address');
  await type('Name', 'Company gateway');
  await type('Address', silentAddress);
  const input = () =>
    document.querySelector<HTMLInputElement>('input[name="key"]')!;
  await fill(input(), 'invented-key-5b1d');
  await submit('Connect Another address');
  expect(text()).toContain(
    "Company gateway isn't answering. Check the address, then try again.",
  );
  expect(ai.connections).toEqual([]);
  await type('Address', 'http://127.0.0.1:9090');
  expect(input()).toBeNull();
  expect(button('Connect').disabled).toBe(true);
  await click('Allow unencrypted loopback');
  await submit('Connect Another address');
  expect(
    sent.filter(({ path }) => path === 'connections').at(-1)!.body,
  ).toEqual({
    kind: 'api',
    name: 'Company gateway',
    baseAddress: 'http://127.0.0.1:9090',
    protocol: 'openai-compatible',
    allowInsecureLoopback: true,
  });
  expect(entry('Company gateway').textContent).toContain('No API key');
  await type('Models', ' small-1, large-2,, small-1 ');
  await submit('Edit models');
  expect(sent.at(-1)!.body).toMatchObject({
    action: 'edit-typed-models',
    models: ['small-1', 'large-2'],
  });
  expect(entry('Company gateway').textContent).toContain(
    'Models: small-1, large-2',
  );
  await search('Use for everything', '');
  expect(listed()).toEqual([
    'small-1 · Company gateway',
    'large-2 · Company gateway',
  ]);
});

test.each([
  ['timed-out', 'Sign-in timed out. Try signing in again.'],
  ['failed', 'Could not sign in. Try signing in again.'],
  ['already-connected', 'This account is already connected.'],
] as const)(
  'a first sign-in that is %s says so after Settings reopens, and can be left',
  async (scenario, message) => {
    const page = await open(scenario);
    await page.reopen();
    expect(text()).toContain(message);
    await click('Cancel');
    await tick(50);
    expect(text()).not.toContain(message);
    expect(page.ai.connections).toHaveLength(1);
    expect(button('Connect a provider…')).toBeDefined();
  },
);

test('a model its provider turned down says so beside the choice', async () => {
  await open('model-rejected');
  expect(warnings()).toEqual([]);
  expect(field('Use for everything').value).toBe(subscriptionModel);
  expect(text()).toContain(
    'Claude rejected Haiku 5.5. Choose a different model or check the connection.',
  );
  expect(button('Check connection')).toBeDefined();
});

test('a failed read keeps the page, and never shows a stale Ready', async () => {
  let failing = false;
  await open('catalog-paged', () =>
    failing ? refuse('storage_unavailable', 503) : undefined,
  );
  expect(text()).toContain('Ready · Qwen3 0.6B · Runs on this Mac');
  failing = true;
  await seconds(20);
  expect(text()).toContain('AI settings are unavailable.');
  expect(field('Use for everything').value).toBe(subscriptionModel);
  expect(text()).not.toContain('Ready ·');
  expect(text()).toContain('Similar text status is unavailable.');
  failing = false;
  await seconds(20);
  expect(text()).not.toContain('unavailable');
});

const limit = () => {
  const label = [...document.querySelectorAll('label')].find(
    (node) => node.textContent === 'Checks per day',
  )!;
  const input = document.getElementById(label.htmlFor) as HTMLInputElement;
  return { input, field: label.parentElement! };
};
const limitText = () =>
  [...limit().field.querySelectorAll('p')].map((node) =>
    node.textContent.replaceAll('\u00a0', ' '),
  );
const limits = (sent: { path: string; body: unknown }[]) =>
  sent.filter(({ path }) => path === 'configuration').map(({ body }) => body);
const help = [
  'About 170 conversations a day',
  'A check is one question Accomplice asks AI, such as whether a message needs your reply. A conversation takes about 6 on average.',
];

test('the daily limit says what it covers, what is used and when it starts over', async () => {
  const { ai } = await open('connected');
  expect(limit().input.value).toBe('1,000');
  expect(limitText()).toEqual([
    ...help,
    '312 of 1,000 checks used today.',
    'Resets tomorrow at 12:00 AM.',
  ]);
  const described = limit().input.getAttribute('aria-describedby')!.split(' ');
  expect(
    described.map((id) => document.getElementById(id)?.textContent),
  ).toEqual(help);
  // A count that keeps changing is not read out.
  expect(limit().field.querySelector('[role="status"] p')).toBeNull();

  ai.today.used = 1000;
  ai.waiting.conversations = 1250;
  await seconds(5);
  expect(limitText()).toEqual([
    ...help,
    "AI reached today's limit. Waiting checks can continue tomorrow at 12:00 AM, or when you raise the limit.",
  ]);
  expect(host.textContent).toContain(
    'AI is paused until the daily limit resets. 1,250 conversations are waiting to be checked.',
  );
  expect(host.textContent).not.toContain('AI is on.');
  expect(warnings()).toEqual([]);

  await click('Use AI');
  await tick(50);
  expect(limitText()).toEqual(help);
  expect(host.textContent).toContain('AI is off.');
});

test('a new limit saves once, on Enter or on leaving, and only then changes', async () => {
  const { sent } = await open('connected');
  const { input } = limit();
  await act(async () => input.focus());
  await fill(input, ' 2,000 ');
  expect(limitText()[0]).toBe('About 330 conversations a day');
  expect(limitText()[2]).toBe('312 of 1,000 checks used today.');
  await seconds(6);
  // Typing sends nothing, and a read does not replace what is typed.
  expect(limits(sent)).toEqual([]);
  expect(input.value).toBe(' 2,000 ');
  await key(input, 'Enter');
  await act(async () => input.blur());
  await tick(50);
  expect(limits(sent)).toEqual([{ dailyCheckLimit: 2000, expectedVersion: 1 }]);
  expect(input.value).toBe('2,000');
  expect(limitText()[2]).toBe('312 of 2,000 checks used today.');
  expect(limit().field.textContent).toContain('Saved');

  await act(async () => input.focus());
  await fill(input, '312');
  await act(async () => input.blur());
  await tick(50);
  expect(limits(sent)).toHaveLength(2);
  expect(limitText()[2]).toContain("AI reached today's limit.");
});

test('anything that is not a limit goes back to the last one in silence', async () => {
  const { sent } = await open('connected');
  const { input } = limit();
  for (const text of [
    '',
    ' ',
    '0',
    '-5',
    '12.5',
    'abc',
    '1,00',
    '10,00,000',
    '1 000',
    '1000000000',
    '1,000',
  ]) {
    await fill(input, text);
    if (text !== '1,000')
      expect(limitText()[0]).toBe('About 170 conversations a day');
    // React listens for the event that does bubble.
    await act(async () => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    });
    await tick();
    expect(input.value).toBe('1,000');
  }
  expect(limits(sent)).toEqual([]);
  expect(limit().field.querySelector('[data-feedback="failed"]')).toBeNull();
});

test('a limit that is not saved goes back, and says what to do', async () => {
  let answer = () => refuse('internal_error', 500);
  const { ai } = await open('connected', (path, init) =>
    path === 'configuration' && init?.method === 'PATCH' ? answer() : undefined,
  );
  const { input } = limit();
  await fill(input, '500');
  await key(input, 'Enter');
  await tick(50);
  expect(input.value).toBe('1,000');
  expect(limit().field.textContent).toContain('Could not save');
  // Someone else changed it meanwhile.
  answer = () => refuse('ai_edit_conflict', 409);
  ai.configure({ dailyCheckLimit: 750 });
  await fill(input, '600');
  await key(input, 'Enter');
  await tick(50);
  expect(input.value).toBe('750');
  expect(limit().field.textContent).toContain('Settings changed.');
});

test('turning AI off right after typing a limit saves both, in that order', async () => {
  const { sent } = await open('connected');
  const { input } = limit();
  await fill(input, '500');
  await key(input, 'Enter');
  await click('Use AI');
  await tick(50);
  expect(limits(sent)).toEqual([
    { dailyCheckLimit: 500, expectedVersion: 1 },
    { enabled: false, expectedVersion: 2 },
  ]);
  // Once both are saved, the next one starts from the version they left.
  await fill(input, '400');
  await key(input, 'Enter');
  await tick(50);
  expect(limits(sent).at(-1)).toEqual({
    dailyCheckLimit: 400,
    expectedVersion: 3,
  });
});

/** Settings where saves with this in them wait, then get this answer. */
async function holding(scenario: AiScenario, part: string) {
  const held: ((reply: Response) => void)[] = [];
  const opened = await open(scenario, (path, init) =>
    path === 'configuration' &&
    init?.method === 'PATCH' &&
    String(init.body).includes(part)
      ? new Promise<Response>((answer) => held.push(answer))
      : undefined,
  );
  const answer = async (reply: Response) => {
    await act(async () => held.shift()!(reply));
    await tick(50);
  };
  return { ...opened, answer };
}
const isOn = () => button('Use AI').getAttribute('aria-checked');
const notTurnedOn =
  "AI wasn't turned on because the daily limit wasn't saved. Try again.";

test('AI is turned off even when the limit saved before it fails', async () => {
  const { ai, sent, answer } = await holding('connected', 'dailyCheckLimit');
  const { input } = limit();
  await fill(input, '500');
  await key(input, 'Enter');
  await click('Use AI');
  // A second press while the first one waits is not another save.
  await click('Use AI');
  // Something else changed the settings, so the limit meets a conflict.
  const { version } = ai.configure({});
  await answer(refuse('ai_edit_conflict', 409));
  expect(limits(sent)).toEqual([
    { dailyCheckLimit: 500, expectedVersion: 1 },
    { enabled: false, expectedVersion: version },
  ]);
  expect(isOn()).toBe('false');
  expect(limit().input.value).toBe('1,000');
  expect(limit().field.textContent).toContain('Settings changed.');
  expect(text()).not.toContain(notTurnedOn);
});

test('AI is not turned on when the limit saved before it fails, and says why', async () => {
  const { sent, answer } = await holding('off', 'dailyCheckLimit');
  const { input } = limit();
  await fill(input, '500');
  await key(input, 'Enter');
  await click('Use AI');
  await answer(refuse('internal_error', 500));
  expect(limits(sent)).toHaveLength(1);
  expect(isOn()).toBe('false');
  expect(text()).toContain(notTurnedOn);
  // The limit is known again once it is saved, and the switch works.
  await fill(input, '400');
  await key(input, 'Enter');
  await answer(refuse('internal_error', 500));
  await click('Use AI');
  expect(isOn()).toBe('true');
  expect(text()).not.toContain(notTurnedOn);
});

test('a limit is saved after a choice that failed, and each says how it went', async () => {
  const { sent, answer } = await holding('connected', 'enabled');
  await click('Use AI');
  const { input } = limit();
  await fill(input, '500');
  await key(input, 'Enter');
  await answer(refuse('internal_error', 500));
  expect(limits(sent)).toEqual([
    { enabled: false, expectedVersion: 1 },
    { dailyCheckLimit: 500, expectedVersion: 1 },
  ]);
  expect(input.value).toBe('500');
  expect(limit().field.textContent).toContain('Saved');
  expect(isOn()).toBe('true');
  expect(text()).toContain('Could not turn off AI. Try again.');
});

test('the switch works while a model is being saved', async () => {
  const { sent, answer } = await holding('catalog-paged', 'mainProfileId');
  await choose('Use for everything', 'Opus 5.6 · Anthropic subscription');
  await click('Use AI');
  await answer(refuse('internal_error', 500));
  expect(limits(sent).at(-1)).toMatchObject({ enabled: false });
  expect(isOn()).toBe('false');
});

test('without a provider the limit is shown and cannot be changed', async () => {
  await open('empty');
  expect(limit().input.disabled).toBe(true);
  expect(limitText()).toEqual(help);
});

const heldText =
  'Accomplice will try again after the daily limit resets or you raise it.';
test.each<[string, string, string[]]>([
  ['daily-limit', 'daily-limit', [heldText]],
  [
    'unreadable',
    'daily-limit',
    ["Accomplice couldn't read the AI provider's answer.", heldText],
  ],
  [
    'key',
    'daily-limit',
    ['The AI provider rejected the API key or its permissions.', heldText],
  ],
  [
    'daily-limit',
    'provider',
    ['Accomplice will try again when the AI provider is available.'],
  ],
  ['daily-limit', 'soon', ['Accomplice will try again soon.']],
  ['daily-limit', 'off', ['AI is off.']],
  [
    'daily-limit',
    'review',
    [
      'The account or billing settings need review.',
      'Review the provider in Settings › AI to continue this check.',
    ],
  ],
])(
  'an incomplete check that is there for %s and waits for %s',
  async (reason, condition, lines) => {
    const row = { reason, condition, retryAtMs: null };
    await open('connected', (path) =>
      path === 'incomplete-checks'
        ? Response.json({
            items: [
              {
                ...row,
                id: 'check-1',
                check: 'details',
                conversation: { id: 'r-1', label: 'Plan the garden party' },
              },
            ],
            next: null,
            other: [{ ...row, check: 'grouping' }],
          })
        : undefined,
    );
    const said = (node: Element) =>
      [...node.querySelectorAll('p')].map(({ textContent }) => textContent);
    const table = document.querySelector('[aria-label="Incomplete checks"]')!;
    expect(said([...table.querySelectorAll('td')].at(-1)!)).toEqual(lines);
    const other = [...document.querySelectorAll('h3')].find(
      ({ textContent }) => textContent === 'Other incomplete checks',
    )!;
    expect(said(other.nextElementSibling!)).toEqual([
      'Grouping conversations',
      ...lines,
    ]);
  },
);
