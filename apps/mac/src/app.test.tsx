// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import {
  marker,
  slackCreateAppUrl,
  type Source,
  type ViewRow,
} from '@accomplice/contract';
import { createAiFixture, rejectedKey } from './settings/ai.test-support.js';
import { App } from './app.js';
import {
  createSettingsFixture,
  sampleSlackReconciliation,
} from './settings/fixture.test-support.js';
import { ScratchList } from './live/scratch-list.js';
import type { ViewPresentation } from './live/use-live-view.js';
import {
  caught,
  changedSecret,
  origin,
  deferred,
  failure,
  Fixture,
  health,
  json,
  motionRecord,
  motionValue,
  ref,
  row,
  snapshot,
} from './app.test-support.js';
import { fakeFirstRun } from './onboarding/first-run.test-support.js';
import { createClientCache } from './live/cache.js';
import { attemptMs } from './connection/controller.js';
import { sourceWarning } from './shell/source-health.js';
import type { ConnectionInfo, ReleaseState } from './connection/native.js';
import { itemKey, type ViewState } from './live/reducer.js';

const parseMarkdownBody = vi.hoisted(() => vi.fn());
vi.mock('@accomplice/markdown', async (load) => {
  const actual = await load<typeof import('@accomplice/markdown')>();
  return {
    ...actual,
    contentRemarkPlugins: () => [
      ...actual.contentRemarkPlugins(),
      () => () => {
        parseMarkdownBody();
      },
    ],
  };
});

let root: Root | undefined;
let host: HTMLDivElement;
let media: EventTarget & { matches: boolean };
let animate: ReturnType<typeof vi.fn>;
const combo = (label: string) =>
  document.querySelector<HTMLButtonElement>(
    `[role="combobox"][aria-label="${label}"]`,
  )!;
async function chooseOption(label: string, option: string) {
  const trigger = combo(label);
  act(() => trigger.focus());
  await press('Enter', trigger);
  await tick(16);
  const choice = options().find(
    (node) => node.textContent === option,
  ) as HTMLElement;
  expect(choice, option).toBeDefined();
  await press('Enter', choice);
  await tick(25);
}
const tick = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const options = () => [...document.querySelectorAll('[role="option"]')];
const count = () => document.querySelector('[aria-label="Item count"]');
const list = () => document.querySelector<HTMLElement>('[role="listbox"]')!;
const selection = () =>
  list()?.querySelector('[aria-selected="true"]:not([hidden] *)')?.textContent;
const settingsPage = () => document.querySelector('.ac-ui-settings')!;
const motionLabels: Record<string, string> = {
  slide: 'Slide',
  lift: 'Lift',
  crossfade: 'Crossfade in place',
  calm: 'Calm',
};
const radio = (choice: string) =>
  [
    ...document.querySelectorAll<HTMLButtonElement>('button[role="radio"]'),
  ].find((item) => item.textContent === motionLabels[choice])!;
const checked = (choice: string) =>
  radio(choice).getAttribute('aria-checked') === 'true';
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (button) => button.textContent === name,
  )!;
const press = (key: string, target: HTMLElement = list()) =>
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  });
const commandZ = (target = document.activeElement) =>
  act(async () => {
    target?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'z',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('innerWidth', 1280);
  media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => media);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  animate = vi.fn(() => ({ cancel: vi.fn(), finished: new Promise(() => {}) }));
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: vi.fn(),
    configurable: true,
  });
  Object.defineProperty(Element.prototype, 'animate', {
    value: animate,
    configurable: true,
  });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  host.remove();
  Reflect.deleteProperty(Element.prototype, 'animate');
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(
  service: Fixture,
  transport = true,
  cache?: QueryClient,
  viewId = 'scratch',
) {
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <App
        initialViewId={viewId}
        native={service.native}
        {...(transport ? { fetch: service.fetch } : {})}
        {...(cache ? { cache } : {})}
      />,
    );
  });
  await tick();
}
async function send(
  service: Fixture,
  ...events: Parameters<Fixture['streams'][number]['send']>
) {
  await act(async () => {
    service.streams.at(-1)!.send(...events);
  });
}

test('one consent starts one update and the window follows it through handoff', async () => {
  const { native, fetch, updateFixture } = createSettingsFixture(
    new URLSearchParams({ update: 'handoff' }),
  );
  const releaseUpdate = native.releaseUpdate!;
  const consent = deferred<ReleaseState>();
  const start = vi.fn(async (id: string) => {
    const handoff = await consent.promise;
    await releaseUpdate(id);
    return handoff;
  });
  native.releaseUpdate = (id) => (id ? start(id) : releaseUpdate());
  root = createRoot(host);
  await act(async () => root?.render(<App native={native} fetch={fetch} />));
  await tick();

  await act(async () => button('Update').click());
  await act(async () => button('Restart to update').click());
  const progress = () => button('Updating…');
  expect(progress()).toBeDefined();
  expect(button('Restart to update')).toBeUndefined();
  expect(start).toHaveBeenCalledOnce();

  await act(async () =>
    consent.resolve({
      state: 'preparing',
      step: 'installing',
      version: '1.0.2',
      received: 0,
      total: null,
      notes: [],
      missingHistory: false,
    }),
  );
  expect(progress()).toBeDefined();
  expect(host.ownerDocument.body.textContent).toContain('Installing 1.0.2…');
  expect(button('Restart to update')).toBeUndefined();

  updateFixture.saving();
  await tick(2_000);
  expect(host.textContent).toContain('Saving a copy of your data…');
  expect(progress()).toBeUndefined();
});

async function startUpdate(mode = 'running') {
  const service = createSettingsFixture(new URLSearchParams({ update: mode }));
  root = createRoot(host);
  await act(async () =>
    root?.render(<App native={service.native} fetch={service.fetch} />),
  );
  await tick();
  if (mode === 'running') {
    await act(async () => button('Update').click());
    await act(async () => button('Restart to update').click());
  }
  return service.updateFixture;
}
const updateStatus = () =>
  document.querySelector('.ac-ui-popover-status [role="status"]')?.textContent;
const updateBar = () =>
  document.querySelector<HTMLProgressElement>('progress')!;

test('a running update shows its amount, then its later steps, without announcing each megabyte', async () => {
  const update = await startUpdate();
  expect(updateStatus()).toBe('Downloading 1.0.2…');
  update.progress('downloading', 34_900_000);
  await tick(500);
  expect(updateStatus()).toBe('Downloading 1.0.2: 34 of 85 MB');
  expect(updateBar().value / updateBar().max).toBeCloseTo(0.409, 2);
  const amount = [...document.querySelectorAll('[role="status"] span')].find(
    (node) => node.textContent?.includes('MB'),
  );
  expect(amount?.getAttribute('aria-hidden')).toBe('true');

  update.progress('checking');
  await tick(500);
  expect(updateStatus()).toBe('Checking the download…');
  expect(updateBar().value).toBe(updateBar().max);
  expect(button('Cancel')).toBeDefined();

  await act(async () => update.settle('installing'));
  expect(updateStatus()).toBe('Installing 1.0.2…');
  expect(button('Cancel')).toBeUndefined();
  expect(button('Not now')).toBeUndefined();
  expect(update.attempts()).toBe(1);
});

test.each(['downloading', 'checking'] as const)(
  'canceling while %s says so, is not a failure, and can be started again',
  async (step) => {
    const update = await startUpdate();
    update.progress(step, 1_000_000);
    await tick(500);
    await act(async () => button('Cancel').click());
    expect(updateStatus()).toBe('Canceling…');
    expect(button('Cancel').disabled).toBe(true);
    await act(async () => button('Cancel').click());
    expect(update.cancels()).toBe(1);

    await act(async () => update.settle('canceled'));
    expect(updateStatus()).toBe('Update canceled. You’re still using 1.0.0.');
    expect(document.body.textContent).not.toContain('wasn’t updated');
    expect(button('Update')).toBeDefined();
    await tick(60_000);
    expect(button('Update failed')).toBeUndefined();

    await act(async () => button('Restart to update').click());
    expect(update.attempts()).toBe(2);
    expect(updateStatus()).toBe('Downloading 1.0.2…');
    expect(button('Cancel').disabled).toBe(false);
  },
);

test('a cancel the installer beat does nothing and never claims to have canceled', async () => {
  const update = await startUpdate();
  update.progress('checking');
  await tick(500);
  update.takeOver();
  await act(async () => button('Cancel').click());
  expect(document.body.textContent).not.toContain('Update canceled');
  await act(async () => update.settle('installing'));
  expect(updateStatus()).toBe('Installing 1.0.2…');
  expect(button('Cancel')).toBeUndefined();
});

test('a failure is still a failure when an earlier cancel was refused', async () => {
  const update = await startUpdate();
  update.takeOver();
  await act(async () => button('Cancel').click());
  await act(async () => update.settle('failed'));
  expect(button('Update failed')).toBeDefined();
  expect(document.body.textContent).toContain('Accomplice wasn’t updated');
  expect(document.body.textContent).not.toContain('Update canceled');
});

test('a reloaded window finds the running update and can still cancel it', async () => {
  const update = await startUpdate('downloading');
  await act(async () => button('Updating…').click());
  expect(updateStatus()).toBe('Downloading 1.0.2: 34 of 85 MB');
  await act(async () => button('Cancel').click());
  await tick(500);
  expect(updateStatus()).toBe('Canceling…');
  expect(update.cancels()).toBe(1);
  expect(update.attempts()).toBe(0);
  update.settle('canceled');
  await tick(500);
  expect(updateStatus()).toBe('Update canceled. You’re still using 1.0.0.');
  expect(button('Restart to update')).toBeDefined();
});

test('a current built-in preview dwells only after settings arrive, lingers on open and purges on withdrawal', async () => {
  const service = new Fixture();
  const viewId = 'local-catch-up';
  const directory = (total: number) => ({
    views: [
      {
        key: 'catch-up' as const,
        definition: {
          id: viewId,
          ownerId: 'local',
          itemKind: 'conversation',
          name: 'Catch up',
          sort: [],
          rowProperties: ['title'],
          pinnedPreviewProperties: [],
          shipped: true,
          pinned: false,
        },
        catalog: [],
        counts: { total, unread: total },
      },
    ],
  });
  const scopeVersion = 'S'.repeat(43);
  const makeRow = (suffix: string): ViewRow => {
    const id = 'r-' + suffix.repeat(43);
    return {
      itemRef: { kind: 'conversation', id },
      occurrenceId: id,
      fields: { title: 'Conversation ' + suffix },
      action: { scopeVersion, activeChoice: null, checking: false },
      unread: true,
    };
  };
  const [first, second] = [makeRow('a'), makeRow('b')] as const;
  const checkpoint = (position: number) =>
    marker.parse(
      btoa(JSON.stringify([1, 'test-database', position])).replace(/=+$/, ''),
    );
  const preview = (title: string, position: number) =>
    json({
      itemRef: first.itemRef,
      marker: checkpoint(position),
      title,
      place: 'Release planning',
      pins: [],
      places: [],
      messages: [],
      asks: null,
      attention: null,
      links: [],
    });
  const config = deferred<Response>();
  const late = deferred<Response>();
  const open = vi.fn(() => failure(400, 'invalid_request'));
  let reads = 0;
  const transport = service.fetch;
  service.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/v1/views/' + viewId + '/snapshot')
      return json({
        viewId,
        marker: checkpoint(1),
        items: [first, second],
        count: 2,
        directory: directory(2),
      });
    if (url.pathname === '/v1/settings') return config.promise;
    if (url.pathname === '/v1/items/' + first.itemRef.id + '/preview')
      return ++reads === 1 ? preview('Authorized preview', 1) : late.promise;
    if (url.pathname === '/v1/items/' + first.itemRef.id + '/open')
      return open();
    return transport(input, init);
  };
  await mount(service, true, undefined, viewId);
  await send(service, caught(1, checkpoint(1)));
  await act(async () => (options()[0] as HTMLElement).click());
  act(() => list().focus());
  expect(host.textContent).toContain('Authorized preview');
  await tick(1000);
  expect(open).not.toHaveBeenCalled();
  await act(async () => config.resolve(json({ openDwellThresholdMs: 125 })));
  await tick(124);
  expect(open).not.toHaveBeenCalled();
  await tick(1);
  expect(open).toHaveBeenCalledOnce();
  await send(
    service,
    {
      type: 'view-left',
      viewId,
      itemRef: first.itemRef,
      position: 2,
      reason: 'opened',
    },
    { type: 'view-directory', directory: directory(1), position: 2 },
    { type: 'preview-invalidated', itemRef: first.itemRef, position: 2 },
    caught(2, checkpoint(2)),
  );
  expect(selection()).toBe('Conversation a');
  expect(options()).toHaveLength(2);
  expect(count()?.textContent).toBe('1 unread | 1 total');
  await send(service, {
    type: 'withdrawn',
    itemRefs: [first.itemRef],
    position: 3,
    early: true,
  });
  expect(options()).toHaveLength(1);
  expect(selection()).toBeUndefined();
  await act(async () => late.resolve(preview('Withdrawn late preview', 2)));
  expect(host.textContent).not.toContain('Withdrawn late preview');
  expect(host.textContent).not.toContain('Conversation a');
});

test('Done advances once when the live leave beats its receipt, and Undo survives feedback expiry', async () => {
  const service = new Fixture();
  const viewId = 'local-all';
  const scopeVersion = 'S'.repeat(43);
  const actionId = '67bde711-d454-45bd-ba95-523d86d408aa';
  const undoId = '67bde711-d454-45bd-ba95-523d86d408ab';
  const items: ViewRow[] = ['First', 'Second', 'Third'].map((title, index) => {
    const id = 'r-' + String(index).repeat(43);
    return {
      itemRef: { kind: 'conversation', id },
      occurrenceId: id,
      fields: { title },
      action: { scopeVersion, checking: false, activeChoice: null },
    };
  });
  const first = items[0]!;
  const target = first.itemRef.id;
  const done = deferred<Response>();
  const final = deferred<Response>();
  const revoked = deferred<Response>();
  const finalId = '67bde711-d454-45bd-ba95-523d86d408ac';
  const revokedId = '67bde711-d454-45bd-ba95-523d86d408ad';
  const detail = (suppressed: boolean, id = actionId, kind = 'done') => ({
    itemId: target,
    scopeVersion,
    state: 'pending',
    topAsk: null,
    checking: false,
    activeChoice: suppressed ? { kind, actionId: id } : null,
    attention: suppressed ? 'none' : null,
    suppressed,
    breakthrough: null,
    partsMarkedEarlier: null,
    lastOpenedAt: 1000,
    why: null,
  });
  const doneRequest = vi.fn(() => done.promise);
  const muteRequest = vi
    .fn()
    .mockImplementationOnce(() => final.promise)
    .mockImplementationOnce(() => revoked.promise);
  const transport = service.fetch;
  let position = 0;
  let readHead = 0;
  const undoRequest = vi.fn(() => {
    readHead = 3;
    return json({ actionId: undoId, items: [detail(false)] });
  });
  const checkpoint = (head = position) =>
    marker.parse(btoa(JSON.stringify([1, 'fixture', head])).replace(/=+$/, ''));
  const ack = (next: number) => {
    position = next;
    return { ...caught(next), marker: checkpoint() };
  };
  service.fetch = async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname === `/v1/views/${viewId}/snapshot`)
      return json({ viewId, items, marker: checkpoint(), count: 3 });
    if (pathname === `/v1/items/${target}/done`) return doneRequest();
    if (pathname === `/v1/items/${target}/mute`) return muteRequest();
    if (pathname === `/v1/items/${target}/attention`) return json(detail(true));
    if (pathname === `/v1/actions/${actionId}/undo`) return undoRequest();
    if (pathname.endsWith('/preview')) {
      const item = items.find(({ itemRef }) => pathname.includes(itemRef.id))!;
      return json({
        itemRef: item.itemRef,
        marker: checkpoint(Math.max(position, readHead)),
        title: item.fields.title,
        place: null,
        pins: [],
        places: [],
        messages: [],
        asks: null,
        attention: null,
        links: [],
      });
    }
    if (pathname === '/v1/settings') return json({ openDwellThresholdMs: 500 });
    return transport(input, init);
  };
  await mount(service, true, undefined, viewId);
  await send(service, ack(1));
  act(() => list().focus());
  await press('ArrowDown');
  expect(selection()).toBe('First');
  await press('e');
  await press('e');
  expect(doneRequest).toHaveBeenCalledOnce();
  await send(
    service,
    {
      type: 'view-left',
      viewId,
      itemRef: first.itemRef,
      reason: 'ordinary',
      position: 2,
    },
    ack(2),
  );
  expect(selection()).toBe('Second');
  await act(async () =>
    done.resolve(json({ actionId, items: [detail(true)] })),
  );
  expect(selection()).toBe('Second');
  expect(host.textContent).toContain('Done: First');
  await tick(5000);
  expect(host.textContent).not.toContain('Done: First');
  await act(async () =>
    list().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'z',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(undoRequest).toHaveBeenCalledOnce();
  expect(selection()).toBe('Second');
  await send(
    service,
    {
      type: 'view-entered',
      viewId,
      itemRef: first.itemRef,
      row: first,
      after: null,
      position: 3,
    },
    ack(3),
  );
  expect(selection()).toBe('First');
  expect(preview()?.textContent).toContain('First');
  await send(
    service,
    ...items.slice(1).map(({ itemRef }, i) => ({
      type: 'view-left' as const,
      viewId,
      itemRef,
      position: 4 + i,
      reason: 'ordinary' as const,
    })),
    ack(5),
  );
  act(() => list().focus());
  await press('m');
  await act(async () =>
    final.resolve(
      json({ actionId: finalId, items: [detail(true, finalId, 'mute')] }),
    ),
  );
  expect(selection()).toBe('First'); // Receipt first; only the acted-on occurrence is still committed.
  await send(
    service,
    {
      type: 'view-left',
      viewId,
      itemRef: first.itemRef,
      position: 6,
      reason: 'opened',
    },
    ack(6),
  );
  expect(options()).toHaveLength(0);
  expect(preview()?.textContent ?? '').not.toContain('First');

  await send(
    service,
    {
      type: 'view-entered',
      viewId,
      itemRef: first.itemRef,
      row: first,
      after: null,
      position: 7,
    },
    ack(7),
  );
  act(() => list().focus());
  await press('ArrowDown');
  await press('m');
  expect(muteRequest).toHaveBeenCalledTimes(2);
  await send(
    service,
    {
      type: 'withdrawn',
      early: true,
      position: 8,
      itemRefs: [first.itemRef],
    },
    ack(8),
  );
  await send(
    service,
    {
      type: 'view-entered',
      viewId,
      itemRef: first.itemRef,
      row: first,
      after: null,
      position: 9,
    },
    ack(9),
  );
  await act(async () =>
    revoked.resolve(
      json({ actionId: revokedId, items: [detail(true, revokedId, 'mute')] }),
    ),
  );
  expect(host.textContent).not.toContain('Muted: First');
  await commandZ();
  expect(
    service.calls.some(({ url }) =>
      url.pathname.endsWith(`/${revokedId}/undo`),
    ),
  ).toBe(false);
});

test('the built-in preview saves one keyboard gesture by view, then follows committed width', async () => {
  const service = new Fixture();
  const viewId = 'local-catch-up';
  const definition = (previewWidth: number) => ({
    id: viewId,
    ownerId: 'local',
    itemKind: 'conversation',
    name: 'Catch up',
    sort: [],
    rowProperties: ['title'],
    pinnedPreviewProperties: [],
    shipped: true,
    pinned: false,
    previewWidth,
  });
  const directory = (width: number) => ({
    views: [
      {
        key: 'catch-up' as const,
        definition: definition(width),
        catalog: [],
        counts: { total: 1, unread: 0 },
      },
    ],
  });
  const item = {
    occurrenceId: 'first',
    itemRef: { kind: 'conversation', id: 'first' },
    fields: { title: 'First' },
  };
  const widths: number[] = [];
  const transport = service.fetch;
  const path = '/v1/views/' + viewId;
  service.fetch = async (input, init) => {
    const { pathname } = new URL(String(input));
    if (pathname === path + '/snapshot')
      return json({
        viewId,
        marker: 'initial',
        count: 1,
        items: [item],
        directory: directory(0.44),
      });
    if (pathname === path && init?.method === 'PATCH') {
      const { previewWidth } = JSON.parse(String(init.body)) as {
        previewWidth: number;
      };
      widths.push(previewWidth);
      return json(definition(previewWidth));
    }
    if (pathname === '/v1/settings') return json({ openDwellThresholdMs: 500 });
    return transport(input, init);
  };
  await mount(service, true, undefined, viewId);
  await send(service, caught(1));
  const handle = splitter('preview');
  const pixels = () => Number(handle.getAttribute('aria-valuenow'));
  const initial = pixels();
  act(() => handle.focus());
  await press('ArrowLeft', handle);
  await press('ArrowLeft', handle);
  const draft = pixels();
  expect(draft).toBeGreaterThan(initial);
  expect(widths).toEqual([]);
  await send(
    service,
    { type: 'view-directory', directory: directory(0.55), position: 2 },
    caught(2),
  );
  expect(pixels()).toBe(draft);
  await act(async () =>
    handle.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }),
    ),
  );
  expect(widths).toHaveLength(1);
  expect(widths[0]).toBeGreaterThan(0.44);
  expect(pixels()).toBeGreaterThan(draft);
  await send(
    service,
    { type: 'view-directory', directory: directory(widths[0]!), position: 3 },
    caught(3),
  );
  expect(pixels()).toBe(draft);
  const remembered = pixels();
  const pane = preview();
  const listbox = list();
  const active = listbox.getAttribute('aria-activedescendant');
  for (const width of [960, 900, 680, 1280]) await resize(width);
  expect(preview()).toBe(pane);
  expect(list()).toBe(listbox);
  expect(listbox.getAttribute('aria-activedescendant')).toBe(active);
  expect(Number(splitter('preview').getAttribute('aria-valuenow'))).toBe(
    remembered,
  );
  expect(widths).toHaveLength(1);
});

test('list preview More shares command applicability, checked state, and confirmed hints with inline controls', async () => {
  const { native, fetch } = createSettingsFixture();
  await fetch(origin + '/v1/config/ui/shortcuts', {
    method: 'PUT',
    body: JSON.stringify({
      value: { done: [[{ key: 'g', modifiers: [] }]], mute: [] },
    }),
  });
  const actions = vi.fn();
  const traced: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const response = await fetch(input, init);
    if (/\/(done|mute|undo)$/.test(path)) actions();
    if (path.endsWith('/preview') && response.ok) {
      const item = (await response.json()) as object;
      return json({ ...item, links: [] });
    }
    return response;
  };
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={traced} />));
  await tick();
  const inline = (label: string) =>
    preview()!.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  expect(inline('Done').getAttribute('aria-keyshortcuts')).toBe('G');
  expect(inline('Mute').hasAttribute('aria-keyshortcuts')).toBe(false);
  expect(inline('Open in source').getAttribute('aria-disabled')).toBe('true');
  for (const label of ['Done', 'Mute', 'Open in source'])
    expect(inline(label).hasAttribute('kind')).toBe(false);
  await press('Enter', inline('More actions'));
  await tick(1);
  const items = [
    ...host.querySelectorAll<HTMLElement>(
      '[role="menu"][aria-label="More actions"] [role^="menuitem"]',
    ),
  ];
  expect(
    items.map(
      (item) =>
        item.querySelector(':scope > span:not(.ac-ui-option-mark)')
          ?.textContent,
    ),
  ).toEqual(['Done', 'Mute', 'Open in source', 'Undo']);
  expect(items[0]?.querySelector('kbd')?.dataset.glyph).toBe('G');
  expect(items[1]?.querySelector('kbd')).toBeNull();
  for (const [index, label] of ['Done', 'Mute'].entries())
    expect(items[index]?.getAttribute('aria-checked')).toBe(
      inline(label).getAttribute('aria-pressed'),
    );
  expect(items[2]?.getAttribute('aria-disabled')).toBe('true');
  expect(items[3]?.getAttribute('aria-disabled')).toBe('true');
  await press('g', items[0]!);
  expect(actions).not.toHaveBeenCalled();
});

test('renders the committed TanStack Query entry while sharing that client with Appearance', async () => {
  const service = new Fixture();
  const cache = createClientCache();
  const viewKey = ['view', 1, 'scratch'];
  const motionKey = ['motion', 1];
  await mount(service, true, cache);
  expect(cache.getQueryData<ViewState>(viewKey)).toMatchObject({
    marker: 'initial',
    committed: { count: 3 },
  });
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  expect(cache.getQueryData(motionKey)).toEqual({
    value: motionValue('slide'),
    format: 'absent',
    revision: 0,
  });

  await send(service, caught(1));
  await send(service, {
    type: 'property',
    itemRef: ref('a'),
    fields: { title: 'Staged edit' },
    position: 2,
  });
  expect(
    cache.getQueryData<ViewState>(viewKey)?.working.items[0]?.fields.title,
  ).toBe('Staged edit');
  expect(options()[0]?.textContent).toBe('First');
  await send(service, caught(2));
  expect(options()[0]?.textContent).toBe('Staged edit');
  expect(cache.getQueryData<ViewState>(viewKey)?.marker).toBe('marker-2');

  // A write to the committed query updates the DOM without a second SDK event.
  await act(async () => {
    cache.setQueryData<ViewState>(
      viewKey,
      (state) =>
        state && {
          ...state,
          committed: {
            items: [row('cached', 1, 'From QueryClient')],
            count: 1,
          },
        },
    );
  });
  expect(options().map((node) => node.textContent)).toEqual([
    'From QueryClient',
  ]);
  expect(count()?.textContent).toBe('1 total');

  await act(async () => {
    service.menu?.();
  });
  await act(async () => {
    button('Appearance').click();
  });
  service.saveMotion = () => json(motionRecord(motionValue('lift')));
  await act(async () => {
    radio('lift').click();
  });
  expect(cache.getQueryData(motionKey)).toEqual({
    value: motionValue('lift'),
    format: 'object',
    revision: 1,
  });
  expect(checked('lift')).toBe(true);
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  expect(cache.getQueryData(viewKey)).toBeUndefined();
  expect(cache.getQueryData(motionKey)).toBeUndefined();
});

test('deliberately unconfigured composition without transport fails closed but still receives the native Settings event', async () => {
  const service = new Fixture();
  const browserFetch = vi.fn();
  vi.stubGlobal('fetch', browserFetch);
  await mount(service, false);
  expect(host.textContent).toContain('no native service transport');
  await act(async () => {
    service.menu?.();
  });
  await act(async () => {
    button('Appearance').click();
  });
  expect(settingsPage()?.textContent).toContain('Appearance');
  expect(radio('slide').matches(':disabled')).toBe(true);
  expect(service.info).not.toHaveBeenCalled();
  expect(service.start).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
  expect(browserFetch).not.toHaveBeenCalled();
  const statuses = [...settingsPage().querySelectorAll('[role="status"]')]
    .map((note) => note.textContent?.trim())
    .filter(Boolean);
  expect(statuses).toEqual([
    'Connect to Accomplice to change appearance settings.',
  ]);
});

test.each(['invalid-port', 'conflicting-port'])(
  'typed settings failure %s shows Retry without touching HTTP or the supervisor',
  async (reason) => {
    const service = new Fixture();
    service.info.mockRejectedValue(reason);
    await mount(service);
    expect(host.textContent).toContain('Accomplice service is unavailable.');
    expect(host.textContent).not.toContain('no native service transport');
    await act(async () => button('Retry').click());
    await tick();
    expect(service.info).toHaveBeenCalledTimes(2);
    expect(service.start).not.toHaveBeenCalled();
    expect(service.calls).toHaveLength(0);
  },
);

test('announces Keychain waiting without Retry and offers a fresh attempt after denial', async () => {
  const service = new Fixture();
  const access = deferred<ConnectionInfo>();
  service.info.mockReturnValueOnce(access.promise);
  await mount(service);
  await tick(attemptMs + 1);
  const status = host.querySelector('[role="status"]');
  expect(status?.textContent).toBe('Waiting for Keychain access…');
  expect(status?.getAttribute('aria-live')).toBe('polite');
  expect(status?.classList.contains('sr-only')).toBe(false);
  expect(button('Retry')).toBeUndefined();

  await act(async () => access.reject('keychain-unavailable'));
  expect(host.textContent).toContain(
    'Allow Accomplice to read its local access item in Keychain, then retry.',
  );
  expect(service.start).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
  await act(async () => button('Retry').click());
  await send(service, caught(1));
  expect(service.info).toHaveBeenCalledTimes(2);
  expect(status?.textContent).toBe('Accomplice is ready.');
});

const publicationUnavailable = () =>
  json(
    { error: { code: 'storage_unavailable', message: 'Storage unavailable' } },
    503,
  );

test('a refused initial snapshot holds content, retries, and leaves Settings available', async () => {
  const service = new Fixture();
  const onboarding = deferred<Response>();
  const snapshotRead = service.readView;
  let attempts = 0;
  service.readView = () =>
    ++attempts === 1 ? publicationUnavailable() : snapshotRead();
  service.onboarding = () => onboarding.promise;
  await mount(service);
  expect(attempts).toBe(1);
  expect(host.textContent).toContain('Catching up…');
  expect(host.textContent).not.toContain('Accomplice service is unavailable.');
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  await chooseMore('App settings');
  await act(async () => button('AI').click());
  expect(settingsPage().textContent).toContain('Settings › AI');
  await act(async () => button('Back to app').click());
  await tick(100);
  expect(attempts).toBe(2);
  expect(options()).toHaveLength(0);
  await send(service, caught(1));
  expect(count()?.textContent).toBe('3 total');
});

test.each([true, false])(
  'a refused held directory withholds presets and uses just two retries (recovers = %s)',
  async (recovers) => {
    const service = new Fixture();
    const viewId = 'local-catch-up';
    const label = 'Synthetic directory preset';
    const backup = service.fetch;
    const directory = vi.fn(() => {
      if (recovers && directory.mock.calls.length === 3) {
        return json({
          views: [
            {
              key: 'catch-up',
              definition: {
                id: viewId,
                ownerId: 'local',
                itemKind: 'conversation',
                name: label,
                sort: [],
                rowProperties: ['title'],
                pinnedPreviewProperties: [],
                shipped: true,
                pinned: true,
              },
              catalog: [],
              counts: { total: 1, unread: 0 },
            },
          ],
        });
      }
      return publicationUnavailable();
    });
    service.fetch = async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/views') return directory();
      if (path === '/v1/views/' + viewId + '/snapshot')
        return json({ ...snapshot([]), viewId });
      return backup(input, init);
    };
    await mount(service, true, undefined, viewId);
    expect(directory).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Catching up…');
    expect(host.textContent).not.toContain(label);
    await tick(100);
    expect(directory).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain(label);
    await tick(500);
    expect(directory).toHaveBeenCalledTimes(3);
    if (recovers) expect(host.textContent).toContain(label);
    else expect(host.textContent).not.toContain(label);
    expect(count()).toBeNull();
    expect(options()).toHaveLength(0);
    await chooseMore('App settings');
    await act(async () => button('AI').click());
    expect(settingsPage().textContent).toContain('Settings › AI');
  },
);

test('holds back markup and effects on initial load, sleep and resume, using the acknowledged marker', async () => {
  const service = new Fixture();
  await mount(service);
  expect(host.textContent).toContain('Catching up');
  expect(host.textContent).not.toContain('First');
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  await send(service, caught(1));
  expect(count()?.textContent).toBe('3 total');
  expect(animate).not.toHaveBeenCalled();
  act(() => list().focus());
  await press('ArrowDown');
  expect(selection()).toBe('First');

  await act(async () => {
    service.power?.('will-sleep');
  });
  expect(service.streams[0]?.signal.aborted).toBe(true);
  expect(host.textContent).not.toContain('First');
  expect(count()).toBeNull();
  expect(document.querySelector('.ac-ui-row-effects')).toBeNull();
  await act(async () => {
    service.power?.('did-wake');
  });
  expect(
    service.calls
      .filter(({ url }) => url.pathname === '/v1/stream')
      .at(-1)
      ?.url.searchParams.get('after'),
  ).toBe('marker-1');
  await send(service, {
    type: 'withdrawn',
    itemRefs: [ref('a')],
    position: 3,
    early: true,
  });
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  await send(
    service,
    { type: 'count', count: 2, viewId: 'scratch', position: 4 },
    caught(4),
  );
  expect(options().map((node) => node.textContent)).toEqual([
    'Second',
    'Third',
  ]);
  expect(selection()).toBe('Second');
  expect(document.activeElement).toBe(list());
  expect(count()?.textContent).toBe('2 total');
  expect(host.textContent).not.toContain('First');
  expect(animate).not.toHaveBeenCalled();
});

test('uses only the SDK replacement snapshot after replay rejection and never animates recovery', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  let attempts = 0;
  service.readView = () =>
    ++attempts === 1
      ? publicationUnavailable()
      : json(snapshot([row('d', 1, 'Replacement')], 'replacement'));
  await send(service, {
    type: 'snapshot-required',
    position: 5,
    reason: 'too-old',
  });
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  expect(host.textContent).not.toContain('First');
  await tick(100);
  expect(attempts).toBe(1);
  expect(host.textContent).toContain('Catching up…');
  expect(options()).toHaveLength(0);
  expect(count()).toBeNull();
  await chooseMore('App settings');
  expect(settingsPage()).not.toBeNull();
  await act(async () => button('Back to app').click());
  await tick(200);
  expect(
    service.calls.filter(
      ({ url }) => url.pathname === '/v1/views/scratch/snapshot',
    ),
  ).toHaveLength(3);
  expect(
    service.calls
      .filter(({ url }) => url.pathname === '/v1/stream')
      .at(-1)
      ?.url.searchParams.get('after'),
  ).toBe('replacement');
  expect(options()).toHaveLength(0);
  await send(service, caught(6));
  expect(options()[0]?.textContent).toBe('Replacement');
  expect(animate).not.toHaveBeenCalled();
});

test('oversize recovery restores fresh wording, selection and both scroll anchors', async () => {
  const service = new Fixture();
  const viewId = 'local-all';
  const target = { kind: 'conversation', id: 'r-' + 'b'.repeat(43) };
  const neighbor = { kind: 'conversation', id: 'r-' + 'a'.repeat(43) };
  const checkpoint = (position: number) =>
    marker.parse(
      btoa(JSON.stringify([1, 'test-database', position])).replace(/=+$/, ''),
    );
  const rowAt = (fresh: boolean): ViewRow => ({
    itemRef: target,
    fields: {
      title: 'Review the draft',
      placeLabel: fresh ? 'Current peer' : 'Former peer',
    },
    properties: [
      {
        property: 'participants',
        state: 'set',
        stale: false,
        value: [{ itemKind: 'participant', itemId: 'opaque-person' }],
        displayLabels: {
          names: [fresh ? 'Robin' : 'Former name', 'Juno'],
          more: 2,
        },
      },
      {
        property: 'summary',
        state: 'pending',
        fallbackText: fresh ? 'Current excerpt' : 'Former excerpt',
      },
    ],
  });
  const itemsAt = (fresh: boolean): ViewRow[] => [
    { itemRef: neighbor, fields: { title: 'Neighbor' } },
    rowAt(fresh),
  ];
  const replacement = deferred<Response>();
  const fetch = service.fetch;
  let snapshots = 0;
  let previews = 0;
  let fresh = false;
  const snapshotAt = (position: number, fresh: boolean) =>
    json({
      viewId,
      marker: checkpoint(position),
      count: 2,
      items: itemsAt(fresh),
      directory: {
        views: [
          {
            key: 'all',
            definition: {
              id: viewId,
              ownerId: 'local',
              itemKind: 'conversation',
              name: 'All',
              sort: [],
              rowProperties: ['participants', 'summary'],
              pinnedPreviewProperties: ['participants', 'summary'],
              shipped: true,
              pinned: true,
            },
            catalog: [
              {
                property: 'participants',
                label: 'Participants',
                kind: 'reference',
                sortable: false,
                groupable: true,
              },
            ],
            counts: { total: 2, unread: 0 },
          },
        ],
      },
    });
  service.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/views/' + viewId + '/snapshot')
      return ++snapshots === 1 ? snapshotAt(1, false) : replacement.promise;
    if (path === '/v1/items/' + target.id + '/preview') {
      previews++;
      const { fields, properties } = rowAt(fresh);
      return json({
        marker: checkpoint(fresh ? 6 : 1),
        itemRef: target,
        title: fields.title,
        place: fields.placeLabel,
        pins: properties,
        places: [],
        messages: ['one', 'two'].map((id, i) => ({
          id,
          at: i + 1,
          text: fresh ? 'Current message' : 'Former message',
          author: null,
          authorKey: null,
          placeKey: null,
          originalUrl: null,
        })),
        asks: null,
        attention: null,
        links: [],
      });
    }
    return fetch(input, init);
  };
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  geometry.mockImplementation(function (this: HTMLElement) {
    for (const [selector, port] of [
      ['[data-row-key][data-item-key]', list()],
      ['[id^="message-"]', preview()],
    ] as const) {
      if (port?.contains(this) && this.matches(selector)) {
        const index = [...port.querySelectorAll(selector)].indexOf(this);
        return new DOMRect(0, 20 * index - port.scrollTop, 100, 20);
      }
    }
    return new DOMRect(0, 0, 100, 20);
  });
  try {
    await mount(service, true, undefined, viewId);
    await send(service, caught(1, checkpoint(1)));
    expect(options()[1]?.textContent).toContain('Former peer');
    expect(options()[1]?.textContent).toContain(
      'Participants: Former name, Juno +2',
    );
    expect(options()[1]?.textContent).toContain('Former excerpt');
    await act(async () => (options()[1] as HTMLElement).click());
    const pane = preview()!;
    expect(pane.textContent).toContain('Participants');
    expect(pane.textContent).toContain('Former name, Juno +2');
    expect(pane.textContent).toContain(
      "Accomplice hasn't finished reading this.",
    );
    list().scrollTop = 23;
    pane.scrollTop = 27;
    await send(service, {
      type: 'snapshot-required',
      position: 5,
      reason: 'not-replayable',
    });
    expect(options()).toHaveLength(0);
    expect(host.textContent).not.toMatch(/Former (peer|name|excerpt|message)/);
    await tick(200);
    expect(
      host.querySelector('.ac-ui-preview-pane[aria-hidden="true"]'),
    ).not.toBeNull();
    fresh = true;
    await act(async () => replacement.resolve(snapshotAt(6, true)));
    await tick();
    await send(service, caught(6, checkpoint(6)));
    await tick();
    expect(snapshots).toBe(2);
    expect(previews).toBe(2);
    expect(options()[1]?.getAttribute('aria-selected')).toBe('true');
    expect(options()[1]?.textContent).toContain('Current peer');
    expect(options()[1]?.textContent).toContain('Participants: Robin, Juno +2');
    expect(preview()?.textContent).toContain('Current message');
    expect(preview()?.textContent).toContain(
      "Accomplice hasn't finished reading this.",
    );
    expect(list().scrollTop).toBe(23);
    expect(preview()?.scrollTop).toBe(27);
    expect(animate).not.toHaveBeenCalled();
  } finally {
    geometry.mockRestore();
  }
});

test('arrows retain item identity on move, stop at list bounds, then choose next or previous survivor', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  act(() => list().focus());
  await press('ArrowUp');
  expect(selection()).toBe('Third');
  await press('ArrowDown');
  expect(selection()).toBe('Third');
  await press('ArrowUp');
  expect(selection()).toBe('Second');
  await send(
    service,
    {
      type: 'moved',
      viewId: 'scratch',
      itemRef: ref('b'),
      fields: { rank: 0 },
      index: 0,
      position: 2,
    },
    caught(2),
  );
  expect(options().map((node) => node.textContent)).toEqual([
    'Second',
    'First',
    'Third',
  ]);
  expect(selection()).toBe('Second');
  await press('ArrowUp');
  expect(selection()).toBe('Second');
  await send(
    service,
    { type: 'left', viewId: 'scratch', itemRef: ref('b'), position: 3 },
    caught(3),
  );
  expect(selection()).toBe('First');
  const outline = document.querySelector('.ac-ui-row-silhouette');
  animate.mockClear();
  expect(outline?.textContent).toBe('');
  expect(outline?.closest('[aria-hidden="true"]')).not.toBeNull();
  await send(service, {
    type: 'withdrawn',
    position: 4,
    itemRefs: [ref('b')],
    early: false,
  });
  expect(outline?.isConnected).toBe(false);
  expect(animate).not.toHaveBeenCalled();
  await press('ArrowDown');
  expect(selection()).toBe('Third');
  await send(service, {
    type: 'withdrawn',
    position: 5,
    itemRefs: [ref('c')],
    early: false,
  });
  expect(selection()).toBe('First');
  expect(count()).toBeNull();
  expect(document.activeElement).toBe(list());
  expect(host.textContent).not.toContain('Third');
  await send(
    service,
    { type: 'withdrawn', position: 6, itemRefs: [ref('a')], early: false },
    { type: 'count', viewId: 'scratch', count: 0, position: 7 },
    caught(7),
  );
  expect(selection()).toBeUndefined();
  expect(host.textContent).toContain('No items yet');
  expect(count()?.textContent).toBe('0 total');
  expect(list()).toBeNull();
  expect(preview()).toBeNull();
  expect(document.activeElement).toBe(heading());
});

test('fixture-off has neither item count nor a scratch heading and no stream', async () => {
  const service = new Fixture();
  service.readView = () => failure(404, 'not_found');
  await mount(service);
  expect(host.textContent).toContain('No views available');
  expect(host.textContent).not.toContain('Scratch view');
  expect(count()).toBeNull();
  expect(service.streams).toHaveLength(0);
});

test('native Appearance event supports optimistic save, rollback, Retry identity, and focus restoration', async () => {
  const service = new Fixture();
  let finish: (value: Response) => void = () => {};
  service.saveMotion = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    )
    .mockImplementation(() => json(motionRecord(motionValue('lift'))));
  await mount(service);
  await send(service, caught(1));
  act(() => list().focus());
  await act(async () => {
    service.menu?.();
  });
  await act(async () => {
    button('Appearance').click();
  });
  expect(checked('slide')).toBe(true);
  await press('ArrowDown', radio('slide'));
  expect(selection()).toBeUndefined();
  await act(async () => {
    radio('lift').click();
  });
  expect(checked('lift')).toBe(true);
  expect(radio('lift').matches(':disabled')).toBe(true);
  expect(document.body.textContent).toContain('Saving motion setting');
  await act(async () => {
    finish(failure(400, 'invalid_config'));
  });
  expect(checked('slide')).toBe(true);
  expect(document.body.textContent).toContain('Could not save');
  await act(async () => {
    button('Retry save').click();
  });
  const writes = service.calls.filter(({ url }) =>
    url.pathname.endsWith('/ui/motion'),
  );
  expect(writes).toHaveLength(2);
  expect(new Headers(writes[0]?.init.headers).get('idempotency-key')).toBe(
    new Headers(writes[1]?.init.headers).get('idempotency-key'),
  );
  expect(checked('lift')).toBe(true);
  await act(async () => {
    button('Back to app').click();
  });
  await tick(1);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(list());
});

test.each(['close and reopen', 'reselect the saved choice'])(
  'a definite failure can be abandoned: %s',
  async (action) => {
    const service = new Fixture();
    service.saveMotion = () => failure(400, 'invalid_config');
    await mount(service);
    await send(service, caught(1));
    await act(async () => {
      service.menu?.();
    });
    await act(async () => {
      button('Appearance').click();
    });
    await act(async () => {
      radio('lift').click();
    });
    expect(checked('slide')).toBe(true);
    expect(document.body.textContent).toContain('Could not save');
    expect(button('Retry save')).toBeDefined();

    if (action === 'close and reopen') {
      await act(async () => {
        button('Back to app').click();
      });
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      await act(async () => {
        service.menu?.();
      });
      await act(async () => {
        button('Appearance').click();
      });
    } else {
      await act(async () => {
        radio('slide').click();
      });
    }
    expect(checked('slide')).toBe(true);
    expect(document.body.textContent).not.toContain('Could not save');
    expect(button('Retry save')).toBeUndefined();
    expect(
      service.calls.filter(({ init }) => init.method === 'PUT'),
    ).toHaveLength(1);
  },
);

test('Reduce Motion cancels active translation and does not overwrite a service-backed choice', async () => {
  const service = new Fixture();
  service.readMotion = () =>
    json({
      namespace: 'ui',
      records: [motionRecord(motionValue('lift', { lift: 'brisk' }))],
    });
  await mount(service);
  await send(service, caught(1));
  await send(
    service,
    {
      type: 'moved',
      viewId: 'scratch',
      itemRef: ref('b'),
      index: 0,
      fields: { rank: 0 },
      position: 2,
    },
    caught(2),
  );
  expect(animate).toHaveBeenCalledTimes(2);
  const lifted = animate.mock.calls.filter(([frames]) =>
    (frames as Keyframe[]).some(({ boxShadow }) => boxShadow),
  );
  expect(lifted).toHaveLength(1);
  expect(lifted[0]?.[1]).toMatchObject({ duration: 750 });
  const animation = animate.mock.results[0]!.value as { cancel: () => void };
  await act(async () => {
    media.matches = true;
    media.dispatchEvent(new Event('change'));
  });
  expect(animation.cancel).toHaveBeenCalled();
  animate.mockClear();
  await send(
    service,
    {
      type: 'moved',
      viewId: 'scratch',
      itemRef: ref('c'),
      index: 0,
      fields: { rank: -1 },
      position: 3,
    },
    caught(3),
  );
  expect(animate).toHaveBeenCalledTimes(1);
  expect(animate.mock.calls[0]?.[1]).toMatchObject({ duration: 1800 });
  expect(
    animate.mock.calls
      .flatMap(([frames]) => frames as Keyframe[])
      .every((frame) => frame.transform === undefined),
  ).toBe(true);
  await act(async () => {
    service.menu?.();
  });
  await act(async () => {
    button('Appearance').click();
  });
  expect(settingsPage()?.textContent).toContain('Accomplice uses Calm');
  expect(checked('lift')).toBe(true);
  expect(
    document.querySelector('[role="combobox"][aria-label="Speed"]')
      ?.textContent,
  ).toContain('Brisk');
  animate.mockClear();
  await act(async () => {
    media.matches = false;
    media.dispatchEvent(new Event('change'));
  });
  expect(document.querySelector('.ac-ui-row-tint')).toBeNull();
  expect(animate).not.toHaveBeenCalled();
  await send(
    service,
    {
      type: 'moved',
      viewId: 'scratch',
      itemRef: ref('a'),
      index: 0,
      fields: { rank: -2 },
      position: 4,
    },
    caught(4),
  );
  expect(animate).not.toHaveBeenCalled();
  await click('Back to app');
  expect(animate).not.toHaveBeenCalled();
  await send(
    service,
    {
      type: 'moved',
      viewId: 'scratch',
      itemRef: ref('c'),
      index: 0,
      fields: { rank: -3 },
      position: 5,
    },
    caught(5),
  );
  expect(animate.mock.calls[0]?.[1]).toMatchObject({ duration: 750 });
  expect(
    service.calls.filter(({ init }) => init.method === 'PUT'),
  ).toHaveLength(0);
});

test('explicitly reselecting legacy Slide saves the object; Calm hides Speed', async () => {
  const service = new Fixture();
  let record = motionRecord('spring');
  service.readMotion = () => json({ namespace: 'ui', records: [record] });
  service.saveMotion = ({ body }) => {
    record = motionRecord(
      (JSON.parse(String(body)) as { value: unknown }).value,
    );
    return json(record);
  };
  const writes = () =>
    service.calls.filter(({ init }) => init.method === 'PUT');
  await mount(service);
  await act(async () => service.menu?.());
  await act(async () => button('Appearance').click());
  expect(checked('slide')).toBe(true);
  const speed = () =>
    document.querySelector('[role="combobox"][aria-label="Speed"]');
  expect(speed()?.textContent).toContain('Normal');
  expect(writes()).toHaveLength(0);
  await act(async () => radio('slide').click());
  expect(record.value).toEqual(motionValue('slide'));
  expect(writes()).toHaveLength(1);
  await act(async () => radio('slide').click());
  expect(writes()).toHaveLength(1);
  await act(async () => radio('calm').click());
  expect(checked('calm')).toBe(true);
  expect(speed()).toBeNull();
  expect(record.value).toEqual(motionValue('calm'));
});

test('Appearance saves a Speed picked by keyboard', async () => {
  const service = new Fixture();
  const value = motionValue('slide', { slide: 'brisk' });
  service.saveMotion = () => json(motionRecord(value));
  await mount(service);
  await act(async () => service.menu?.());
  await act(async () => button('Appearance').click());

  // JSDOM does not implement scrolling; Radix scrolls the focused option into view.
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: vi.fn(),
  });
  try {
    const speed = document.querySelector<HTMLElement>(
      '[role="combobox"][aria-label="Speed"]',
    )!;
    act(() => speed.focus());
    await press('Enter', speed);
    await tick(16);
    const focused = () => document.activeElement as HTMLElement;
    expect(focused().textContent).toBe('Normal');
    await press('ArrowDown', focused());
    await tick(1);
    expect(focused().textContent).toBe('Brisk');
    await press('Enter', focused());
    await tick();
    const write = service.calls.find(({ init }) => init.method === 'PUT');
    expect(JSON.parse(String(write?.init.body))).toEqual({ value });
    expect(speed.textContent).toBe('Brisk');
  } finally {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
});

test.each([
  ['slide', 280],
  ['lift', 1000],
  ['crossfade', 360],
  ['calm', 1800],
] as const)(
  '%s renders first arrival and last ordinary exit without waiting on motion',
  async (style, duration) => {
    const service = new Fixture();
    service.readView = () => json(snapshot([]));
    service.readMotion = () =>
      json({ namespace: 'ui', records: [motionRecord(motionValue(style))] });
    await mount(service);
    await send(service, caught(1));
    expect(animate).not.toHaveBeenCalled();
    expect(list()).toBeNull();
    expect(host.textContent).toContain('No items yet');
    await send(
      service,
      {
        type: 'entered',
        viewId: 'scratch',
        itemRef: ref('new'),
        index: 0,
        row: row('new', 10, 'Invented arrival'),
        position: 2,
      },
      { type: 'count', viewId: 'scratch', count: 1, position: 2 },
      caught(2),
    );
    expect(animate).toHaveBeenCalledTimes(1);
    expect(animate.mock.calls[0]?.[1]).toMatchObject({ duration });
    expect(options()[0]?.textContent).toBe('Invented arrival');
    expect(count()?.textContent).toBe('1 total');
    const arrival = animate.mock.results[0]?.value as { cancel: () => void };
    animate.mockClear();
    act(() => list().focus());
    await send(
      service,
      {
        type: 'left',
        viewId: 'scratch',
        itemRef: ref('new'),
        position: 3,
      },
      { type: 'count', viewId: 'scratch', count: 0, position: 3 },
      caught(3),
    );
    expect(arrival.cancel).toHaveBeenCalledOnce();
    expect(list()).toBeNull();
    expect(preview()).toBeNull();
    expect(document.activeElement).toBe(heading());
    expect(host.textContent).toContain('No items yet');
    expect(host.textContent).not.toContain('Invented arrival');
    expect(count()?.textContent).toBe('0 total');
    if (style === 'calm') {
      expect(animate).not.toHaveBeenCalled();
    } else {
      expect(animate).toHaveBeenCalledTimes(1);
      expect(animate.mock.calls[0]?.[1]).toMatchObject({
        duration,
      });
      const silhouette = host.querySelector('.ac-ui-row-silhouette');
      expect(silhouette?.textContent).toBe('');
      expect(silhouette?.getAttribute('aria-hidden')).toBe('true');
    }
  },
);

test('rapid rank moves fence old cleanup; layout and holdback cancel tracks', async () => {
  const finished: ReturnType<typeof deferred<void>>[] = [];
  animate.mockImplementation(() => {
    const completion = deferred<void>();
    finished.push(completion);
    return { cancel: vi.fn(), finished: completion.promise };
  });
  const service = new Fixture();
  service.readMotion = () =>
    json({ namespace: 'ui', records: [motionRecord(motionValue('lift'))] });
  await mount(service);
  await send(service, caught(1));
  act(() => list().focus());
  await press('ArrowUp');
  const move = async (rank: number, position: number) =>
    send(
      service,
      {
        type: 'moved',
        viewId: 'scratch',
        itemRef: ref('c'),
        index: rank === 0 ? 0 : 2,
        fields: { rank },
        position,
      },
      caught(position),
    );
  await move(0, 2);
  expect(options().map((node) => node.textContent)).toEqual([
    'Third',
    'First',
    'Second',
  ]);
  expect(selection()).toBe('Third');
  expect(preview()?.textContent).toBe('Third');
  expect(count()?.textContent).toBe('3 total');
  expect(animate).toHaveBeenCalledTimes(3);
  const third = options()[0] as HTMLElement;
  expect(third.dataset.rowMotion).toBe('foreground');
  const old = finished.slice();
  await move(3, 3);
  expect(animate).toHaveBeenCalledTimes(6);
  await act(async () => {
    for (const completion of old) completion.resolve();
  });
  expect(options()[2]).toBe(third);
  expect(third.dataset.rowMotion).toBe('foreground');
  expect(third.style.zIndex).not.toBe('');

  animate.mockClear();
  act(() => {
    vi.stubGlobal('innerWidth', 650);
    window.dispatchEvent(new Event('resize'));
  });
  expect(third.dataset.rowMotion).toBeUndefined();
  expect(third.style.zIndex).toBe('');
  expect(animate).not.toHaveBeenCalled();

  await move(0, 4);
  expect(third.dataset.rowMotion).toBe('foreground');
  const active = animate.mock.results.map(
    ({ value }) => value as { cancel: () => void },
  );
  await act(async () => service.power?.('will-sleep'));
  expect(list()).toBeNull();
  expect(third.dataset.rowMotion).toBeUndefined();
  expect(active).toHaveLength(3);
  for (const animation of active)
    expect(animation.cancel).toHaveBeenCalledOnce();
});

test('a different view at the same generation resets measurements without replay', async () => {
  const listRef = { current: null as HTMLDivElement | null };
  const render = async (view: ViewPresentation) => {
    await act(async () =>
      root?.render(
        <ScratchList
          view={view}
          list={listRef}
          motion={{ style: 'lift', speed: 'normal' }}
          motionLayout="same layout"
          motionPreferenceKey="same preference"
          onEmptyFocus={() => {}}
          renderPanes={(content) => content}
        />,
      ),
    );
  };
  root = createRoot(host);
  const live = {
    status: 'live',
    generation: 1,
    viewId: 'scratch',
    withdrawnAt: new Map<string, number>(),
    update: true,
    projection: {
      items: [row('a', 1, 'First'), row('b', 2, 'Second')],
      count: 2,
    },
  } as const;
  const moved = {
    ...live,
    projection: {
      items: [row('b', 0, 'Second'), row('a', 1, 'First')],
      count: 2,
    },
  };
  await render(live);
  await render(moved);
  expect(animate).toHaveBeenCalledTimes(2);
  const animations = animate.mock.results.map(
    ({ value }) => value as { cancel: () => void },
  );
  animate.mockClear();
  await render({ ...live, viewId: 'other' });
  expect(animate).not.toHaveBeenCalled();
  for (const animation of animations)
    expect(animation.cancel).toHaveBeenCalledOnce();
  expect(options().map((node) => node.textContent)).toEqual([
    'First',
    'Second',
  ]);
  await render({ ...moved, viewId: 'other' });
  expect(animate).toHaveBeenCalledTimes(2);
});

test('focus moved elsewhere during holdback is not stolen on wake', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  act(() => list().focus());
  await act(async () => {
    service.power?.('will-sleep');
  });
  const outside = document.createElement('button');
  document.body.append(outside);
  try {
    act(() => {
      outside.focus();
    });
    service.readHealth = () => health();
    await act(async () => {
      service.power?.('did-wake');
    });
    await send(service, caught(2));
    expect(document.activeElement).toBe(outside);
  } finally {
    outside.remove();
  }
});

test('AI settings opens on one page, keeps a refused key out of the cache, and separates usage costs', async () => {
  const service = new Fixture();
  const cache = createClientCache();
  const baseFetch = service.fetch;
  const ai = createAiFixture('connected');
  service.fetch = async (input, init = {}) =>
    (await ai.fetch(new URL(String(input)), init)) ?? baseFetch(input, init);
  await mount(service, true, cache);
  await send(service, caught(1));
  await act(() => service.menu!());
  await act(() => button('AI').click());
  await tick(25);
  expect(document.querySelector('[role="tablist"]')).toBeNull();
  expect(
    [...settingsPage()!.querySelectorAll('h2')].map((node) => node.textContent),
  ).toEqual([
    'Model',
    'Daily limit',
    'Providers',
    'Supporting models',
    'Usage',
  ]);
  await press('Enter', toolbarButton('Actions for Anthropic API key'));
  await tick(25);
  const replace = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((node) => node.textContent === 'Replace key…')!;
  await act(async () => replace.click());
  await tick(25);
  const form = document.querySelector<HTMLFormElement>(
    'form[aria-label="Replace key"]',
  )!;
  form.querySelector<HTMLInputElement>('input')!.value = rejectedKey;
  await act(async () => {
    form.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    );
    await vi.advanceTimersByTimeAsync(25);
  });
  expect(form.textContent).toContain("Anthropic didn't accept this key.");
  expect(
    JSON.stringify(
      cache
        .getQueryCache()
        .getAll()
        .map((query) => query.state),
    ).includes('"' + rejectedKey + '"'),
  ).toBe(false);
  await act(() => button('Show usage').click());
  await tick(25);
  const table = document.querySelector('table[aria-label="AI usage"]');
  expect(table?.textContent).toContain('Reported charge');
  expect(table?.textContent).toContain('Unknown cost');
  expect(table?.textContent).toContain('No per-call charge');
  expect(table?.textContent).toContain('Not reported');
  await act(() => button('Appearance').click());
  expect(settingsPage()?.textContent).toContain('Row motion');
});

const slackGuide = {
  manifest: 'display_information:\n  name: Accomplice\n',
  createAppUrl: slackCreateAppUrl,
  scopeExplanations: [
    { scope: 'search:read', description: 'Find older threads.' },
  ],
};
const slackSource = (): Source => ({
  id: 'source-fixture',
  kind: 'slack',
  status: 'connected',
  displayName: 'Acme',
  createdAt: 1,
  workspaceId: 'TACME',
  workspaceName: 'Acme',
  workspaceDomain: 'acme',
  slackUserId: 'UPRIYA',
  slackUserDisplayName: 'Priya',
  appId: 'AACME',
  grantedScopes: ['search:read'],
  lastValidatedAt: 1,
  canReplaceCredentials: false,
  canForgetSetup: false,
  health: {
    live: { status: 'not-started' },
    history: { status: 'not-started' },
    updatedAt: 1,
    accessIssue: null,
    validationNotice: null,
    rateLimitDelay: null,
  },
});
const passwordFields = () => [
  ...document.querySelectorAll<HTMLInputElement>('input[type=password]'),
];
const click = (label: string) =>
  act(async () => {
    button(label).click();
  });
const copyPair = () => {
  const [user, app] = passwordFields();
  user!.value = 'xoxp-invented-ui-user';
  app!.value = 'xapp-invented-ui-app';
};
const firstRunStep = (startsWith: string) =>
  [
    ...document.querySelectorAll<HTMLButtonElement>(
      'nav[aria-label="Get started steps"] button',
    ),
  ].find((node) =>
    node.textContent?.replace(/^[○✓]/, '').startsWith(startsWith),
  )!;
const introHeading = () =>
  document.querySelector('.ac-ui-settings h1')?.textContent;

test('first run inserts Slack only on selection, resumes the saved checklist, and finishes from Topics', async () => {
  const server = new Fixture();
  server.onboarding = fakeFirstRun();
  server.sources = (url) =>
    url.pathname.endsWith('/setup') ? json(slackGuide) : json({ sources: [] });
  await mount(server);
  expect(introHeading()).toBe('Get started › Welcome');
  expect(firstRunStep('Connect Slack')).toBeUndefined();
  expect(firstRunStep('Important channels')).toBeUndefined();
  expect(document.querySelector('[hidden][inert] .ac-ui-shell')).not.toBeNull();
  await click('Get started');
  expect(introHeading()).toBe('Get started › Choose a source');
  await click('Slack');
  expect(button('Slack').getAttribute('aria-checked')).toBe('true');
  await click('Continue');
  await tick(25);
  expect(
    [
      ...document.querySelectorAll(
        'nav[aria-label="Get started steps"] .ac-ui-tag',
      ),
    ].map((element) => element.textContent),
  ).toEqual(['Slack', 'Slack']);
  expect(introHeading()).toBe('Get started › Connect Slack');
  await click('Mark app creation done');
  await click('Mark installation done');
  const last = await server.checklist().json();
  expect(last).toMatchObject({
    currentStep: 'enter-tokens',
    appCreated: true,
    appInstalled: true,
  });
  await act(async () => root?.unmount());
  await mount(server);
  await tick(25);
  expect(introHeading()).toBe('Get started › Connect Slack');
  expect(button('Check and save').closest('[hidden]')).toBeNull();
  expect(
    [
      ...document.querySelectorAll<HTMLInputElement>('input[type="password"]'),
    ].every((field) => !field.value),
  ).toBe(true);

  await act(async () => firstRunStep('Topics you own').click());
  await click('Finish');
  expect(host.textContent).toContain(
    'Still to do: Connect Slack, Important channels, Set up AI, Manager, VIPs.',
  );
  expect(firstRunStep('Done')).toBeUndefined();
  await click('Go to Connect Slack');
  for (const step of [
    'Important channels',
    'Set up AI',
    'Manager',
    'VIPs',
    'Topics you own',
  ]) {
    await click('Skip');
    expect(introHeading()).toBe('Get started › ' + step);
  }
  await click('Finish');
  expect(
    document.querySelector('nav[aria-label="Get started steps"]'),
  ).toBeNull();
  expect(
    server.calls.some(
      ({ url }) => url.pathname === '/v1/views/local-todo/snapshot',
    ),
  ).toBe(true);
}, 15_000);

test('an unfinished launch with no pending steps still offers Finish; revisiting does not make it mandatory', async () => {
  const server = new Fixture();
  const fake = fakeFirstRun(true);
  let finished = false;
  server.onboarding = async (url, init) => {
    if (url.pathname.endsWith('/owned-topics')) finished = true;
    const saved = await fake(url, init).json();
    return json({ ...saved, finishedAt: finished ? 1 : null });
  };
  await mount(server);
  expect(introHeading()).toBe('Get started › Topics you own');
  await click('Finish');
  await act(async () => server.menu?.());
  expect(introHeading()).toBe('Settings › Profile');
  await click('Get started');
  expect(introHeading()).toBe('Get started › Topics you own');
  await press('Escape', document.activeElement as HTMLElement);
  expect(introHeading()).toBe('Get started › Topics you own');
  await click('Back to app');
  expect(settingsPage()).toBeNull();
});

test('first run turns on AI only once the service has, and nothing leaves the step meanwhile', async () => {
  const failed = deferred<boolean>();
  const succeeded = deferred<boolean>();
  const waitForSave = vi
    .fn<(key: string) => Promise<boolean>>()
    .mockReturnValueOnce(failed.promise)
    .mockReturnValueOnce(succeeded.promise);
  const { ai, native, fetch } = createSettingsFixture(
    new URLSearchParams('firstRun=1&ai=off'),
    waitForSave,
  );
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  await act(async () => firstRunStep('Set up AI').click());
  await tick();
  expect(host.textContent).toContain('Nothing is sent until you turn on AI.');
  const held = async () => {
    expect(button('Turn on AI').disabled).toBe(true);
    expect(button('Skip').disabled).toBe(true);
    await act(async () => firstRunStep('Manager').click());
    expect(introHeading()).toBe('Get started › Set up AI');
  };
  await click('Turn on AI');
  await held();
  await act(async () => failed.resolve(false));
  await tick();
  expect(host.textContent).toContain('Settings changed.');
  expect(introHeading()).toBe('Get started › Set up AI');
  expect(ai.configure({}).enabled).toBe(false);

  await click('Turn on AI');
  await held();
  await act(async () => succeeded.resolve(true));
  await tick();
  expect(waitForSave).toHaveBeenCalledTimes(2);
  expect(ai.configure({}).enabled).toBe(true);
  expect(firstRunStep('Set up AI').textContent).toContain('✓');
  expect(introHeading()).not.toBe('Get started › Set up AI');

  await act(async () => firstRunStep('Set up AI').click());
  await tick();
  expect(host.textContent).toContain('AI is on.');
  expect(button('Turn on AI')).toBeUndefined();
  await click('Continue');
  await tick();
  expect(waitForSave).toHaveBeenCalledTimes(2);
  expect(introHeading()).not.toBe('Get started › Set up AI');
});

/** The limit's field, wherever it is shown. */
const limitInput = () =>
  document.getElementById(
    [...document.querySelectorAll('label')].find(
      ({ textContent }) => textContent === 'Checks per day',
    )?.htmlFor ?? '',
  ) as HTMLInputElement | null;

test('first run asks for a limit once a provider is there, and turns on AI with it', async () => {
  const saves: unknown[] = [];
  const { ai, native, fetch } = createSettingsFixture(
    new URLSearchParams('firstRun=1&ai=off'),
  );
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <App
        native={native}
        fetch={(input, init) => {
          if (init?.method === 'PATCH' && String(input).includes('/ai/'))
            saves.push(JSON.parse(String(init.body)));
          return fetch(input, init);
        }}
      />,
    ),
  );
  await tick();
  await act(async () => firstRunStep('Set up AI').click());
  await tick();
  const page = host.textContent;
  expect(page.indexOf('Daily limit')).toBeGreaterThan(
    page.indexOf('Nothing is sent until you turn on AI.'),
  );
  expect(page).toContain('About 170 conversations a day');
  // Nothing is used yet, and nothing starts over.
  expect(page).not.toContain('checks used today');
  expect(page).not.toContain('Resets');

  // Pressing the button leaves the field, so both are saved at once.
  const input = limitInput()!;
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )!.set!.call(input, '200');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.blur();
    button('Turn on AI').click();
  });
  await tick();
  expect(saves).toEqual([
    { dailyCheckLimit: 200, expectedVersion: expect.any(Number) as number },
    { enabled: true, expectedVersion: expect.any(Number) as number },
  ]);
  expect(ai.configure({})).toMatchObject({
    enabled: true,
    dailyCheckLimit: 200,
  });
  expect(introHeading()).not.toBe('Get started › Set up AI');
});

test('first run says why AI stays off when the limit was not saved, and stays there', async () => {
  let failing = true;
  const { ai, native, fetch } = createSettingsFixture(
    new URLSearchParams('firstRun=1&ai=off'),
  );
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <App
        native={native}
        fetch={async (input, init) =>
          failing && String(init?.body).includes('dailyCheckLimit')
            ? json(
                { error: { code: 'internal_error', message: 'Invented' } },
                500,
              )
            : fetch(input, init)
        }
      />,
    ),
  );
  await tick();
  await act(async () => firstRunStep('Set up AI').click());
  await tick();
  const turnOn = async () => {
    const input = limitInput()!;
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(input, '200');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      input.blur();
      button('Turn on AI').click();
    });
    await tick();
  };
  await turnOn();
  expect(host.textContent).toContain(
    "AI wasn't turned on because the daily limit wasn't saved. Try again.",
  );
  expect(introHeading()).toBe('Get started › Set up AI');
  expect(ai.configure({}).enabled).toBe(false);
  failing = false;
  await turnOn();
  expect(ai.configure({})).toMatchObject({
    enabled: true,
    dailyCheckLimit: 200,
  });
  expect(introHeading()).not.toBe('Get started › Set up AI');
});

test('first run without a provider does not ask for a limit', async () => {
  const { native, fetch } = createSettingsFixture(
    new URLSearchParams('firstRun=1&ai=empty'),
  );
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  await act(async () => firstRunStep('Set up AI').click());
  await tick();
  expect(limitInput()).toBeNull();
});

test('the toolbar lists the daily limit after every stop, with no banner of its own', async () => {
  const { ai, native, fetch } = createSettingsFixture(
    new URLSearchParams('ai=daily-limit'),
  );
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick(100);
  const pause =
    "AI reached today's limit. It continues tomorrow at 12:00\u00a0AM.";
  const banners = () => host.querySelectorAll('.ac-ui-banner').length;
  const lines = () =>
    [...button('Open AI settings').parentElement!.querySelectorAll('p')].map(
      ({ textContent }) => textContent,
    );
  expect(banners()).toBe(0);
  await act(async () => toolbarButton('Problems').click());
  expect(lines()).toEqual([pause]);

  for (const { label } of ai.connections) ai.stop(label, 'not-responding');
  await tick(30_000);
  await tick(100);
  expect(lines()).toHaveLength(5);
  expect(lines().slice(-2)).toEqual(['+1 more', pause]);
  expect(banners()).toBe(0);

  for (const { label } of ai.connections) ai.stop(label, null);
  ai.configure({ enabled: false });
  await tick(30_000);
  await tick(100);
  expect(toolbarButton('Problems')).toBeNull();
  ai.configure({ enabled: true });
  await tick(30_000);
  await tick(100);
  await act(async () => toolbarButton('Problems').click());
  await click('Open AI settings');
  await tick(1);
  expect(document.activeElement!.textContent).toBe('Settings › AI');

  // A higher limit makes room, and the toolbar knows without another read.
  ai.configure({ dailyCheckLimit: 2000 });
  await tick(5000);
  await tick(100);
  await click('Back to app');
  await tick(1);
  expect(toolbarButton('Problems')).toBeNull();
});

test('skipping AI ends a sign-in under way and keeps what was connected', async () => {
  const { ai, native, fetch } = createSettingsFixture(
    new URLSearchParams('firstRun=1&ai=waiting'),
  );
  ai.configure({ enabled: false });
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  await act(async () => firstRunStep('Set up AI').click());
  await tick();
  expect(ai.connections).toHaveLength(2);
  await click('Skip');
  await tick();
  expect(introHeading()).not.toBe('Get started › Set up AI');
  expect(ai.connections.map(({ state }) => state)).toEqual(['active']);
  expect(ai.configure({})).toMatchObject({ enabled: false });
  expect(ai.configure({}).mainProfileId).not.toBeNull();
});

async function showSources(service: Fixture) {
  await act(async () => {
    service.menu?.();
  });
  expect(document.activeElement?.textContent).toBe('Settings › Profile');
  await click('Sources');
  expect(document.activeElement?.textContent).toBe('Settings › Sources');
}

test('a Scratch catch-up does not cancel an in-flight Sources action or leave it pending', async () => {
  const service = new Fixture();
  const submitted = deferred<Response>();
  const source = slackSource();
  let connected = false;
  service.sources = (url) => {
    if (url.pathname.endsWith('/setup')) return json(slackGuide);
    if (url.pathname.endsWith('/tokens')) return submitted.promise;
    return json({ sources: connected ? [source] : [] });
  };

  await mount(service);
  expect(list()).toBeNull();
  await showSources(service);
  await click('Slack');
  await click('I already have both tokens');
  copyPair();
  await click('Check and save');
  const dialog = settingsPage();
  const submission = service.calls.find(({ url }) =>
    url.pathname.endsWith('/tokens'),
  )!;
  expect(button('Check and save').matches(':disabled')).toBe(true);
  expect(dialog.textContent).toContain('Checking Slack access');

  await send(service, caught(1));
  expect(list()).not.toBeNull();
  expect(submission.init.signal?.aborted).toBe(false);
  connected = true;
  await act(async () =>
    submitted.resolve(json({ outcome: 'connected', source })),
  );
  expect(dialog.textContent).toContain('Slack access verified.');
  expect(dialog.textContent).not.toContain('Checking Slack access');
  expect(button('Disconnect').matches(':disabled')).toBe(false);
});

test('Slack setup gives three steps, explains permissions, clears the form and shows committed not-started rows', async () => {
  const service = new Fixture();
  const cache = createClientCache();
  const copy = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: copy },
  });
  let current: Source | undefined;
  let finish!: (response: Response) => void;
  let submissions = 0;
  service.sources = (url, init) => {
    if (url.pathname.endsWith('/setup')) return json(slackGuide);
    if (url.pathname.endsWith('/tokens')) {
      expect(JSON.parse(String(init.body))).toEqual({
        userToken: 'xoxp-invented-ui-user',
        appToken: 'xapp-invented-ui-app',
      });
      if (++submissions === 1)
        return new Promise((resolve) => {
          finish = resolve;
        });
      current = slackSource();
      return json({ outcome: 'connected', source: current });
    }
    return json({ sources: current ? [current] : [] });
  };
  try {
    await mount(service, true, cache);
    await showSources(service);
    expect(
      settingsPage().querySelector('h2')?.nextElementSibling?.textContent,
    ).toBe('No sources connected yet.');
    expect(document.body.textContent).toContain('Add source');
    await click('Slack');
    const dialog = settingsPage();
    expect(dialog.textContent).toContain('Create your Slack app');
    expect(dialog.textContent).toContain('Install it and copy your user token');
    expect(dialog.textContent).toContain('connections:write');
    expect(dialog.textContent).toContain('search:read');
    await click('Open Slack to create app');
    expect(service.openSlack).toHaveBeenCalledOnce();
    await click('Copy manifest');
    expect(copy).toHaveBeenCalledWith(slackGuide.manifest);
    expect(dialog.textContent).toContain('Manifest copied.');
    expect(dialog.textContent).not.toContain('Done locally');
    await click('Mark app creation done');
    await click('Mark installation done');
    expect(dialog.querySelectorAll('[data-complete="true"]')).toHaveLength(2);
    expect(submissions).toBe(0);
    await click('I already have both tokens');
    copyPair();
    await click('Check and save');
    expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
    expect(button('Check and save').matches(':disabled')).toBe(true);
    expect(dialog.textContent).toContain('Checking Slack access');
    await act(async () => {
      finish(
        json({
          outcome: 'needs-attention',
          issue: {
            code: 'missing-scopes',
            credentialRole: 'user',
            missingScopes: ['search:read'],
          },
        }),
      );
    });
    expect(dialog.textContent).toContain(
      'reinstall the app with the current manifest (missing: search:read)',
    );
    expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
    await click('I already have both tokens');
    copyPair();
    await click('Check and save');
    expect(dialog.textContent).toContain('Connected as Priya in Acme');
    expect(dialog.textContent).not.toContain('No sources connected yet.');
    expect(
      [...dialog.querySelectorAll('dd')].map((el) => el.textContent),
    ).toEqual([
      'Not started',
      'Not started',
      'Background check status unavailable.',
    ]);
    expect(passwordFields()).toEqual([]);
    expect(
      JSON.stringify(
        cache
          .getQueryCache()
          .getAll()
          .map((key) => key.state.data),
      ),
    ).not.toMatch(/xapp-|xoxp-/);
    expect(cache.getMutationCache().getAll()).toEqual([]);
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
});

test('Settings clears an abandoned or offline setup and retries an uncertain submit only after refreshing', async () => {
  const service = new Fixture();
  const sequence: string[] = [];
  let attempts = 0;
  service.sources = (url, init) => {
    if (url.pathname.endsWith('/setup')) return json(slackGuide);
    if (url.pathname.endsWith('/tokens')) {
      sequence.push(new Headers(init.headers).get('idempotency-key')!);
      if (++attempts === 1) throw new Error('lost result');
      return json({
        outcome: 'check-deferred',
        notice: { code: 'slack-unreachable' },
      });
    }
    sequence.push('list');
    return json({ sources: [] });
  };
  await mount(service);
  await showSources(service);
  await click('Slack');
  copyPair();
  await click('Back to Sources');
  await click('Slack');
  expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
  await click('I already have both tokens');
  copyPair();
  await click('Check and save');
  expect(sequence.at(-1)).toBe('list');
  expect(document.body.textContent).toContain('Re-enter the same pair');
  expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
  copyPair();
  await click('Retry check');
  expect(document.body.textContent).toContain(
    "Couldn't check Slack access. Please try again.",
  );
  expect(sequence.filter((item) => item !== 'list')).toEqual([
    sequence[1],
    sequence[1],
  ]);
  copyPair();
  await act(async () => {
    service.power?.('will-sleep');
  });
  expect(passwordFields()).toEqual([]);
  expect(document.body.textContent).toContain(
    'Local Accomplice service is unavailable',
  );
  await act(async () => {
    service.power?.('did-wake');
  });
  await tick();
  await click('Slack');
  expect(passwordFields().map((field) => field.value)).toEqual(['', '']);
});

test('refreshes independent coverage, rate delay and revocation, confirms disconnect and forget', async () => {
  const service = new Fixture();
  let source: Source | undefined = slackSource();
  let postCount = 0;
  service.sources = (url, init) => {
    if (init.method === 'POST') postCount++;
    if (url.pathname.endsWith('/recheck')) {
      source!.health.validationNotice = {
        code: 'slack-unreachable',
        retryAt: Date.now() + 10_000,
      };
      source!.health.rateLimitDelay = {
        retryAt: Date.now() + 10_000,
        reason: 'Slack limited access checks.',
      };
      return json({ source });
    }
    if (url.pathname.endsWith('/disconnect')) {
      source = {
        ...slackSource(),
        status: 'disconnected',
        canForgetSetup: false,
      };
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/forget-setup')) {
      source = undefined;
      return new Response(null, { status: 204 });
    }
    return json({ sources: source ? [source] : [] });
  };
  await mount(service);
  await showSources(service);
  const dialog = settingsPage();
  source.health.live = { status: 'current', since: 1 };
  source.health.history = {
    status: 'loading',
    completed: 4,
    total: 5,
    unit: 'channels',
    oldestCoveredAt: 1,
  };
  await tick(5000);
  expect(dialog.textContent).toContain('Live since');
  expect(dialog.textContent).toContain(
    'Older history is still loading: 4 of 5 channels',
  );
  expect(dialog.textContent).toContain('Oldest covered point');
  await click('Recheck');
  expect(dialog.textContent).toContain('Next check:');
  expect(dialog.textContent).toContain(
    'Older history is still loading: 4 of 5 channels',
  );
  expect(button('Replace credentials')).toBeUndefined();
  expect(button('Recheck').disabled).toBe(true);
  source.health.rateLimitDelay = null;
  source.health.validationNotice = { code: 'slack-unreachable' };
  source.health.history = {
    status: 'limited',
    limits: [
      {
        changeKind: 'edits',
        description: 'Overnight edits could not be recovered.',
      },
    ],
  };
  await tick(10_000);
  expect(dialog.textContent).toContain('Couldn’t check Slack access');
  expect(dialog.textContent).toContain(
    'Overnight edits could not be recovered.',
  );
  expect(button('Replace credentials')).toBeUndefined();
  source.health.live = {
    status: 'needs-attention',
    reason: 'access expired',
    action: 'Reinstall the Slack app.',
  };
  source.health.accessIssue = { code: 'token-revoked' };
  source.canReplaceCredentials = true;
  await tick(5000);
  expect(dialog.textContent).toContain('Needs your attention: access expired');
  expect(button('Replace credentials')).toBeDefined();
  await click('Disconnect');
  expect(dialog.textContent).toContain('Your Slack app stays installed');
  await click('Cancel');
  expect(postCount).toBe(1);
  await click('Disconnect');
  await click('Confirm disconnect');
  expect(dialog.textContent).toContain('Disconnected: Priya in Acme');
  expect(button('Forget setup')).toBeUndefined();
  source!.canForgetSetup = true;
  await tick(5000);
  await click('Forget setup');
  expect(dialog.textContent).toContain('set up another Slack account');
  await click('Cancel');
  expect(postCount).toBe(2);
  await click('Forget setup');
  await click('Confirm forget setup');
  expect(dialog.textContent).toContain('Add source');
  await click('Back to app');
  const reads = () =>
    service.calls.filter(({ url }) => url.pathname.startsWith('/v1/sources'))
      .length;
  const before = reads();
  await tick(5000);
  expect(reads()).toBe(before);
});

test('shows scoped Slack history, separates rate waits, and does not claim live coverage', async () => {
  const service = new Fixture();
  const row = slackSource();
  row.health.live = { status: 'not-started' };
  row.health.history = {
    status: 'loading',
    completed: 0,
    unit: 'places',
    oldestCoveredAt: null,
  };
  row.health.rateLimitDelay = {
    retryAt: Date.now() + 7000,
    reason: 'Slack limited how often history can be read.',
  };
  service.sources = () => json({ sources: [row] });
  await mount(service);
  await showSources(service);
  const dialog = settingsPage();
  expect(dialog.textContent).toContain(
    'Older history is still loading: 0 places',
  );
  expect(dialog.textContent).toContain(
    'Slack limited how often history can be read.',
  );
  expect(dialog.textContent).not.toContain('Live since');
  row.health.history = {
    status: 'complete',
    period: { from: 1000, to: 20_000 },
  };
  await tick(7000);
  expect(dialog.textContent).toContain('Complete from');
  expect(dialog.textContent).toContain(
    'Places found during initial Slack setup',
  );
  expect(dialog.textContent).toContain(
    'Places added later and replies Slack does not surface in history are not included.',
  );
  expect(dialog.textContent).not.toContain(
    'Slack limited how often history can be read.',
  );
  row.health.history = {
    status: 'limited',
    limits: [
      {
        period: { from: 1000, to: 2000 },
        description: 'Slack does not provide this history.',
      },
      {
        period: { from: 2000, to: 3000 },
        description:
          'Accomplice could not finish reading this history after retrying.',
      },
    ],
  };
  await tick(5000);
  expect(dialog.textContent).toContain('Limited');
  expect(dialog.textContent).toContain('Slack does not provide this history.');
  expect(dialog.textContent).toContain(
    'Accomplice could not finish reading this history after retrying.',
  );
  expect(dialog.textContent).toContain(
    'Places found during initial Slack setup',
  );
  expect(dialog.textContent).not.toContain('Live since');
});

test('Sources separates a new Slack place check, the global hold, and settled limits', async () => {
  const service = new Fixture();
  const source = slackSource();
  source.health.live = { status: 'current', since: 1 };
  service.sources = () => json({ sources: [source] });
  await mount(service);
  await showSources(service);
  const dialog = settingsPage();
  source.health.conversationCheckPending = true;
  await tick(5000);
  expect(dialog.textContent).toContain('Live since');
  expect(dialog.textContent).toContain(
    'Checking access to new Slack conversations.',
  );
  source.health.accessCheckPending = true;
  source.health.live = { status: 'behind', reason: 'catching up' };
  await tick(5000);
  expect(dialog.textContent).toContain(
    'Slack results are temporarily hidden while we check access.',
  );
  expect(dialog.textContent).not.toContain(
    'Checking access to new Slack conversations.',
  );
  delete source.health.accessCheckPending;
  delete source.health.conversationCheckPending;
  source.health.live = { status: 'current', since: 20_000 };
  source.health.coverageLimits = [
    {
      kind: 'older-thread-replies',
      period: { from: 1, to: 20_000 },
      description: 'Replies to older threads may be missing from this period.',
    },
  ];
  source.health.coverageLimits.push({
    ...source.health.coverageLimits[0]!,
    period: { from: 21000, to: 22000 },
  });
  await tick(5000);
  const details = dialog.querySelector('details')!;
  expect(details.open).toBe(false);
  expect(details.querySelectorAll('li')).toHaveLength(1);
  expect(details.querySelectorAll('li details div')).toHaveLength(2);
  expect(dialog.textContent).toContain('Live since');
  expect(dialog.textContent).toContain(
    'Replies to older threads may be missing from this period.',
  );
  expect(dialog.textContent).not.toContain(
    'Slack results are temporarily hidden',
  );
});

async function chooseMore(name: string) {
  if (toolbarButton('More').getAttribute('aria-expanded') !== 'true')
    await press('Enter', toolbarButton('More'));
  await tick(1);
  const action = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((el) => el.textContent?.startsWith(name));
  expect(action, name).toBeDefined();
  await act(async () => action!.click());
  await tick(1);
}
const toolbarButton = (name: string) =>
  host.querySelector<HTMLButtonElement>(
    `button[aria-label="${name}"]:not([hidden] *)`,
  )!;
const column = () => host.querySelector<HTMLElement>('[data-mode]');
const preview = () => host.querySelector<HTMLElement>('[aria-label="Preview"]');
const heading = () => host.querySelector('h1')!;
const splitter = (name: string) =>
  host.querySelector<HTMLElement>(
    `[role="separator"][aria-label="Resize ${name}"]`,
  )!;
const resize = (width: number) =>
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event('resize'));
  });
const sourceReads = (service: Fixture) =>
  service.calls.filter(({ url }) => url.pathname === '/v1/sources');

test('separates the saved in-place choice from overlays at 901/900 and 681/680', async () => {
  const service = new Fixture();
  resize(901);
  await mount(service);
  await send(service, caught(1));
  const originalList = list();
  const views = toolbarButton('Views');
  const nav = () => button('All conversations');
  expect(column()?.dataset.mode).toBe('in-place');
  expect(views.getAttribute('aria-pressed')).toBe('true');

  act(() => nav().focus());
  resize(900);
  expect(column()).toBeNull();
  expect(document.activeElement).toBe(views);

  await press('[', views);
  expect(column()?.dataset.mode).toBe('overlay');
  expect(document.activeElement).toBe(nav());
  resize(681);
  expect(splitter('preview')).not.toBeNull();
  resize(680);
  expect(column()?.dataset.mode).toBe('overlay');
  expect(document.activeElement).toBe(nav());
  expect(count()).toBeNull();
  expect(host.querySelector('[data-glyph="K"]')).toBeNull();
  expect(splitter('preview')).toBeNull();
  expect(preview()?.textContent).toBe('Select an item to preview');
  await press('Escape', nav());
  expect(column()).toBeNull();
  expect(document.activeElement).toBe(views);

  act(() => views.click());
  expect(document.activeElement).toBe(nav());
  await click('All conversations');
  expect(column()).toBeNull();
  expect(document.activeElement).toBe(originalList);
  resize(901);
  expect(column()?.dataset.mode).toBe('in-place');
  await press('[', originalList);
  expect(column()).toBeNull();
  resize(900);
  act(() => views.click());
  expect(column()?.dataset.mode).toBe('overlay');
  resize(901);
  expect(column()).toBeNull();
  expect(document.activeElement).toBe(views);
  expect(list()).toBe(originalList);
  expect(animate).not.toHaveBeenCalled();
  expect(service.streams).toHaveLength(1);
});

test('nonmodal overlay yields its focus to Tab or a clicked control, and handles a blank outside press', async () => {
  const service = new Fixture();
  resize(900);
  await mount(service);
  const views = toolbarButton('Views');
  const chat = toolbarButton('Chat is coming later');
  const appSettings = toolbarButton('More');
  act(() => views.click());
  act(() => chat.focus());
  expect(column()).toBeNull();
  expect(document.activeElement).toBe(chat);

  act(() => views.click());
  act(() =>
    host
      .querySelector('main')!
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
  );
  await tick();
  expect(column()).toBeNull();
  expect(document.activeElement).toBe(views);

  act(() => views.click());
  const browse = button('All conversations');
  expect(document.activeElement).toBe(browse);
  act(() => views.click());
  expect(column()).toBeNull();
  expect(document.activeElement).toBe(views);

  act(() => views.click());
  await act(async () => {
    appSettings.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true }),
    );
    appSettings.focus();
  });
  await chooseMore('App settings');
  expect(settingsPage()?.textContent).toContain('Settings › Profile');
  expect(column()).toBeNull();
  expect(toolbarButton('More')).toBeNull();
  await click('Back to app');
  await tick(1);
  expect(document.activeElement).toBe(toolbarButton('More'));

  await press('[', toolbarButton('More'));
  await click('All conversations');
  expect(document.activeElement).toBe(heading());
  expect(column()).toBeNull();
});

test('peek holds over the panel and handle, does not press Views, and opens explicitly from peek', async () => {
  const service = new Fixture();
  resize(900);
  await mount(service);
  const views = toolbarButton('Views');
  const edge = () => host.querySelector('.ac-ui-shell-edge')!;
  const pointer = (
    target: Element,
    type: 'pointerover' | 'pointerout',
    relatedTarget?: Element,
  ) =>
    act(() =>
      target.dispatchEvent(
        new PointerEvent(type, {
          pointerType: 'mouse',
          bubbles: true,
          relatedTarget: relatedTarget ?? null,
        }),
      ),
    );
  act(() => heading().focus());
  pointer(edge(), 'pointerover');
  expect(column()?.dataset.mode).toBe('peek');
  expect(views.getAttribute('aria-pressed')).toBe('false');
  expect(document.activeElement).toBe(heading());
  pointer(edge(), 'pointerout', splitter('views'));
  expect(column()?.dataset.mode).toBe('peek');

  act(() => splitter('views').focus());
  pointer(splitter('views'), 'pointerout', host.querySelector('main')!);
  expect(column()?.dataset.mode).toBe('peek');
  act(() => heading().focus());
  expect(column()).toBeNull();

  pointer(edge(), 'pointerover');
  await press('[', heading());
  expect(column()?.dataset.mode).toBe('overlay');
  expect(document.activeElement).toBe(button('All conversations'));
  pointer(column()!, 'pointerout', host.querySelector('main')!);
  expect(column()?.dataset.mode).toBe('overlay');
  await press('Escape', button('All conversations'));
  expect(document.activeElement).toBe(views);
  expect(column()).toBeNull();
});

test('splitter ranges, arrows, and reset preserve the view-keyed share through stack, holdback, and Settings', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  const read = (element: HTMLElement) =>
    Number(element.getAttribute('aria-valuenow'));
  const nav = () => splitter('views');
  const handle = () => splitter('preview');
  expect(read(nav())).toBe(244);
  await press('Home', nav());
  expect(read(nav())).toBe(200);
  await press('ArrowRight', nav());
  expect(read(nav())).toBe(208);
  await press('End', nav());
  expect(read(nav())).toBe(420);
  await press('Enter', nav());
  expect(read(nav())).toBe(244);

  expect(read(handle())).toBe(Math.round((1280 - 244 - 16) * 0.44));
  await press('Home', handle());
  expect(read(handle())).toBe(200);
  await press('ArrowLeft', handle());
  expect(read(handle())).toBe(208);
  await press('End', handle());
  expect(read(handle())).toBe(820);
  act(() => handle().focus());
  const original = list();
  resize(680);
  expect(handle()).toBeNull();
  expect(document.activeElement).toBe(original);
  expect(preview()).not.toBeNull();
  resize(1280);
  expect(read(handle())).toBe(820);

  await act(async () => service.power?.('will-sleep'));
  expect(handle()).toBeNull();
  await act(async () => service.power?.('did-wake'));
  await tick();
  await send(service, caught(2));
  expect(read(handle())).toBe(820);

  await chooseMore('App settings');
  await click('Back to app');
  await tick(1);
  expect(read(handle())).toBe(820);
  await press('Enter', handle());
  expect(read(handle())).toBe(Math.round((1280 - 244 - 16) * 0.44));
  expect(animate).not.toHaveBeenCalled();
});

test('pointer selection and preview derive atomically from the same commit and withdrawal', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  expect(list().getAttribute('aria-activedescendant')).toBeNull();
  expect(preview()?.textContent).toBe('Select an item to preview');

  act(() => (options()[1] as HTMLElement).click());
  expect(selection()).toBe('Second');
  expect(document.activeElement).toBe(list());
  expect(
    document.getElementById(list().getAttribute('aria-activedescendant')!)
      ?.textContent,
  ).toBe('Second');
  expect(preview()?.textContent).toBe('Second');

  await send(service, {
    type: 'property',
    position: 2,
    itemRef: ref('b'),
    fields: { title: 'Edited sample' },
  });
  expect(preview()?.textContent).toBe('Second');
  await send(service, caught(2));
  expect(selection()).toBe('Edited sample');
  expect(preview()?.textContent).toBe('Edited sample');
  act(() => preview()!.focus());
  await send(service, {
    type: 'withdrawn',
    position: 3,
    early: true,
    itemRefs: [ref('b')],
  });
  expect(count()).toBeNull();
  expect(preview()?.textContent).toBe('Third');
  expect(host.textContent).not.toContain('Edited sample');
  expect(document.activeElement).toBe(preview());
});

test('withdrawing every row leaves focus on an unrelated control', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  const settings = toolbarButton('More');
  act(() => settings.focus());
  await send(service, {
    type: 'withdrawn',
    position: 2,
    itemRefs: [ref('a'), ref('b'), ref('c')],
    early: true,
  });
  expect(host.textContent).toContain('No items yet');
  expect(list()).toBeNull();
  expect(document.activeElement).toBe(settings);
});

test('announces loading immediately, gates decorative skeletons at 200ms, and cancels a fast interval', async () => {
  const service = new Fixture();
  const skeletons = () => host.querySelectorAll('.ac-ui-skeleton');
  await mount(service);
  const originalHeading = heading();
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    'Catching up…',
  );
  await tick(199);
  expect(skeletons()).toHaveLength(0);
  expect(button('Retry')).toBeUndefined();
  expect(count()).toBeNull();
  await send(service, caught(1));
  await tick(100);
  expect(skeletons()).toHaveLength(0);
  expect(heading()).toBe(originalHeading);

  await act(async () => service.power?.('will-sleep'));
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    'Reconnecting…',
  );
  await tick(199);
  expect(skeletons()).toHaveLength(0);
  await tick(1);
  expect(skeletons()).toHaveLength(6);
  expect(
    [...skeletons()].every(
      (node) => node.getAttribute('aria-hidden') === 'true',
    ),
  ).toBe(true);
  expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(options()).toHaveLength(0);
  expect(heading().textContent).toBe('Accomplice');
});

test('keeps skeletons mounted when Keychain approval creates the session during one loading interval', async () => {
  const service = new Fixture();
  const access = deferred<ConnectionInfo>();
  service.info.mockReturnValueOnce(access.promise);
  await mount(service);
  await tick(250);

  const skeletons = () => [...host.querySelectorAll('.ac-ui-skeleton')];
  const before = skeletons();
  expect(before).toHaveLength(6);
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    'Waiting for Keychain access…',
  );

  await act(async () =>
    access.resolve({ baseUrl: origin, secret: changedSecret }),
  );
  expect(service.streams).toHaveLength(1);
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    'Catching up…',
  );
  expect(skeletons()).toHaveLength(6);
  expect(skeletons().every((node, index) => node === before[index])).toBe(true);
  await send(service, caught(1));
  expect(skeletons()).toHaveLength(0);
});

test('Retry from a terminal view error focuses the persistent heading only once', async () => {
  const service = new Fixture();
  service.readView = () => failure(403, 'forbidden');
  await mount(service);
  const h1 = heading();
  expect(host.textContent).toContain('Couldn’t load this view');
  expect(host.textContent).not.toContain('Synthetic error');
  expect(host.querySelector('[aria-label="Service down"]')).toBeNull();
  expect(preview()).toBeNull();

  const pending = deferred<Response>();
  service.readView = () => pending.promise;
  act(() => button('Retry').focus());
  await click('Retry');
  expect(document.activeElement).toBe(h1);
  expect(button('Retry')).toBeUndefined();
  const views = toolbarButton('Views');
  act(() => views.focus());
  await act(async () => pending.resolve(failure(403, 'forbidden')));
  expect(button('Retry')).toBeDefined();
  expect(document.activeElement).toBe(views);

  service.readView = () => json(snapshot([row('new', 1, 'Invented example')]));
  act(() => button('Retry').focus());
  await click('Retry');
  expect(document.activeElement).toBe(h1);
  act(() => views.focus());
  await send(service, caught(1));
  expect(heading()).toBe(h1);
  expect(h1.textContent).toBe('Scratch view');
  expect(document.activeElement).toBe(views);
});

test.each([true, false])(
  'Sources handoff preserves modal focus and restores from the latest report (degraded: %s)',
  async (keepWarning) => {
    const service = new Fixture();
    const source = slackSource();
    source.health.live = {
      status: 'behind',
      reason: 'Not safe copy for the shell',
    };
    service.sources = () => json({ sources: [source] });
    await mount(service);
    expect(sourceReads(service)).toHaveLength(0);
    await send(service, caught(1));
    expect(sourceReads(service)).toHaveLength(1);
    expect(count()?.textContent).toBe('3 total');
    act(() => toolbarButton('Problems').click());
    expect(host.textContent).toContain('Slack updates are behind');
    expect(host.textContent).not.toContain('Not safe copy for the shell');
    await tick(1);
    await press('Escape', button('Open Sources'));
    await tick(1);
    expect(document.activeElement).toBe(toolbarButton('Problems'));

    act(() => toolbarButton('Problems').click());
    await click('Open Sources');
    await tick(1);
    const title = document.activeElement!;
    expect(title.textContent).toBe('Settings › Sources');
    expect(title.closest('.ac-ui-settings')).toBe(settingsPage());
    expect(toolbarButton('Problems')).toBeNull();
    expect(toolbarButton('More')).toBeNull();
    expect(button('Open Sources')).toBeUndefined();
    if (!keepWarning) source.health.live = { status: 'current', since: 1 };
    const before = sourceReads(service).length;
    await tick(30_000);
    expect(sourceReads(service)).toHaveLength(before + 6);
    expect(document.activeElement).toBe(title);
    await click('Back to app');
    await tick(1);
    expect(sourceReads(service)).toHaveLength(before + 7);
    expect(document.activeElement).toBe(
      toolbarButton(keepWarning ? 'Problems' : 'More'),
    );
  },
);

test('source read timeout, visibility, and an old credential response cannot drive Retry or change the last warning', async () => {
  const service = new Fixture();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  try {
    const late = deferred<Response>();
    const slow = deferred<Response>();
    const source = slackSource();
    source.status = 'disconnected';
    service.sources = vi
      .fn()
      .mockReturnValueOnce(late.promise)
      .mockImplementationOnce(() => json({ sources: [source] }))
      .mockReturnValueOnce(slow.promise)
      .mockImplementation(() => json({ sources: [] }));
    await mount(service);
    await send(service, caught(1));
    expect(sourceReads(service)).toHaveLength(0);
    hidden.mockReturnValue(false);
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(sourceReads(service)).toHaveLength(1);
    const first = sourceReads(service)[0]!;

    await act(async () => {
      service.power?.('will-sleep');
      service.info.mockResolvedValue({
        baseUrl: origin,
        secret: changedSecret,
      });
      service.power?.('did-wake');
    });
    await tick();
    expect(first.init.signal?.aborted).toBe(true);
    await send(service, caught(2));
    expect(toolbarButton('Problems')).not.toBeNull();

    act(() => toolbarButton('Problems').focus());
    await tick(30_000);
    expect(sourceReads(service)).toHaveLength(3);
    await tick(5_000);
    expect(sourceReads(service)[2]?.init.signal?.aborted).toBe(true);
    // One failed read proves nothing, and neither do replies that come late.
    await act(async () => {
      late.resolve(json({ sources: [] }));
      slow.resolve(json({ sources: [] }));
    });
    expect(toolbarButton('Problems')).not.toBeNull();
    expect(button('Retry')).toBeUndefined();
    expect(count()?.textContent).toBe('3 total');
    expect(
      service.calls.filter(({ url }) => url.pathname === '/health'),
    ).toHaveLength(2);
    // The next good one does.
    await tick(25_000);
    expect(toolbarButton('Problems')).toBeNull();
    expect(document.activeElement).toBe(toolbarButton('More'));
  } finally {
    hidden.mockRestore();
  }
});

test('service down supersedes warning and never carries rows, preview or count', async () => {
  const service = new Fixture();
  const source = slackSource();
  source.health.accessCheckPending = true;
  service.sources = () => json({ sources: [source] });
  await mount(service);
  await send(service, caught(1));
  act(() => toolbarButton('Problems').click());
  await tick(1);
  expect(document.activeElement).toBe(button('Open Sources'));
  service.readHealth = () => failure(403, 'forbidden');
  await act(async () => service.streams[0]!.end());
  await tick(100);
  expect(host.querySelector('[aria-label="Service down"]')).not.toBeNull();
  expect(button('Retry')).toBeDefined();
  expect(button('Open Sources')).toBeUndefined();
  expect(toolbarButton('Problems')).toBeNull();
  expect(preview()).toBeNull();
  expect(count()).toBeNull();
  expect(options()).toHaveLength(0);
  expect(document.activeElement).toBe(toolbarButton('More'));
});

test('classifies only current source trouble and prioritizes access over recoverable delays', () => {
  const source = slackSource();
  expect(sourceWarning(undefined, 0)).toBeUndefined();
  source.health.history = {
    status: 'loading',
    completed: 2,
    unit: 'pages',
    oldestCoveredAt: null,
  };
  source.health.conversationCheckPending = true;
  source.health.coverageLimits = [
    {
      kind: 'gap-edits-deletions',
      period: { from: 0, to: 1 },
      description: 'Older example edits',
    },
  ];
  expect(sourceWarning(source, 0)).toBeUndefined();
  source.health.history = {
    status: 'limited',
    limits: [{ changeKind: 'edits', description: 'Earlier edits' }],
  };
  expect(sourceWarning(source, 0)).toBeUndefined();
  source.health.rateLimitDelay = {
    retryAt: 50,
    reason: 'Do not show raw explanation',
  };
  expect(sourceWarning(source, 50)).toBeUndefined();
  expect(sourceWarning(source, 49)).toMatchObject({ until: 50 });
  source.health.live = {
    status: 'needs-attention',
    reason: 'raw reason',
    action: 'raw action',
  };
  expect(sourceWarning(source, 49)?.detail).toContain('updates need attention');
  source.health.validationNotice = { code: 'slack-unreachable' };
  expect(sourceWarning(source, 49)?.detail).toContain(
    'couldn’t check Slack access',
  );
  source.health.accessCheckPending = true;
  expect(sourceWarning(source, 49)?.detail).toContain(
    'checking whether it still has access',
  );
  source.health.accessIssue = { code: 'token-revoked' };
  expect(sourceWarning(source, 49)?.detail).toContain(
    'no longer has the Slack access',
  );
  source.status = 'disconnected';
  expect(sourceWarning(source, 49)?.detail).toContain('Slack is disconnected');
});

test('a rate-only warning expires without another poll or moving unrelated focus', async () => {
  const service = new Fixture();
  const source = slackSource();
  source.health.rateLimitDelay = { retryAt: Date.now() + 4500, reason: 'Wait' };
  service.sources = () => json({ sources: [source] });
  await mount(service);
  await send(service, caught(1));
  expect(toolbarButton('Problems')).not.toBeNull();
  act(() => list().focus());
  await tick(4500);
  expect(toolbarButton('Problems')).toBeNull();
  expect(sourceReads(service)).toHaveLength(1);
  expect(document.activeElement).toBe(list());
});

test('stacking after a deliberate blur does not focus the list; the menu restores a remounted Settings invoker', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  act(() => {
    const handle = splitter('preview');
    handle.focus();
    handle.blur();
  });
  resize(680);
  expect(document.activeElement).toBe(document.body);

  const settings = toolbarButton('More');
  act(() => settings.focus());
  await act(async () => service.menu?.());
  expect(settings.isConnected).toBe(false);
  await click('Back to app');
  await tick(1);
  expect(document.activeElement).toBe(toolbarButton('More'));
});

test('the Views shortcut ignores editable targets and Escape closes only the active Settings page over an overlay', async () => {
  const service = new Fixture();
  resize(900);
  await mount(service);
  const editor = document.createElement('div');
  editor.contentEditable = 'true';
  editor.setAttribute('contenteditable', 'true');
  host.append(editor);
  await press('[', editor);
  expect(column()).toBeNull();
  editor.remove();

  act(() => toolbarButton('Views').focus());
  await press('[', toolbarButton('Views'));
  const browse = button('All conversations');
  await act(async () => service.menu?.());
  const done = button('Back to app');
  await press('Escape', done);
  await tick(1);
  expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  expect(column()?.dataset.mode).toBe('overlay');
  expect(document.activeElement).toBe(browse);
  await press('Escape', browse);
  expect(column()).toBeNull();
  expect(document.activeElement).toBe(toolbarButton('Views'));
});

test('Escape dismisses the source popover before the peek under it', async () => {
  const service = new Fixture();
  const source = slackSource();
  source.status = 'disconnected';
  service.sources = () => json({ sources: [source] });
  resize(900);
  await mount(service);
  await send(service, caught(1));
  const warning = toolbarButton('Problems');
  act(() => warning.click());
  await tick(1);
  act(() =>
    host.querySelector('.ac-ui-shell-edge')!.dispatchEvent(
      new PointerEvent('pointerover', {
        pointerType: 'mouse',
        bubbles: true,
      }),
    ),
  );
  expect(column()?.dataset.mode).toBe('peek');
  const panel = () => host.querySelector('.ac-ui-popover');
  await press('Escape', panel()!.querySelector('button')!);
  await tick(1);
  expect(panel()).toBeNull();
  expect(document.activeElement).toBe(warning);
  expect(column()?.dataset.mode).toBe('peek');
  // The focus tooltip is only a hint; it does not block dismissing the peek.
  await press('Escape', warning);
  expect(column()).toBeNull();
  expect(document.activeElement).toBe(warning);
});

test.each(['toolbar', 'native'])(
  '%s Settings entry hands off one source reader and native re-entry leaves it alone',
  async (from) => {
    const service = new Fixture();
    const polling = deferred<Response>();
    let hold = true;
    service.sources = () => (hold ? polling.promise : json({ sources: [] }));
    await mount(service);
    await send(service, caught(1));
    const initial = sourceReads(service)[0]!;
    const invoker = toolbarButton('More');
    hold = false;
    act(() => invoker.focus());
    if (from === 'toolbar') await chooseMore('App settings');
    else await act(async () => service.menu?.());
    expect(document.activeElement?.textContent).toBe('Settings › Profile');
    await click('Sources');
    expect(initial.init.signal?.aborted).toBe(true);
    expect(sourceReads(service)).toHaveLength(2);
    expect(document.activeElement?.textContent).toBe('Settings › Sources');
    expect(button('Sources').getAttribute('aria-current')).toBe('page');
    await tick(3000);
    await act(async () => service.menu?.());
    expect(sourceReads(service)).toHaveLength(2);
    await tick(2000);
    expect(sourceReads(service)).toHaveLength(3);
    const configReads = () =>
      service.calls.filter(({ url }) => url.pathname === '/v1/config/ui');
    expect(configReads()).toHaveLength(1);
    const beforeKeyboard = service.calls.length;
    await click('Keyboard');
    expect(document.activeElement?.textContent).toBe('Settings › Keyboard');
    expect(
      service.calls.slice(beforeKeyboard).map(({ url }) => url.pathname),
    ).toEqual(['/v1/sources']);
    const keyboardCalls = service.calls.length;
    await act(async () => service.menu?.());
    expect(document.activeElement?.textContent).toBe('Settings › Keyboard');
    expect(service.calls).toHaveLength(keyboardCalls);
    await click('Appearance');
    expect(configReads()).toHaveLength(2);
    await click('AI');
    expect(configReads()).toHaveLength(2);
    await click('Appearance');
    expect(configReads()).toHaveLength(2);
    await press('Escape', document.activeElement as HTMLElement);
    expect(settingsPage()).toBeNull();
    expect(document.activeElement).toBe(toolbarButton('More'));
    expect(service.streams).toHaveLength(1);
  },
);

test('the Dock icon follows the confirmed choice and accent', async () => {
  const service = new Fixture();
  const setIcon = vi.fn<(icon: string, accent: string) => Promise<void>>(
    async () => {},
  );
  service.native.setAppIcon = setIcon;
  const record = (key: string, value: string, revision = 1) => ({
    namespace: 'ui',
    key,
    value,
    revision,
    updatedAtMs: 0,
  });
  const first = deferred<Response>();
  service.readMotion = () => first.promise;
  await mount(service);
  await send(service, caught(1));
  expect(setIcon).not.toHaveBeenCalled();
  const read = () =>
    json({ namespace: 'ui', records: [record('accent', 'teal')] });
  service.readMotion = read;
  await act(async () => first.resolve(read()));
  expect(setIcon.mock.calls).toEqual([['check', 'teal']]);
  await act(async () => service.menu?.());
  await click('Appearance');
  const saving = deferred<Response>();
  service.saveAppearance = () => saving.promise;
  const stack = () =>
    [
      ...settingsPage().querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ].find((item) => item.textContent?.trim() === 'Stack')!;
  await act(async () => stack().click());
  expect(stack().disabled).toBe(true);
  expect(setIcon).toHaveBeenCalledTimes(1);
  await act(async () => saving.resolve(json(record('appIcon', 'stack'))));
  expect(stack().getAttribute('aria-checked')).toBe('true');
  expect(setIcon.mock.calls.slice(1)).toEqual([['stack', 'teal']]);
  service.saveAppearance = () => json(record('accent', 'peach', 2));
  await chooseOption('Accent', 'Peach');
  expect(setIcon.mock.calls.slice(2)).toEqual([['stack', 'peach']]);
  service.saveAppearance = () => failure(400, 'invalid_config');
  await chooseOption('Accent', 'Blue');
  expect(setIcon).toHaveBeenCalledTimes(3);
});

test('an unreadable icon choice leaves the Dock icon alone', async () => {
  const service = new Fixture();
  const setIcon = vi.fn(async () => {});
  service.native.setAppIcon = setIcon;
  service.readMotion = () =>
    json({
      namespace: 'ui',
      records: [
        {
          namespace: 'ui',
          key: 'appIcon',
          value: 'unknown',
          revision: 1,
          updatedAtMs: 0,
        },
      ],
    });
  await mount(service);
  await send(service, caught(1));
  expect(setIcon).not.toHaveBeenCalled();
});

test('appearance applies confirmed settings to the mounted shell and survives section switches', async () => {
  const service = new Fixture();
  const record = (key: string, value: string) => ({
    namespace: 'ui',
    key,
    value,
    revision: 1,
    updatedAtMs: 0,
  });
  const saved = [
    record('accent', 'teal'),
    record('typeface', 'system'),
    record('density', 'regular'),
  ];
  service.readMotion = () => json({ namespace: 'ui', records: saved });
  const resolving = deferred<Response>();
  service.saveAppearance = () => resolving.promise;
  await mount(service);
  await send(service, caught(1));
  const theme = host.querySelector<HTMLElement>('.ac-ui-theme-scope')!;
  expect(theme.dataset.uiTheme).toBe('light');
  expect(theme.dataset.uiFont).toBe('system');
  expect(theme.dataset.uiDensity).toBe('regular');
  const lightAccent = theme.style.getPropertyValue('--color-accent');
  await act(() => {
    media.matches = true;
    media.dispatchEvent(new Event('change'));
  });
  expect(theme.dataset.uiTheme).toBe('dark');
  expect(theme.style.getPropertyValue('--color-accent')).not.toBe(lightAccent);
  await act(async () => service.menu?.());
  await click('Appearance');
  expect(settingsPage().querySelector('.ac-ui-field-saved')).toBeNull();
  await chooseOption('Theme mode', 'Light');
  expect(combo('Theme mode').disabled).toBe(true);
  expect(combo('Accent').disabled).toBe(false);
  expect(theme.dataset.uiTheme).toBe('dark');
  await click('Keyboard');
  await click('Appearance');
  expect(combo('Theme mode').disabled).toBe(true);
  await act(async () => resolving.resolve(json(record('themeMode', 'light'))));
  expect(combo('Theme mode').textContent).toBe('Light');
  expect(theme.dataset.uiTheme).toBe('light');
  expect(settingsPage().querySelector('.ac-ui-field-saved')?.textContent).toBe(
    'Saved',
  );
  await act(() => {
    media.matches = false;
    media.dispatchEvent(new Event('change'));
    media.matches = true;
    media.dispatchEvent(new Event('change'));
  });
  expect(theme.dataset.uiTheme).toBe('light');
  await click('Keyboard');
  await click('Appearance');
  expect(settingsPage().querySelector('.ac-ui-field-saved')).toBeNull();
  await press('Enter', combo('Accent'));
  await tick(16);
  await press('Escape', document.activeElement as HTMLElement);
  expect(settingsPage()).not.toBeNull();
  await press('Escape', combo('Accent'));
  expect(settingsPage()).toBeNull();
  expect(
    service.calls.filter(({ init }) => init.method === 'PUT'),
  ).toHaveLength(1);
});

test('the first snapshot respects focus moved to the toolbar while loading', async () => {
  const fixture = createSettingsFixture();
  const gate = deferred<void>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (new URL(String(input)).pathname === '/v1/views/local-todo/snapshot')
      await gate.promise;
    return fixture.fetch(input, init);
  };
  root = createRoot(host);
  await act(async () =>
    root!.render(<App native={fixture.native} fetch={fetch} />),
  );
  await tick();
  expect(list()).toBeNull();
  const more = toolbarButton('More');
  act(() => more.focus());
  await act(async () => gate.resolve());
  await tick();
  expect(selection()).toContain('Approve launch checklist');
  expect(document.activeElement).toBe(more);
});

test('the browser fixture serves To do, preview pins, and live Done, Mute and Undo through the real client', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture();
  const digest = '/v1/items/r-' + '4'.repeat(43);
  const seeded = await viewFixture(new URL(origin + digest + '/mute'), {
    method: 'POST',
    body: JSON.stringify({ scopeVersion: 'V'.repeat(43) }),
  });
  const oldMute = ((await seeded!.json()) as { actionId: string }).actionId;
  const writes: { path: string; id?: string }[] = [];
  const attempts: {
    body: BodyInit | null | undefined;
    identity: string | null;
  }[] = [];
  let uncertain = false;
  let conflict: string | undefined;
  let restoredPart: string | undefined;
  const traced: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/done'))
      attempts.push({
        body: init?.body,
        identity: new Headers(init?.headers).get('idempotency-key'),
      });
    if (uncertain && path.endsWith('/done')) {
      uncertain = false;
      return failure(503, 'storage_unavailable');
    }
    const response =
      path === conflict
        ? failure(409, 'attention_undo_conflict')
        : await fetch(input, init);
    if (/\/(done|mute|undo)$/.test(path)) {
      const receipt = response.ok
        ? ((await response.clone().json()) as {
            actionId: string;
            items: unknown[];
          })
        : undefined;
      writes.push(receipt ? { path, id: receipt.actionId } : { path });
      if (receipt && path.endsWith('/undo') && restoredPart) {
        const part = await fetch(
          `${origin}${restoredPart}/attention?includeChoiceState=true`,
        );
        return json({
          ...receipt,
          items: [...receipt.items, await part.json()],
        });
      }
    }
    return response;
  };
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={traced} />));
  await tick();
  expect(heading().textContent).toBe('To do');
  expect(options()).toHaveLength(3);
  expect(count()?.textContent).toBe('2 unread | 3 total');
  act(() => list().focus());
  expect(selection()).toContain('Approve launch checklist');
  expect(preview()?.textContent).toContain('The draft is ready for review.');
  expect(
    [...preview()!.querySelectorAll('.ac-ui-conversation-fact-label')].map(
      (el) => el.textContent?.trim(),
    ),
  ).toEqual(['Priority:']);
  await act(async () =>
    preview()?.querySelector<HTMLButtonElement>('[aria-label="Done"]')!.click(),
  );
  expect(host.textContent).toContain('Done: Approve launch checklist');
  expect(selection()).toContain('Review deployment notes');
  expect(options()).toHaveLength(2);
  await commandZ();
  expect(options()).toHaveLength(3);
  expect(selection()).toContain('Approve launch checklist');
  await act(async () =>
    preview()?.querySelector<HTMLButtonElement>('[aria-label="Mute"]')!.click(),
  );
  expect(options()).toHaveLength(2);
  expect(host.textContent).toContain('Muted: Approve launch checklist');
  await commandZ();
  expect(options()).toHaveLength(3);

  const go = async (name: string) => {
    const nav = host.querySelector('nav[aria-label="Views"]')!;
    const label = name === 'All' ? 'All conversations' : name;
    const link = [...nav.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent?.startsWith(label),
    )!;
    await act(async () => link.click());
    await tick();
    expect(heading().textContent).toBe(name === 'All' ? 'Conversations' : name);
  };
  const choice = (name: string) =>
    preview()!.querySelector<HTMLButtonElement>(
      `button[aria-label="${name}"]`,
    )!;
  const clickChoice = (name: string) => act(async () => choice(name).click());
  const pickFirst = () =>
    act(async () => (options()[0] as HTMLElement).click());
  viewFixture.breakthrough(0);
  await go('All');
  const watch = options().find((row) =>
    row.textContent?.includes('Read rollout digest'),
  ) as HTMLElement;
  await act(async () => watch.click());
  expect(choice('Mute').getAttribute('aria-pressed')).toBe('true');
  await clickChoice('Mute');
  expect(writes.at(-1)?.path).toBe(`/v1/actions/${oldMute}/undo`);
  expect(selection()).toContain('Read rollout digest');
  expect(choice('Mute').getAttribute('aria-pressed')).toBe('false');
  await pickFirst();
  uncertain = true;
  await clickChoice('Done');
  expect(selection()).toContain('Approve launch checklist');
  expect(host.textContent).toContain('Could not mark done');
  await act(async () => button('Retry').click());
  expect(attempts.at(-1)?.identity).toBeTruthy();
  expect(attempts.at(-1)).toEqual(attempts.at(-2));
  await pickFirst();
  expect(choice('Done').getAttribute('aria-pressed')).toBe('true');
  await clickChoice('Mute');
  await pickFirst();
  expect(choice('Mute').getAttribute('aria-pressed')).toBe('true');
  const replacement = writes.at(-1)!.id;
  await press('Enter', choice('More actions'));
  const mute = document.querySelector(
    '[role="menuitemcheckbox"][aria-checked="true"]',
  );
  expect(mute?.textContent).toContain('Mute');
  await press('Escape', mute as HTMLElement);
  const before = writes.length;
  await clickChoice('Mute');
  expect(writes.slice(before).map(({ path }) => path)).toEqual([
    `/v1/actions/${replacement}/undo`,
  ]);
  expect(selection()).toContain('Approve launch checklist');
  expect(choice('Done').getAttribute('aria-pressed')).toBe('true');
  await clickChoice('Done');
  expect(choice('Done').getAttribute('aria-pressed')).toBe('false');
  expect(choice('Mute').getAttribute('aria-pressed')).toBe('false');

  // Replace the first choice, then act on a different conversation. The
  // dormant predecessor returns at its original position in the history.
  const start = writes.length;
  await clickChoice('Mute');
  await pickFirst();
  await clickChoice('Done');
  await clickChoice('Done');
  const ids = writes.slice(start).map(({ id }) => id);
  expect(ids).toHaveLength(3);
  await tick(5000);
  expect(host.textContent).not.toContain('Muted: Approve launch checklist');
  await go('To do');
  await commandZ();
  expect(selection()).toContain('Review deployment notes');
  await commandZ();
  expect(selection()).toContain('Approve launch checklist');
  expect(choice('Mute').getAttribute('aria-pressed')).toBe('true');
  await commandZ();
  expect(choice('Mute').getAttribute('aria-pressed')).toBe('false');
  expect(writes.slice(-3).map(({ path }) => path)).toEqual(
    [...ids].reverse().map((id) => `/v1/actions/${id}/undo`),
  );

  // Model a partial supersession the client could not infer from the rows.
  // A conflict on the older notice is terminal even if undo of the newer
  // action reports that older choice active on another affected part.
  await clickChoice('Done');
  const older = writes.at(-1)!;
  await clickChoice('Mute');
  const newer = writes.at(-1)!;
  conflict = `/v1/actions/${older.id}/undo`;
  const oldNotice = [
    ...document.querySelectorAll<HTMLLIElement>('.ac-ui-toast'),
  ].find((notice) =>
    notice.textContent?.includes('Done: Approve launch checklist'),
  )!;
  await act(async () => oldNotice.querySelector('button')!.click());
  expect(writes.at(-1)?.path).toBe(conflict);
  await tick();
  restoredPart = older.path.slice(0, -'/done'.length);
  await commandZ();
  expect(writes.at(-1)?.path).toBe(`/v1/actions/${newer.id}/undo`);
  restoredPart = undefined;
  const afterConflict = writes.length;
  await commandZ();
  expect(writes).toHaveLength(afterConflict);
  conflict = undefined;
  await go('All');
  expect(choice('Done').getAttribute('aria-pressed')).toBe('true');
  await clickChoice('Done');
  expect(writes.at(-1)?.path).toBe(`/v1/actions/${older.id}/undo`);
  expect(choice('Done').getAttribute('aria-pressed')).toBe('false');
});

test('an empty To do says what it is waiting for and leads to All', async () => {
  const fixture = createSettingsFixture();
  let ready = false;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input));
    const reply = await fixture.fetch(input, init);
    if (pathname === '/v1/views/local-todo/snapshot')
      return json({ ...(await reply.json()), items: [], count: 0 });
    if (pathname === '/v1/ai/configuration' && !ready)
      return json({
        ...(await reply.json()),
        enabled: false,
        mainProfileId: null,
      });
    return reply;
  };
  root = createRoot(host);
  await act(async () =>
    root!.render(<App native={fixture.native} fetch={fetch} />),
  );
  await tick(100);
  expect(host.textContent).toContain('To do needs AI');
  expect(host.textContent).not.toContain('No items yet');
  ready = true;
  await tick(30_000);
  await tick(100);
  expect(host.textContent).toContain('No items yet');
  ready = false;
  await tick(30_000);
  await tick(100);
  await click('Show all conversations');
  await tick(100);
  expect(heading().textContent).toBe('Conversations');
  expect(options().length).toBeGreaterThan(0);
});

test.each([
  ['unauthorized', null, true],
  ['rate-limited', 16_000, false],
  ['server-error', 16_000, false],
] as const)(
  'an empty To do asks for a paused provider only when the owner must act: %s',
  async (failureClass, nextCheckAtMs, owner) => {
    const fixture = createSettingsFixture();
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const { pathname } = new URL(String(input));
      const reply = await fixture.fetch(input, init);
      if (pathname === '/v1/views/local-todo/snapshot')
        return json({ ...(await reply.json()), items: [], count: 0 });
      if (pathname === '/v1/ai/configuration') {
        const configuration = (await reply.json()) as { checks: object[] };
        return json({
          ...configuration,
          checks: configuration.checks.map((item) => ({
            ...item,
            status: 'ready',
            reason: null,
            runtime: {
              state: 'paused',
              failureClass,
              sinceMs: 1000,
              nextCheckAtMs,
            },
          })),
        });
      }
      return reply;
    };
    root = createRoot(host);
    await act(async () =>
      root!.render(<App native={fixture.native} fetch={fetch} />),
    );
    await tick(100);
    expect(host.textContent).toContain(
      owner ? 'AI isn’t working right now' : 'No items yet',
    );
    expect(host.textContent).not.toContain(
      owner ? 'No items yet' : 'To do needs AI',
    );
  },
);

test('a view the user emptied says it is clear', async () => {
  const { native, fetch } = createSettingsFixture();
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  await click('All conversations');
  await tick(100);
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('.ac-ui-chip')]
      .find((chip) => chip.textContent?.startsWith('Catch up'))!
      .click(),
  );
  await tick(100);
  expect(options().length).toBeGreaterThan(0);
  for (let left = 8; left && options().length; left--) {
    act(() => list().focus());
    await press('e');
    await tick(100);
  }
  await tick(6000);
  expect(host.textContent).toContain('Catch up is clear');
  expect(host.textContent).not.toContain('No items yet');
});

test('unbuilt shortcuts say so and typing in search never reaches a conversation', async () => {
  const { native, fetch } = createSettingsFixture();
  const writes: string[] = [];
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <App
        native={native}
        fetch={(input, init) => {
          if (init?.method && init.method !== 'GET')
            writes.push(new URL(String(input)).pathname);
          return fetch(input, init);
        }}
      />,
    ),
  );
  await tick();
  act(() => list().focus());
  await press('a');
  expect(document.querySelector('.ac-ui-toast')?.textContent).toContain(
    'coming later',
  );
  const search = host.querySelector<HTMLInputElement>('[type="search"]')!;
  expect(search.readOnly).toBe(true);
  expect(search.getAttribute('aria-disabled')).toBe('true');
  expect(search.getAttribute('aria-label')).toContain('coming later');
  act(() => search.focus());
  const before = selection();
  writes.length = 0;
  for (const key of 'team juke [].') await press(key, search);
  expect(writes).toEqual([]);
  expect(selection()).toBe(before);
  expect(host.querySelector('[aria-label="Triage item"]')).toBeNull();
  expect(heading().textContent).toBe('To do');
});

test('grouped occurrences share one decision and select the next distinct row', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture();
  viewFixture(new URL('http://localhost/v1/views/local-todo'), {
    method: 'PATCH',
    body: JSON.stringify({ group: 'labels' }),
  });
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  expect(
    options().filter((row) =>
      row.textContent?.includes('Approve launch checklist'),
    ),
  ).toHaveLength(2);
  expect(count()?.textContent).toBe('2 unread | 3 total');
  act(() => list().focus());
  expect(selection()).toContain('Approve launch checklist');
  await act(async () =>
    preview()?.querySelector<HTMLButtonElement>('[aria-label="Done"]')!.click(),
  );
  expect(
    options().some((row) =>
      row.textContent?.includes('Approve launch checklist'),
    ),
  ).toBe(false);
  expect(selection()).toContain('Review deployment notes');
  expect(count()?.textContent).toBe('1 unread | 2 total');
});

test('triage keeps the original To do queue, replaces decisions, and returns to the reconciled list', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture();
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  act(() => list().focus());
  expect(selection()).toContain('Approve launch checklist');
  const triage = () => host.querySelector('section[aria-label="Triage item"]');
  const key = (key: string) =>
    press(key, document.activeElement as HTMLElement);
  await key('t');
  expect(
    host
      .querySelector('button[aria-label="Exit triage"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');
  expect(document.activeElement).toBe(triage());
  expect(triage()?.textContent).toContain('1 of 3');
  expect(host.querySelector('button[aria-label="App settings"]')).toBeNull();
  const renamed = 'Approve updated launch checklist';
  await act(async () => viewFixture.rename(0, renamed));
  await act(async () => viewFixture.arrive());
  expect(triage()?.textContent).toContain('1 of 3');
  await key('e');
  expect(triage()?.textContent).toContain('2 of 3');
  expect(triage()?.textContent).toContain('Review deployment notes');
  const decided = triage()!.querySelector<HTMLElement>(
    '[aria-label="Item 1 of 3: Done"]',
  )!;
  expect(decided.tabIndex).toBe(0);
  await act(async () => decided.focus());
  expect(
    document.getElementById(decided.getAttribute('aria-describedby')!)
      ?.textContent,
  ).toBe(renamed);
  await key('k');
  expect(triage()?.textContent).toContain(renamed);
  await key('m');
  expect(triage()?.textContent).toContain('2 of 3');
  await key('j');
  expect(triage()?.textContent).toContain('3 of 3');
  await key('j');
  const tally = host.querySelector('section[aria-label="Triage tally"]');
  expect(tally?.textContent).toContain('0 done · 1 muted · 2 not decided');
  // Undo for the last decision has its own place, apart from the one exit.
  expect(tally?.querySelectorAll(':scope > .ac-ui-button')).toHaveLength(1);
  await commandZ();
  expect(triage()?.textContent).toContain('1 of 3');
  expect(
    triage()
      ?.querySelector('button[aria-label="Done"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('true');
  expect(
    triage()?.querySelector('[aria-label="Item 1 of 3: Done"]'),
  ).not.toBeNull();
  await key('e');
  expect(triage()?.textContent).toContain('1 of 3');
  expect(
    triage()
      ?.querySelector('button[aria-label="Done"]')
      ?.getAttribute('aria-pressed'),
  ).toBe('false');
  await key('j');
  await key('j');
  await key('j');
  expect(
    host.querySelector('section[aria-label="Triage tally"]')?.textContent,
  ).toContain('0 done · 0 muted · 3 not decided');
  await key('Enter');
  expect(document.activeElement).toBe(list());
  expect(options()[0]?.textContent).toContain('New input arrived');
  expect(selection()).toContain('New input arrived');
  expect(host.textContent).not.toContain('Undo');
});

test('Undo after triage reverses the triage decision, then the earlier list decision', async () => {
  const { native, fetch, undoNativeChoice } = createSettingsFixture();
  const delayed = deferred<Response>();
  let listReceipt: Response | undefined;
  const transport: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (String(input).endsWith('/done') && !listReceipt) {
      listReceipt = response;
      return delayed.promise;
    }
    return response;
  };
  root = createRoot(host);
  await act(async () =>
    root!.render(<App native={native} fetch={transport} />),
  );
  await tick();
  act(() => list().focus());
  expect(selection()).toContain('Approve launch checklist');
  await press('e');
  expect(
    options()
      .map((option) => option.textContent)
      .join(),
  ).not.toContain('Approve launch checklist');
  const toggle = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Triage"]',
  )!;
  await act(async () => toggle.click());
  await act(async () => delayed.resolve(listReceipt!));
  expect(host.textContent).not.toContain('Done: Approve launch checklist');
  await press('m', toggle);
  await press('Escape', toggle);
  const editor = document.createElement('textarea');
  host.append(editor);
  act(() => editor.focus());
  await commandZ(editor);
  expect(
    options()
      .map((option) => option.textContent)
      .join(),
  ).not.toContain('Review deployment notes');
  editor.remove();
  await act(async () => undoNativeChoice());
  expect(selection()).toContain('Review deployment notes');
  expect(
    options()
      .map((option) => option.textContent)
      .join(),
  ).not.toContain('Approve launch checklist');
  await commandZ();
  expect(selection()).toContain('Approve launch checklist');
});

test('triage dispatch and its toolbar hint follow a confirmed rebinding', async () => {
  const { native, fetch } = createSettingsFixture();
  await fetch('http://127.0.0.1:43128/v1/config/ui/shortcuts', {
    method: 'PUT',
    body: JSON.stringify({
      value: { triage: [[{ key: 'g', modifiers: [] }]] },
    }),
  });
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  const toggle = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Triage"]',
  )!;
  expect(toggle.getAttribute('aria-keyshortcuts')).toBe('G');
  act(() => list().focus());
  await press('t');
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  await press('g');
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
});

test('a withdrawn off-view decision leaves the triage rail and tally', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture();
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  const toggle = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Triage"]',
  )!;
  await act(async () => toggle.click());
  await press('e', toggle);
  expect(host.textContent).toContain('2 of 3');
  await act(async () => viewFixture.withdraw(0));
  expect(host.textContent).toContain('1 of 2');
  await press('e', toggle);
  await press('e', toggle);
  expect(
    host.querySelector('section[aria-label="Triage tally"]')?.textContent,
  ).toContain('To do is clear2 done · 0 muted');
  await press('Escape', document.activeElement as HTMLElement);
  expect(document.activeElement).toBe(heading());
});

test('a content notice from before triage leaves its rail tooltips in place', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture(
    new URLSearchParams({ orderedHeader: '1' }),
  );
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  await act(async () => viewFixture.purgePreview());
  await tick();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Triage"]')!
      .click(),
  );
  await tick();
  const triage = host.querySelector<HTMLElement>('[aria-label="Triage item"]')!;
  expect(triage.textContent).toContain('1 of 3');
  expect(
    triage.querySelectorAll('.ac-ui-triage-rail [tabindex="0"]'),
  ).toHaveLength(3);
});

test('triage clears preview wording and rail tooltips on a hard content notice without changing the queue', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture(
    new URLSearchParams({ orderedHeader: '1' }),
  );
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Triage"]')!
      .click(),
  );
  const triage = host.querySelector<HTMLElement>('[aria-label="Triage item"]')!;
  expect(triage.textContent).toContain('Confirm which package goes out first');
  expect(triage.querySelector('[data-conversation-dock] h2')?.textContent).toBe(
    'Approve launch checklist',
  );
  await act(async () => {
    viewFixture.holdPreview();
    viewFixture.purgePreview();
  });
  expect(viewFixture.previewWaiting()).toBe(true);
  expect(triage.textContent).toContain('1 of 3');
  expect(triage.textContent).not.toContain(
    'Confirm which package goes out first',
  );
  expect(triage.querySelector('[data-conversation-dock]')).toBeNull();
  // A rail circle is focusable only while it has a title to show.
  expect(triage.querySelector('.ac-ui-triage-rail [tabindex="0"]')).toBeNull();
  await act(async () => viewFixture.releasePreview());
  expect(triage.querySelector('[data-conversation-dock] h2')?.textContent).toBe(
    'Approve launch checklist',
  );
});

test('Catch up triage ignores quick passes and keeps a post-dwell row reachable', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture();
  viewFixture.watch(1);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <App initialViewId="local-catch-up" native={native} fetch={fetch} />,
    ),
  );
  await tick();
  const toggle = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Triage"]',
  )!;
  await act(async () => toggle.click());
  expect(host.textContent).toContain('1 of 2');
  await press('j', toggle);
  expect(viewFixture.opened(1)).toBe(false);
  await press('k', toggle);
  await tick(1500);
  expect(viewFixture.opened(1)).toBe(true);
  await press('j', toggle);
  expect(host.textContent).toContain('2 of 2');
  expect(
    host.querySelector('[aria-label="Item 1 of 2: Undecided"]'),
  ).not.toBeNull();
  await press('k', toggle);
  expect(host.textContent).toContain('Review deployment notes');
  await press('Escape', document.activeElement as HTMLElement);
  expect(heading().textContent).toBe('Catch up');
  expect(options()).toHaveLength(1);
  expect(options()[0]?.textContent).toContain('Read rollout digest');
});

test('triage records one open per visit, however many reloads happen', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture();
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  const toggle = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Triage"]',
  )!;
  const triage = () =>
    host.querySelector('section[aria-label="Triage item"]')?.textContent;
  const reload = async () => {
    await act(async () => viewFixture.holdView('todo'));
    expect(triage()).toBeUndefined();
    await act(async () => viewFixture.releaseAll());
    await tick(100);
    expect(triage()).toContain('1 of 3');
    expect(triage()).toContain('Approve launch checklist');
  };
  await act(async () => toggle.click());
  // A reload before the dwell ends doesn't use up the visit's open.
  await reload();
  expect(viewFixture.opens(0)).toBe(0);
  await tick(1500);
  expect(viewFixture.opens(0)).toBe(1);
  for (let i = 0; i < 2; i++) {
    await reload();
    await tick(3000);
    expect(viewFixture.opens(0)).toBe(1);
  }
  await press('j', toggle);
  await tick(1500);
  expect(viewFixture.opens(1)).toBe(1);
  await press('k', toggle);
  await tick(1500);
  expect(viewFixture.opens(0)).toBe(2);
  await reload();
  await tick(3000);
  expect(viewFixture.opens(0)).toBe(2);
  expect(viewFixture.opens(1)).toBe(1);
});

test('triage tries again when the service refuses an open because the item changed', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture();
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Triage"]')!
      .click(),
  );
  await tick(1000);
  viewFixture.changeScope(0);
  await tick(500);
  expect(viewFixture.opens(0)).toBe(0);
  await tick(1500);
  expect(viewFixture.opens(0)).toBe(1);
  await tick(3000);
  expect(viewFixture.opens(0)).toBe(1);
});

test('pinning a view updates the sidebar without removing collection chips', async () => {
  const { native, fetch } = createSettingsFixture();
  root = createRoot(host);
  await act(async () => root!.render(<App native={native} fetch={fetch} />));
  await tick();
  const sidebar = () => host.querySelector('nav[aria-label="Views"]')!;
  await act(async () =>
    [...sidebar().querySelectorAll('button')]
      .find((button) => button.textContent?.includes('All conversations'))!
      .click(),
  );
  await tick();
  const chips = () =>
    host.querySelector('nav[aria-label="Conversation views"]')!;
  const catchUpChip = () =>
    [...chips().querySelectorAll('button')].find((button) =>
      button.textContent?.startsWith('Catch up'),
    )!;
  await act(async () => catchUpChip().click());
  await tick();
  expect(selection()).toContain('Read rollout digest');
  await chooseMore('View settings');
  const pin = () =>
    document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Pin to sidebar"]',
    )!;
  await act(async () => pin().click());
  expect(pin().getAttribute('aria-checked')).toBe('true');
  expect(sidebar().textContent).toContain('PinnedCatch up1');
  expect(catchUpChip()).toBeDefined();
});

test('successive Catch up settings snapshots re-admit the same opened item', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture();
  viewFixture.watch(1);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <App native={native} fetch={fetch} initialViewId="local-catch-up" />,
    ),
  );
  await tick();
  const selected = options().find((item) =>
    item.textContent?.includes('Read rollout digest'),
  )!;
  await act(async () => (selected as HTMLElement).click());
  await tick(1500);
  expect(viewFixture.opened(3)).toBe(true);
  expect(viewFixture.opened(1)).toBe(false);
  expect(selection()).toContain('Read rollout digest');
  await chooseMore('View settings');
  const pin = () =>
    document.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Pin to sidebar"]',
    )!;
  for (const value of ['true', 'false']) {
    await act(async () => pin().click());
    expect(pin().getAttribute('aria-checked')).toBe(value);
    await act(async () => viewFixture.holdView('catch-up'));
    expect(options()).toHaveLength(0);
    expect(preview()?.querySelector('h2') ?? null).toBeNull();
    await act(async () => viewFixture.releaseAll());
    await tick(100);
    expect(selection()).toContain('Read rollout digest');
    expect(preview()?.querySelector('h2')?.textContent).toBe(
      'Read rollout digest',
    );
    expect(count()?.textContent).toBe('0 unread | 1 total');
    expect(pin().getAttribute('aria-checked')).toBe(value);
    expect(viewFixture.opened(1)).toBe(false);
  }
});

test('an ambiguous snapshot hold hides rows and preview but keeps the same View settings control', async () => {
  const { native, fetch, viewFixture } = createSettingsFixture();
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <App native={native} fetch={fetch} initialViewId="local-all" />,
    ),
  );
  await tick();
  await act(async () => (options()[1] as HTMLElement).click());
  const selected = selection();
  const title = preview()?.querySelector('h2')?.textContent;
  expect(selected).toBeTruthy();
  expect(title).toBeTruthy();
  await chooseMore('View settings');
  await act(async () =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find((element) => element.textContent?.startsWith('Properties'))!
      .click(),
  );
  const field = () =>
    document.querySelector<HTMLInputElement>('[role="dialog"] input');
  const focused = field()!;
  expect(focused).not.toBeNull();
  act(() => focused.focus());
  await act(async () => viewFixture.holdAll());
  expect(options()).toHaveLength(0);
  expect(preview()?.querySelector('h2') ?? null).toBeNull();
  expect(field()).toBe(focused);
  expect(document.activeElement).toBe(focused);
  await act(async () => viewFixture.releaseAll());
  await tick(100);
  expect(selection()).toBe(selected);
  expect(preview()?.querySelector('h2')?.textContent).toBe(title);
  expect(field()).toBe(focused);
  expect(document.activeElement).toBe(focused);
});

test('the Settings browser fixture connects through the real client and loads each editable section', async () => {
  const failedOnce = new Set<string>();
  const { native, fetch, openNativeSettings } = createSettingsFixture(
    new URLSearchParams({ scheme: 'dark', density: 'regular', font: 'system' }),
    async (key) => {
      const retry = failedOnce.has(key);
      failedOnce.add(key);
      return retry;
    },
  );
  root = createRoot(host);
  await act(async () => {
    root!.render(<App initialViewId="scratch" native={native} fetch={fetch} />);
  });
  await tick();
  expect(heading().textContent).toBe('Scratch view');
  expect(options().map((option) => option.textContent)).toEqual([
    'Invented item',
  ]);

  await act(async () => openNativeSettings());
  await click('Sources');
  await click('Slack');
  await click('Mark app creation done');
  await click('Mark installation done');
  expect(passwordFields()).toHaveLength(2);
  expect(passwordFields().every((input) => !input.matches(':disabled'))).toBe(
    true,
  );

  await click('AI');
  await tick(25);
  const requests = () =>
    document.querySelector<HTMLInputElement>(
      '[role="combobox"][aria-label="Requests and attention"]',
    )!;
  const chooseHaiku = async () => {
    act(() => requests().click());
    await tick(16);
    const choice = options().find((node) =>
      node.textContent.startsWith('Haiku 5.5 · morgan@personal'),
    )!;
    await act(async () => (choice as HTMLElement).click());
    await tick(25);
  };
  const metered = 'Sonnet 5.6 · Anthropic API key';
  expect(requests().value).toBe(metered);
  await chooseHaiku();
  expect(requests().value).toBe(metered);
  expect(settingsPage().textContent).toContain('Could not save');
  await chooseHaiku();
  expect(requests().value).toBe(
    'Haiku 5.5 · morgan@personal.example.test · Anthropic subscription',
  );
  await click('Show usage');
  await tick(25);
  expect(
    settingsPage().querySelector('table[aria-label="AI usage"]')?.textContent,
  ).toContain('Grouping judge');

  await click('Appearance');
  await tick();
  expect(combo('Theme mode').textContent).toBe('Dark');
  expect(combo('Density').textContent).toBe('Regular');
  await chooseOption('Accent', 'Mauve');
  expect(combo('Accent').textContent).toBe('Teal');
  await click('Retry save');
  expect(combo('Accent').textContent).toBe('Mauve');
  expect(checked('slide')).toBe(true);
});

test('the shortcuts sheet restores its invoker and opens Keyboard without a config or Sources visit', async () => {
  const service = new Fixture();
  await mount(service);
  await send(service, caught(1));
  act(() => list().focus());
  await press('j');
  expect(selection()).toBe('First');
  await press('j');
  expect(selection()).toBe('Second');
  act(() => preview()?.focus());
  await press(']', preview()!);
  expect(preview()).toBeNull();
  expect(document.activeElement).toBe(list());
  await chooseMore('Show preview');
  expect(preview()?.textContent).toBe('Second');
  expect(animate).not.toHaveBeenCalled();

  act(() => list().focus());
  const sheet = () => host.querySelector('[role="dialog"]');
  await press('?');
  await tick();
  expect(sheet()?.textContent).toContain('Keyboard shortcuts');
  expect(document.activeElement?.tagName).toBe('INPUT');
  await act(async () => service.menu?.()); // Native command does not bypass the sheet.
  expect(settingsPage()).toBeNull();
  await press('Escape', document.activeElement as HTMLElement);
  await tick();
  expect(sheet()).toBeNull();
  expect(document.activeElement).toBe(list());
  const before = service.calls.length;
  await act(async () => service.shortcutMenu?.());
  await click('Keyboard settings');
  await tick();
  expect(document.activeElement?.textContent).toBe('Settings › Keyboard');
  expect(service.calls).toHaveLength(before);
  await click('Back to app');
  expect(document.activeElement).toBe(list());
  expect(selection()).toBe('Second');
});

test('recording an alternative transfers only conflicts after confirmation and restores the fixed arrow', async () => {
  const service = new Fixture();
  const value = {
    nextItem: [
      [{ key: 'j', modifiers: [] }],
      [
        { key: 'g', modifiers: [] },
        { key: 'j', modifiers: [] },
      ],
    ],
  };
  service.readMotion = () =>
    json({
      namespace: 'ui',
      records: [
        {
          namespace: 'ui',
          key: 'shortcuts',
          value,
          revision: 1,
          updatedAtMs: 0,
        },
      ],
    });
  const response = deferred<Response>();
  service.saveAppearance = () => response.promise;

  await mount(service);
  await act(async () => service.menu?.());
  await click('Keyboard');
  const label = (label: string, root: ParentNode = host) =>
    root.querySelector<HTMLButtonElement>(
      'button[aria-label="' + label + '"]',
    )!;
  const editNext = label('Edit Next item');
  await act(async () => editNext.click());
  await tick();
  const recorder = () => host.querySelector('[role="dialog"]')!;
  await act(async () =>
    label('Remove alternative 2: G then J', recorder()).click(),
  );
  expect(document.activeElement).toBe(
    label('Remove alternative 1: J', recorder()),
  );
  expect(
    service.calls.filter((call) => call.url.pathname.endsWith('/shortcuts')),
  ).toHaveLength(0);
  let capture = label('Record step 1 of alternative 1: J', recorder());
  capture.focus();
  await press('e', capture);
  await click('Save');
  expect(recorder().textContent).toContain('Done:');
  await click('Cancel');
  capture = label('Record step 1 of alternative 1: E', recorder());
  expect(capture).not.toBeNull();
  await click('Save');
  await click('Use here');
  expect(editNext.textContent).toBe('J or G then J or Down arrow');
  const write = service.calls.find((call) =>
    call.url.pathname.endsWith('/shortcuts'),
  )!;
  const updated = { nextItem: [[{ key: 'e', modifiers: [] }]], done: [] };
  expect(JSON.parse(String(write.init.body))).toEqual({ value: updated });
  await act(async () =>
    response.resolve(
      json({
        namespace: 'ui',
        key: 'shortcuts',
        value: updated,
        revision: 2,
        updatedAtMs: 0,
      }),
    ),
  );
  expect(editNext.textContent).toBe('E or Down arrow');
  expect(label('Edit Done').textContent).toBe('Not assigned');
  await click('Back to app');
  await send(service, caught(2));
  act(() => list().focus());
  await press('j');
  expect(selection()).toBeUndefined();
  await press('e');
  expect(selection()).toBe('First');
  await press('ArrowDown');
  expect(selection()).toBe('Second');
});

test('native commands stay clickable when unassigned and hints change only after a confirmed logical binding', async () => {
  const service = new Fixture();
  const updateHints = vi.fn(async () => {});
  service.native.updateShortcutHints = updateHints;
  const config = (value: object, revision = 1) => ({
    namespace: 'ui',
    key: 'shortcuts',
    value,
    revision,
    updatedAtMs: 0,
  });
  service.readMotion = () =>
    json({
      namespace: 'ui',
      records: [config({ settings: [], shortcuts: [] })],
    });
  const reply = deferred<Response>();
  service.saveAppearance = () => reply.promise;
  await mount(service);
  await send(service, caught(1));
  act(() => list().focus());
  await press('?');
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(updateHints).toHaveBeenLastCalledWith({ settings: '', shortcuts: '' });
  await act(async () => service.shortcutMenu?.());
  await tick();
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  await press('Escape', document.activeElement as HTMLElement);
  await tick();
  await act(async () => service.menu?.());
  await click('Keyboard');
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('button[aria-label="Edit Settings"]')!
      .click(),
  );
  await click('Add alternative');
  const capture = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Record step 1 of alternative 1"]',
  )!;
  act(() => {
    capture.focus();
    capture.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Dead',
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(host.textContent).toContain('Option combinations aren’t supported');
  act(() =>
    capture.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '!',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(capture.getAttribute('aria-label')).toContain('Exclamation mark');
  await click('Save');
  expect(updateHints).toHaveBeenLastCalledWith({ settings: '', shortcuts: '' });
  await act(async () =>
    reply.resolve(
      json(
        config({ settings: [[{ key: '!', modifiers: [] }]], shortcuts: [] }, 2),
      ),
    ),
  );
  expect(updateHints).toHaveBeenLastCalledWith({
    settings: '!',
    shortcuts: '',
  });
  await click('Back to app');
  act(() => {
    list().focus();
    list().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: ',',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(settingsPage()).toBeNull();
  act(() =>
    list().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: '!',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(document.activeElement?.textContent).toBe('Settings › Profile');
});

test('Topics keeps explanations during Slack reconnect and handles Escape inside Settings first', async () => {
  const fixture = createSettingsFixture();
  const writes: string[] = [];
  const source = slackSource();
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(String(input)).pathname;
    if (init?.method && init.method !== 'GET') writes.push(path);
    return path === '/v1/sources'
      ? Promise.resolve(json({ sources: [source] }))
      : fixture.fetch(input, init);
  };
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <App initialViewId="scratch" native={fixture.native} fetch={fetch} />,
    ),
  );
  await tick();
  await chooseMore('App settings');
  expect(document.activeElement?.textContent).toBe('Settings › Profile');
  expect(button('Profile').getAttribute('aria-current')).toBe('page');
  await click('Launch');
  const explanation = 'Model judgment · Tenant rollout decision';
  const mapping = 'Mapped Slack channel';
  expect(settingsPage().textContent).toContain(explanation);
  expect(settingsPage().textContent).toContain(mapping);

  source.health.live = { status: 'behind', reason: 'Mac woke' };
  source.health.accessCheckPending = true;
  await tick(30_000);
  expect(toolbarButton('Problems')).toBeDefined();
  expect(settingsPage().textContent).toContain(explanation);
  expect(settingsPage().textContent).toContain(mapping);

  await click('Archive');
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  await press('Escape', document.activeElement as HTMLElement);
  await tick(25);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(settingsPage().textContent).toContain(explanation);
  expect(document.activeElement).toBe(button('Archive'));
  expect(writes).toEqual(['/v1/sources/slack/client-open']);
  await press('Escape', button('Archive'));
  expect(settingsPage()).toBeNull();
  expect(document.activeElement).toBe(toolbarButton('More'));
});

test('held startup shows the Terminal check command in the window and Settings without starting the service', async () => {
  const service = new Fixture();
  service.native.backgroundStatus = async () => 'maintenance-hold';
  const check = 'tools/reingestion/installed.sh check';
  await mount(service);
  expect(host.textContent).toContain(
    'Background service paused for app replacement',
  );
  expect(host.textContent).toContain(check);
  expect(button('Open Background Service Settings')).toBeUndefined();
  await act(async () => service.menu?.());
  await act(async () => button('Background Service').click());
  expect(settingsPage().textContent).toContain(check);
  expect(host.textContent).not.toContain('start-after-replacement');
  expect(button('Copy start command')).toBeUndefined();
  expect(service.start).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
});

test('preparation refusal shows ordered offline commands and Retry only checks status', async () => {
  const service = new Fixture();
  const status = vi.fn(async () => 'preparation-required' as const);
  service.native.backgroundStatus = status;
  await mount(service);
  expect(host.textContent).toContain('Database preparation required');
  await act(async () => button('Open Background Service Settings').click());
  const text = settingsPage().textContent ?? '';
  const prefix =
    '"/Applications/Accomplice.app/Contents/MacOS/accomplice-mac" background-service ';
  const stop = text.indexOf(prefix + 'stop-for-replacement');
  const prepare = text.indexOf(prefix + 'prepare-browse-routing');
  const start = text.indexOf(prefix + 'start-after-replacement');
  expect(stop).toBeGreaterThanOrEqual(0);
  expect(prepare).toBeGreaterThan(stop);
  expect(start).toBeGreaterThan(prepare);
  const checks = status.mock.calls.length;
  await act(async () => button('Retry status check').click());
  expect(status.mock.calls.length).toBeGreaterThan(checks);
  expect(service.start).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
});

test('approval keeps the Login Items action ahead of the offline Settings action', async () => {
  const service = new Fixture();
  service.native.backgroundStatus = async () => 'approval-required';
  const open = vi.fn(async () => {});
  service.native.openLoginItems = open;
  await mount(service);
  const approval = button('Open Login Items');
  const settings = button('Open Background Service Settings');
  expect(
    approval.compareDocumentPosition(settings) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await act(async () => approval.click());
  expect(open).toHaveBeenCalledOnce();
  await act(async () => settings.click());
  expect(settingsPage().textContent).toContain('Settings › Background Service');
});

test('Cancel is the safe initial removal choice and successful removal requires explicit setup', async () => {
  const service = new Fixture();
  let removed = false;
  service.native.backgroundStatus = async () =>
    removed ? 'removed' : 'enabled';
  const remove = vi.fn(async () => {
    removed = true;
  });
  const setup = vi.fn(async () => {
    removed = false;
  });
  service.native.removeBackgroundService = remove;
  service.native.setupBackgroundService = setup;
  await mount(service);
  await act(async () => service.menu?.());
  await act(async () => button('Background Service').click());
  await act(async () => button('Remove background service').click());
  expect(document.activeElement?.textContent).toBe('Cancel');
  await act(async () => button('Cancel').click());
  expect(remove).not.toHaveBeenCalled();
  await act(async () => button('Remove background service').click());
  await act(async () => {
    const dialog = document.querySelector('[role="dialog"]')!;
    Array.from(dialog.querySelectorAll('button'))
      .find((node) => node.textContent === 'Remove background service')!
      .click();
  });
  await tick();
  expect(remove).toHaveBeenCalledOnce();
  expect(button('Set up background service')).toBeDefined();
  expect(setup).not.toHaveBeenCalled();
  await act(async () => button('Set up background service').click());
  expect(setup).toHaveBeenCalledOnce();
});

test('client_open_joins_background_sync_without_waiting', async () => {
  const service = new Fixture();
  const reply = deferred<Response>();
  const identities: string[] = [];
  const fetch = service.fetch;
  service.fetch = async (input, init) => {
    if (new URL(String(input)).pathname === '/v1/sources/slack/client-open') {
      identities.push(new Headers(init?.headers).get('idempotency-key')!);
      if (identities.length === 1) return reply.promise;
      return new Response(null, { status: 204 });
    }
    return fetch(input, init);
  };
  await mount(service);
  await send(service, caught(1));
  expect(count()?.textContent).toBe('3 total');
  expect(identities).toHaveLength(1);
  await act(async () => {
    reply.resolve(failure(503, 'storage_unavailable'));
  });
  await tick();
  expect(identities).toEqual([identities[0], identities[0]]);
  act(() => window.dispatchEvent(new Event('focus')));
  await tick(15_000);
  expect(identities).toHaveLength(2);
});

test('sources_sync_now_shows_coverage_separately', async () => {
  const service = new Fixture(),
    source = slackSource();
  source.health.live = { status: 'behind', reason: 'Fixture gap' };
  source.health.reconciliation = sampleSlackReconciliation;
  let presses = 0;
  service.sources = (url) =>
    url.pathname.endsWith('/sync')
      ? Response.json(
          { outcome: presses++ ? 'joined' : 'queued' },
          { status: 202 },
        )
      : json({ sources: [source] });
  await mount(service);
  await send(service, caught(1));
  act(() => toolbarButton('Problems').click());
  await click('Open Sources');
  await tick();
  expect(settingsPage().textContent).toContain('Last accepted event:');
  expect(settingsPage().textContent).toContain('Last checked:');
  expect(settingsPage().textContent).toContain(
    'Still looking for conversations',
  );
  const sync = button('Sync now');
  act(() => sync.focus());
  await click('Sync now');
  expect(settingsPage().textContent).toContain('Slack sync queued');
  expect(document.activeElement).toBe(sync);
  await tick(10_000);
  expect(presses).toBe(1);
  await click('Sync now');
  expect(settingsPage().textContent).toContain('Joined the current Slack sync');
});

test('list and triage distinguish every wire body state and preserve message metadata', async () => {
  const { native, fetch } = createSettingsFixture();
  const open = vi.fn<(url: string) => Promise<void>>(async () => {});
  let previewReads = 0;
  const messages = [
    {
      id: 'one',
      at: 1,
      author: 'Alex',
      text: 'Never show this',
      resolvedMarkdown: '**Resolved** [guide](https://example.test/guide)',
    },
    {
      id: 'two',
      at: 2,
      author: 'Bea',
      text: 'Do not show this either',
      resolvedMarkdown: '',
    },
    {
      id: 'three',
      at: 3,
      author: 'Cory',
      text: 'Message not shown in this preview.',
      resolvedMarkdown: null,
    },
    {
      id: 'four',
      at: 4,
      author: 'Dev',
      text: 'Unexpected private fallback',
      resolvedMarkdown: null,
    },
    {
      id: 'five',
      at: 5,
      author: 'Eli',
      text: '**Literal**\naccomplice://places/opaque https://example.test/',
    },
    {
      id: 'six',
      at: 6,
      author: 'Fran',
      text: 'Message unavailable.',
      resolvedMarkdown: null,
    },
  ];
  const transport: typeof fetch = async (input, init) => {
    const response = await fetch(input, init);
    if (!new URL(String(input)).pathname.endsWith('/preview') || !response.ok)
      return response;
    previewReads++;
    return json({
      ...(await response.json()),
      messages: messages.map((message) => ({
        ...message,
        authorKey: null,
        placeKey: null,
        originalUrl: null,
      })),
    });
  };
  const opener = { ...native, openMarkdownLink: open };
  root = createRoot(host);
  await act(async () =>
    root!.render(<App native={opener} fetch={transport} />),
  );
  await tick();
  act(() => list().focus());
  await tick();
  function assertMessages(container: Element) {
    const slots = [...container.querySelectorAll('.ac-ui-timeline-message')];
    expect(
      slots.map(
        (slot) => slot.querySelector('.ac-ui-timeline-author')?.textContent,
      ),
    ).toEqual(['Alex', 'Bea', 'Cory', 'Dev', 'Eli', 'Fran']);
    expect(slots.map((slot) => slot.querySelector('time')?.dateTime)).toEqual(
      messages.map((m) => new Date(m.at).toISOString()),
    );
    expect(
      slots.map(
        (slot) => slot.querySelector('.ac-ui-timeline-body')?.textContent,
      ),
    ).toEqual([
      'Resolved guide',
      '',
      'Message not shown in this preview.',
      'Message unavailable.',
      '**Literal**\nreference https://example.test/',
      'Message unavailable.',
    ]);
    expect(
      slots[0]?.querySelector('.ac-ui-markdown-body strong'),
    ).not.toBeNull();
    expect(
      container.querySelectorAll('.ac-ui-timeline-message a'),
    ).toHaveLength(1);
  }
  assertMessages(preview()!);
  const beforeSettings = previewReads;
  const anchor = preview()!.querySelector('#message-one');
  await chooseMore('App settings');
  await click('Appearance');
  await chooseOption('Time format', '24-hour');
  expect(combo('Time format').textContent).toBe('24-hour');
  await click('Back to app');
  expect(previewReads).toBe(beforeSettings);
  expect(preview()!.querySelector('#message-one')).toBe(anchor);
  expect(anchor?.querySelector('.ac-ui-timeline-full')?.textContent).toMatch(
    /^\d{2}:\d{2}$/,
  );
  act(() => list().focus());
  await press('t', document.activeElement as HTMLElement);
  await tick();
  const triage = host.querySelector('[aria-label="Triage item"]')!;
  assertMessages(triage);
  await act(async () => triage.querySelector('a')!.click());
  expect(open).toHaveBeenCalledExactlyOnceWith('https://example.test/guide');
});

test.each(['global', 'item'] as const)(
  'a %s preview purge hides content immediately and waits to refetch',
  exercisePreviewPurge,
);

async function exercisePreviewPurge(mode: 'global' | 'item') {
  const service = new Fixture();
  const cache = createClientCache();
  const nativeReply = deferred<void>();
  const url = 'https://example.test/release';
  const open = vi.fn<(url: string) => Promise<void>>(() => nativeReply.promise);
  service.native.openMarkdownLink = open;
  const openPlace = vi.fn<(url: string) => Promise<void>>(async () => {});
  const openOriginal = vi.fn<(url: string) => Promise<void>>(async () => {});
  const placeUrl = 'https://app.slack.com/archives/CPRIVATE';
  const originalUrl = placeUrl + '/p1234567890123';
  service.native.openSource = openOriginal;
  service.native.openSourcePlace = openPlace;
  const viewId = 'local-all';
  const first = {
    ...row('r-' + 'a'.repeat(43), 0, 'Release conversation'),
    itemRef: { kind: 'conversation', id: 'r-' + 'a'.repeat(43) },
  };
  const second = {
    ...row('r-' + 'b'.repeat(43), 1, 'Other conversation'),
    itemRef: { kind: 'conversation', id: 'r-' + 'b'.repeat(43) },
  };
  const invalidate = (position: number, purge = true) =>
    mode === 'global'
      ? { type: 'preview-content-invalidated' as const, position }
      : {
          type: 'preview-invalidated' as const,
          itemRef: first.itemRef,
          position,
          ...(purge ? { purge: true as const } : {}),
        };
  const checkpoint = (position: number) =>
    marker.parse(
      btoa(JSON.stringify([1, 'test-database', position])).replace(/=+$/, ''),
    );
  const pending = deferred<Response>();
  const data = (at: number, resolvedMarkdown: string) =>
    json({
      marker: checkpoint(at),
      itemRef: first.itemRef,
      title: 'Current preview',
      place: null,
      pins: [],
      places:
        at === 1
          ? [
              {
                key: 'private',
                name: '#private',
                sourceKind: 'slack',
                openable: true,
                openUrl: placeUrl,
              },
            ]
          : [],
      messages: [
        {
          id: 'one',
          text: 'Plain backup',
          at: 1,
          author: 'Alex',
          authorKey: null,
          placeKey: at === 1 ? 'private' : null,
          originalUrl: at === 1 ? originalUrl : null,
          resolvedMarkdown,
        },
      ],
      asks: null,
      attention: null,
      links: [],
    });
  const reads: (AbortSignal | null | undefined)[] = [];
  const defaultFetch = service.fetch;
  service.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/views/' + viewId + '/snapshot')
      return json({
        ...snapshot(mode === 'global' ? [first] : [first, second]),
        viewId,
        marker: checkpoint(1),
      });
    if (path === '/v1/items/' + first.itemRef.id + '/preview') {
      reads.push(init?.signal);
      if (reads.length === 1)
        return data(
          1,
          `Ask [@Private Mira](accomplice://accounts/private) about [Release handbook](${url}) in [#private](accomplice://places/private).`,
        );
      if (reads.length === 2) return pending.promise;
      return data(4, 'Ask @someone in #channel');
    }
    return defaultFetch(input, init);
  };
  parseMarkdownBody.mockClear();
  await mount(service, true, cache, viewId);
  await send(service, caught(1, checkpoint(1)));
  const rowCount = mode === 'global' ? 1 : 2;
  expect(options()).toHaveLength(rowCount);
  await act(async () => (options()[0] as HTMLElement).click());
  expect(parseMarkdownBody).toHaveBeenCalledTimes(1);
  expect(preview()?.textContent).toContain('@Private Mira');
  if (mode === 'item')
    await send(service, {
      type: 'preview-invalidated',
      itemRef: second.itemRef,
      position: 2,
      purge: true,
    });
  await send(service, caught(2, checkpoint(2)));
  expect(reads).toHaveLength(1);
  expect(parseMarkdownBody).toHaveBeenCalledTimes(1);

  const link = preview()!.querySelector<HTMLAnchorElement>(
    '[aria-label^="Release handbook"]',
  )!;
  const place = preview()!.querySelector<HTMLAnchorElement>(
    '.ac-ui-timeline-place a',
  )!;
  const original = preview()!.querySelector<HTMLAnchorElement>(
    '.ac-ui-timeline-clock a',
  )!;
  const placeMention = [
    ...preview()!.querySelectorAll<HTMLButtonElement>(
      'button.ac-ui-markdown-mention',
    ),
  ].find((mention) => mention.textContent === '#private')!;
  expect(link.ariaLabel).toBe(`Release handbook — ${url}`);
  await act(async () => link.click());
  expect(open).toHaveBeenCalledExactlyOnceWith(url);
  await act(async () => {
    place.click();
    original.click();
    placeMention.click();
  });
  expect(openPlace.mock.calls).toEqual([[placeUrl], [placeUrl]]);
  expect(openOriginal).toHaveBeenCalledExactlyOnceWith(originalUrl);
  await act(async () => link.focus());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toBe(url);

  // Query cache subscribers run during the engine's write, before React
  // commits. Exercise the still-connected old trigger in that interval.
  let raced = false;
  const unsubscribe = cache.getQueryCache().subscribe(({ query }) => {
    const state = query.state.data as ViewState | undefined;
    const barrier =
      mode === 'global'
        ? state?.previewContentAt
        : state?.previewPurges?.get(itemKey(first.itemRef));
    if (raced || barrier !== 3) return;
    raced = true;
    expect(link.isConnected).toBe(true);
    expect(
      link.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      ),
    ).toBe(false);
    place.click();
    original.click();
    placeMention.click();
  });
  try {
    await send(service, invalidate(3));
  } finally {
    unsubscribe();
  }
  expect(raced).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
  expect(openPlace).toHaveBeenCalledTimes(2);
  expect(openOriginal).toHaveBeenCalledTimes(1);
  expect(link.isConnected).toBe(false);
  expect(
    document.querySelector(
      '[aria-label^="Release handbook"], [role="tooltip"]',
    ),
  ).toBeNull();
  expect(host.innerHTML).not.toContain(url);
  expect(host.innerHTML).not.toContain(placeUrl);
  expect(host.textContent).not.toMatch(/Release handbook|Private Mira/);
  expect(options()).toHaveLength(rowCount);
  await act(async () =>
    nativeReply.reject(new Error('synthetic launcher error')),
  );
  expect(host.textContent).not.toContain('Could not open link.');

  await send(service, caught(3, checkpoint(3)));
  expect(reads).toHaveLength(2);
  await send(service, invalidate(4));
  expect(reads[1]?.aborted).toBe(true);
  await act(async () =>
    pending.resolve(
      data(3, '[Stale private channel](accomplice://places/private)'),
    ),
  );
  expect(host.textContent).not.toContain('Stale private channel');
  expect(reads).toHaveLength(2);
  await send(service, caught(4, checkpoint(4)));
  expect(preview()?.textContent).toContain('Ask @someone in #channel');
  expect(reads).toHaveLength(3);
  await send(service, invalidate(4));
  expect(reads).toHaveLength(3);
  expect(options()).toHaveLength(rowCount);
  if (mode === 'item') {
    const message = preview()!.querySelector('#message-one');
    await send(service, invalidate(5, false));
    await send(service, caught(5, checkpoint(5)));
    expect(preview()!.querySelector('#message-one')).toBe(message);
    expect(reads).toHaveLength(4);
  }
}
