// @vitest-environment jsdom
import { act, Profiler, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  marker,
  type ItemPreview,
  type PreviewPlace,
} from '@accomplice/contract';
import { createClient } from '@accomplice/sdk';
import {
  ConversationTimeline,
  OverlayScope,
  nextTimelineDay,
  timelineFormat,
  timelineRows,
  type TimelinePreferences,
} from '@accomplice/ui';
import { State } from '../connection/state.js';
import { OpenConversation } from './conversation-header.js';
import {
  LiveConversationTimeline,
  TimelineHues,
  type TimelineEnvironment,
} from './conversation-timeline.js';

const parse = vi.hoisted(() => vi.fn());
vi.mock('@accomplice/markdown', async (load) => {
  const actual = await load<typeof import('@accomplice/markdown')>();
  return {
    ...actual,
    contentRemarkPlugins: () => [
      ...actual.contentRemarkPlugins(),
      () => () => {
        parse();
      },
    ],
  };
});

const preferences: TimelinePreferences = {
  locale: 'en-US',
  timeZone: 'America/Los_Angeles',
  showAvatar: true,
  showRelativeDate: true,
  showCalendarDate: true,
  hourCycle: 'h12',
  centerPlace: false,
  alwaysShowFollowUpTime: false,
};
const accountId = '3d20c91d-8374-4150-acdc-1af3179ab888';
const original = 'https://app.slack.com/archives/CSAMPLE/p1234567890';
const placeUrl = 'https://app.slack.com/archives/CSAMPLE';
const place = {
  key: 'sample',
  name: '#sample',
  sourceKind: 'slack',
  openable: true,
  openUrl: placeUrl,
};
const github = {
  key: 'repo',
  name: 'Review',
  sourceKind: 'github',
  openable: false,
  openUrl: null,
};
const placeMap = new Map<string, PreviewPlace>([
  [place.key, place],
  [github.key, github],
]);
const instant = Date.parse('2026-03-08T09:55:00Z');
const message = (
  id: string,
  at = instant,
): ItemPreview['messages'][number] => ({
  id,
  at,
  author: 'Ari',
  authorKey: accountId,
  placeKey: place.key,
  originalUrl: original,
  text: 'Sample',
  resolvedMarkdown: '**Sample**',
});
const preview = (messages: ItemPreview['messages']): ItemPreview => ({
  title: 'Sample',
  itemRef: { kind: 'conversation', id: 'sample-conversation' },
  marker: marker.parse('fixture'),
  pins: [],
  places: [place, github],
  place: null,
  asks: null,
  attention: null,
  links: [],
  messages,
});
function environment(
  fetch: typeof globalThis.fetch = vi.fn(async () => Response.json({})),
) {
  const profile = new State({ epoch: 1, live: true, failed: false });
  const make = (): TimelineEnvironment => ({
    preferences,
    hues,
    profile: {
      epoch: profile.get().epoch,
      held: !profile.get().live,
      read: profile.get,
      subscribe: profile.subscribe,
      retry: undefined,
    },
    sources: { slack: { original: openOriginal, place: openPlace } },
  });
  const openOriginal = vi.fn<(url: string) => Promise<void>>(async () => {});
  const openPlace = vi.fn<(url: string) => Promise<void>>(async () => {});
  const hues = new TimelineHues();
  const session = {
    id: 1,
    client: createClient({
      baseUrl: 'http://127.0.0.1:43120',
      secret: 'invented',
      fetch,
    }),
  };
  return { profile, make, openOriginal, openPlace, hues, session };
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  parse.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const render = (child: ReactNode) =>
  act(() => root.render(<OverlayScope target={host}>{child}</OverlayScope>));

test('keeps wire order through ties and returns, grouping by exact keys and elapsed time', () => {
  const messages = [
    message('z'),
    { ...message('a', instant + 10 * 60_000), author: 'Renamed' },
    {
      ...message('equal-name', instant + 11 * 60_000),
      author: 'Renamed',
      authorKey: 'other',
    },
    { ...message('github', instant + 11 * 60_000), placeKey: 'repo' },
    message('back', instant + 11 * 60_000),
    message('exact-gap', instant + 41 * 60_000),
    { ...message('unknown-place'), placeKey: null },
    { ...message('still-unknown'), placeKey: null },
    { ...message('unknown-author'), authorKey: null },
    { ...message('unprojected'), resolvedMarkdown: null },
    message('prior', Date.parse('2026-03-09T06:58:00Z')),
    message('midnight', Date.parse('2026-03-09T07:01:00Z')),
  ];
  const format = timelineFormat(preferences);
  const rows = timelineRows(
    messages.map((message) => ({
      ...message,
      shown: message.resolvedMarkdown !== null,
      body: message.text,
    })),
    placeMap,
    format.date,
  );
  expect(rows.map(({ message }) => message.id)).toEqual(
    messages.map(({ id }) => id),
  );
  expect(
    rows.filter(({ followUp }) => followUp).map(({ message }) => message.id),
  ).toEqual(['a']);
  expect(
    rows
      .filter(({ placeChange }) => placeChange)
      .map(({ place }) => place?.key),
  ).toEqual(['sample', 'repo', 'sample', undefined, 'sample']);
  expect(rows.at(-1)).toMatchObject({
    dateChange: true,
    placeChange: false,
    date: '2026-03-09',
  });
  const adjacentGaps = [0, 25, 50, 49].map((minutes, i) => ({
    ...message(`gap-${i}`, instant + minutes * 60_000),
    shown: true,
    body: 'Sample',
  }));
  expect(
    timelineRows(adjacentGaps, placeMap, format.date).map(
      ({ followUp }) => followUp,
    ),
  ).toEqual([false, true, true, false]);
  expect(format.clock(instant)).toEqual({ full: '1:55 AM', short: '1:55' });
  expect(format.clock(instant + 10 * 60_000)).toEqual({
    full: '3:05 AM',
    short: '3:05',
  });
  const h23 = timelineFormat({ ...preferences, hourCycle: 'h23' });
  expect(h23.clock(instant)).toEqual({ full: '01:55', short: '01:55' });
  const system = timelineFormat({
    ...preferences,
    locale: 'en-GB',
    hourCycle: undefined,
  });
  expect(system.clock(instant)).toEqual({ full: '01:55', short: '01:55' });
  const springForward = Date.parse('2026-03-08T08:00:00Z');
  expect(nextTimelineDay(springForward, format.date) - springForward).toBe(
    23 * 60 * 60_000,
  );
});

test('refreshes the local date and year at midnight in place and on resume', () => {
  vi.useFakeTimers();
  const boundary = Date.parse('2027-01-01T08:00:00Z');
  vi.setSystemTime(boundary - 50);
  const body = message('year', boundary - 60_000);
  const messages = [{ ...body, shown: true, body: body.text }];
  render(
    <ConversationTimeline
      messages={messages}
      places={placeMap}
      preferences={preferences}
    />,
  );
  const date = host.querySelector('.ac-ui-timeline-date time')!;
  const anchor = host.querySelector('#message-year');
  expect(date.textContent).toBe('Today · Dec 31');
  expect(date.getAttribute('datetime')).toBe('2026-12-31');
  act(() => vi.advanceTimersByTime(50));
  expect(date.textContent).toBe('Yesterday · Dec 31, 2026');
  expect(host.querySelector('#message-year')).toBe(anchor);
  vi.setSystemTime(boundary - 60_000);
  act(() => window.dispatchEvent(new Event('focus')));
  expect(date.textContent).toBe('Today · Dec 31');
  render(
    <ConversationTimeline
      messages={messages}
      places={placeMap}
      preferences={{ ...preferences, showCalendarDate: false }}
    />,
  );
  expect(date.textContent).toBe('Today');
  render(
    <ConversationTimeline
      messages={messages}
      places={placeMap}
      preferences={{ ...preferences, showRelativeDate: false }}
    />,
  );
  expect(date.textContent).toBe('Thu, Dec 31');
});

test('keeps hue assignments across additions and renames, using every slot before cycling', () => {
  const hues = new TimelineHues();
  expect(hues.slot('room', 'later')).toBe(0);
  expect(hues.slot('room', 'earlier')).toBe(1);
  for (let i = 2; i < 13; i++)
    expect(hues.slot('room', `account-${i}`)).toBe(i);
  expect(hues.slot('room', 'fourteenth')).toBe(0);
  expect(hues.slot('room', 'earlier')).toBe(1);
  hues.retire('room', 7);
  expect(hues.slot('room', 'earlier')).toBe(0);
  hues.retire('room', 7);
  expect(hues.slot('room', 'later')).toBe(1);
});

test('dispatches only admitted controls, aborts invalidated people and drops late results', async () => {
  let deliver!: (value: Response) => void;
  const read = vi.fn<typeof globalThis.fetch>(
    () =>
      new Promise((resolve) => {
        deliver = resolve;
      }),
  );
  const fixture = environment(read);
  const value = preview([
    {
      ...message('first'),
      resolvedMarkdown: `Ask [@Ari](accomplice://accounts/${accountId}) in [#sample](accomplice://places/sample).`,
    },
  ]);
  let live = true;
  function show() {
    render(
      <LiveConversationTimeline
        preview={value}
        timeline={fixture.make()}
        session={fixture.session}
        conversationKey="room"
        withdrawnAt={undefined}
        admittedProfileEpoch={1}
        isCurrent={() => live}
        failed={vi.fn()}
      />,
    );
  }
  show();
  const author = host.querySelector<HTMLButtonElement>(
    '.ac-ui-timeline-person',
  )!;
  const account = host.querySelector<HTMLButtonElement>(
    'button.ac-ui-markdown-mention',
  )!;
  const mention = host.querySelectorAll<HTMLButtonElement>(
    'button.ac-ui-markdown-mention',
  )[1]!;
  const clock = host.querySelector<HTMLAnchorElement>(
    '.ac-ui-timeline-clock a',
  )!;
  const placeRule = host.querySelector<HTMLAnchorElement>(
    '.ac-ui-timeline-place a',
  )!;
  expect(read).not.toHaveBeenCalled();
  act(() => {
    mention.click();
    placeRule.click();
    clock.click();
  });
  expect(fixture.openPlace.mock.calls).toEqual([[placeUrl], [placeUrl]]);
  expect(fixture.openOriginal).toHaveBeenCalledExactlyOnceWith(original);
  act(() => author.click());
  expect(read).toHaveBeenCalledTimes(1);
  expect(String(read.mock.calls[0]?.[0])).toContain(
    `/v1/accounts/${accountId}/participant`,
  );
  const signal = read.mock.calls[0]?.[1]?.signal;
  expect(signal?.aborted).toBe(false);
  act(() => {
    fixture.profile.set({ epoch: 2, live: true, failed: false });
    account.click();
  });
  expect(signal?.aborted).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () =>
    deliver(
      Response.json({
        name: 'Late result',
        kind: 'person',
        accounts: [
          { id: accountId, sourceId: 'slack', name: 'Ari', handle: null },
        ],
      }),
    ),
  );
  expect(host.textContent).not.toContain('Late result');
  expect(host.querySelector('[role=dialog]')).toBeNull();
  live = false;
  act(() => {
    author.click();
    account.click();
    mention.click();
    placeRule.click();
    clock.click();
  });
  expect(read).toHaveBeenCalledTimes(1);
  expect(fixture.openPlace).toHaveBeenCalledTimes(2);
  expect(fixture.openOriginal).toHaveBeenCalledTimes(1);
  show();
  expect(host.querySelector('.ac-ui-timeline-person')).toBeNull();
  expect(account.isConnected).toBe(false);
  render(null);
  expect(host.querySelector('a[href], [role=dialog]')).toBeNull();
});

test('an account mention and byline share an uncached inspector with dismissal focus', async () => {
  const read = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({
        name: 'Ari Sample',
        kind: 'person',
        accounts: [
          { id: accountId, sourceId: 'slack', name: 'Ari', handle: null },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json(
        { error: { code: 'not_found', message: 'Not found' } },
        { status: 404 },
      ),
    );
  const fixture = environment(read);
  render(
    <LiveConversationTimeline
      preview={preview([
        {
          ...message('detail'),
          resolvedMarkdown: `[Ari](accomplice://accounts/${accountId})`,
        },
      ])}
      timeline={fixture.make()}
      session={fixture.session}
      conversationKey="room"
      withdrawnAt={undefined}
      admittedProfileEpoch={1}
      isCurrent={() => true}
      failed={vi.fn()}
    />,
  );
  const mention = host.querySelector<HTMLButtonElement>(
    '.ac-ui-markdown-mention',
  )!;
  const author = host.querySelector<HTMLButtonElement>(
    '.ac-ui-timeline-person',
  )!;
  await act(async () => mention.click());
  const inspector = host.querySelector('[role=dialog]')!;
  expect(inspector.textContent).toContain('Ari Sample');
  expect(inspector.querySelector('a, img')).toBeNull();
  const close = inspector.querySelector('button')!;
  await act(async () => close.click());
  expect(host.querySelector('[role=dialog]')).toBeNull();
  expect(document.activeElement).toBe(mention);
  await act(async () => author.click());
  expect(read).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role=dialog]')).toBeNull();
  expect(host.textContent).not.toContain('Ari Sample');
  expect(document.activeElement).toBe(author);
});

test('measures 300 real timeline bodies, preserving anchors and parsing only changed text', () => {
  const fixture = environment();
  const messages = Array.from({ length: 300 }, (_, i) => ({
    ...message(
      'sample-' + i,
      instant + Math.floor(i / 100) * 86_400_000 + i * 200_000,
    ),
    authorKey: 'account-' + (i % 7),
    placeKey: i % 100 < 60 ? place.key : github.key,
    resolvedMarkdown: `**Sample ${i}**\n\n- [x] Checked\n- [ ] Pending\n\n> Quote with \`code\` and :star:`,
  }));
  const measures: unknown[] = [];
  let count = 0,
    renderMs = 0,
    commitAt = 0;
  function update(value: ItemPreview, narrow: boolean) {
    const started = performance.now();
    render(
      <Profiler
        id="timeline"
        onRender={(_id, _phase, actual, _base, _start, commit) => {
          renderMs = actual;
          commitAt = commit;
        }}
      >
        <LiveConversationTimeline
          preview={value}
          timeline={{
            ...fixture.make(),
            preferences: {
              ...preferences,
              showAvatar: !narrow,
              hourCycle: narrow ? 'h23' : 'h12',
            },
          }}
          session={fixture.session}
          conversationKey="room"
          withdrawnAt={undefined}
          admittedProfileEpoch={1}
          isCurrent={() => true}
          failed={vi.fn()}
        />
      </Profiler>,
    );
    measures.push({
      parses: parse.mock.calls.length - count,
      renderMs,
      commitAtMs: commitAt - started,
      throughCommitMs: performance.now() - started,
    });
    count = parse.mock.calls.length;
  }
  update(preview(messages), false);
  const anchor = host.querySelector('#message-sample-5');
  update(preview(messages), true);
  expect(host.querySelector('#message-sample-5')).toBe(anchor);
  update(
    preview(
      messages.map((body, index) =>
        index === 5 ? { ...body, resolvedMarkdown: 'Edited.' } : body,
      ),
    ),
    true,
  );
  expect(host.querySelector('#message-sample-5')).toBe(anchor);
  expect(measures).toEqual(
    [300, 0, 1].map((parses) => expect.objectContaining({ parses })),
  );
  if (process.env['ACCOMPLICE_MEASURE_PREVIEW'])
    console.log({ timeline: measures });
});

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

test.each(['refused', 'request failed', 'decode rejected'] as const)(
  'restores the exact shortcode and holds the first visible message when artwork is %s',
  async (outcome) => {
    const reply = deferred<Response>();
    const decoded = deferred<void>();
    const decode = vi.fn(() => decoded.promise);
    const revoke = vi.fn();
    const NativeURL = URL;
    vi.stubGlobal(
      'URL',
      Object.assign(class extends NativeURL {}, {
        createObjectURL: () => 'blob:fixture',
        revokeObjectURL: revoke,
      }),
    );
    vi.stubGlobal(
      'Image',
      class {
        src = '';
        decode = decode;
        removeAttribute() {
          this.src = '';
        }
      },
    );
    const fetch = vi.fn(() => reply.promise);
    const fixture = environment(fetch);
    const shortcode = ':shipit:';
    const value: ItemPreview = {
      ...preview([
        {
          ...message('above'),
          resolvedMarkdown: '![:shipit:](accomplice://emoji/e)',
          text: shortcode,
        },
        message('reading', instant + 1000),
      ]),
      emoji: [
        {
          messageId: 'above',
          emojiId: 'e',
          version: 1,
          shortcode,
          encodedBytes: 1,
          animated: false,
        },
      ],
    };
    render(
      <div data-preview-scrollport>
        <OpenConversation
          scope="room"
          marker={value.marker}
          memory={{ current: undefined }}
          title={value.title}
          above={[]}
          details={[]}
          actions={null}
          artwork={{
            preview: value,
            session: fixture.session,
            view: 'local-all',
            allowed: true,
            current: () => true,
          }}
        >
          {(emoji) => (
            <LiveConversationTimeline
              preview={value}
              emoji={emoji}
              timeline={fixture.make()}
              session={fixture.session}
              conversationKey="room"
              withdrawnAt={undefined}
              admittedProfileEpoch={1}
              isCurrent={() => true}
              failed={vi.fn()}
            />
          )}
        </OpenConversation>
      </div>,
    );
    const port = host.querySelector<HTMLElement>('[data-preview-scrollport]')!;
    const dock = host.querySelector<HTMLElement>('[data-conversation-dock]')!;
    const above = host.querySelector<HTMLElement>('#message-above')!;
    const anchor = host.querySelector<HTMLElement>('#message-reading')!;
    const slot = () => above.querySelector('[data-emoji-shortcode]')!;
    const pending = () => slot().hasAttribute('data-box');
    // jsdom has no layout: simulate the preceding row wrapping to a second
    // line when the slot becomes text, in a preview with its title docked.
    const precedingHeight = () => (pending() ? 80 : 100);
    Object.defineProperty(port, 'clientHeight', { value: 100 });
    port.getBoundingClientRect = () => new DOMRect(0, 10, 100, 100);
    const inFlowTitle = () => new DOMRect(0, 10 - port.scrollTop, 100, 20);
    dock.getBoundingClientRect = () =>
      dock.dataset.compact ? new DOMRect(0, 10, 100, 20) : inFlowTitle();
    dock.nextElementSibling!.getBoundingClientRect = inFlowTitle;
    above.getBoundingClientRect = () =>
      new DOMRect(0, 30 - port.scrollTop, 100, precedingHeight());
    anchor.getBoundingClientRect = () =>
      new DOMRect(0, 30 + precedingHeight() - port.scrollTop, 100, 50);
    act(() => {
      port.scrollTop = 90;
      port.dispatchEvent(new Event('scroll'));
    });
    const offset = () =>
      anchor.getBoundingClientRect().top - dock.getBoundingClientRect().bottom;
    expect(dock.dataset.compact).toBe('true');
    expect(offset()).toBe(-10);
    expect(pending()).toBe(true);
    expect(slot().getAttribute('aria-label')).toBe(shortcode);
    expect(slot().querySelector('[aria-hidden="true"]')?.textContent).toBe(
      shortcode,
    );
    expect(slot().querySelector('img')).toBeNull();

    await act(async () => {
      if (outcome === 'refused') reply.resolve(Response.json({ pictures: [] }));
      else if (outcome === 'request failed')
        reply.reject(new Error('Network failure'));
      else
        reply.resolve(
          Response.json({
            pictures: [
              {
                messageId: 'above',
                emojiId: 'e',
                version: 1,
                mediaType: 'image/gif',
                originalBase64: 'YQ==',
              },
            ],
          }),
        );
    });
    if (outcome === 'decode rejected') {
      expect(decode).toHaveBeenCalledOnce();
      expect(pending()).toBe(true);
      await act(async () => decoded.reject(new Error('Invalid image')));
      expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:fixture');
    } else {
      expect(decode).not.toHaveBeenCalled();
    }
    expect(fetch).toHaveBeenCalledOnce();
    expect(pending()).toBe(false);
    expect(slot().textContent).toBe(shortcode);
    expect(slot().querySelector('[aria-hidden="true"], img')).toBeNull();
    expect(slot().getAttribute('role')).toBeNull();
    expect(port.scrollTop).toBe(110);
    expect(offset()).toBe(-10);
  },
);
