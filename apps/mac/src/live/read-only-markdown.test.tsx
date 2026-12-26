// @vitest-environment jsdom
import { act, Profiler, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import destinations from './markdown-destinations.test-fixture.json' with { type: 'json' };
import {
  classifyDestination,
  displayBodyBytes,
  parseDisplayBody,
  projectDisplayBody,
} from '@accomplice/markdown';
import { OverlayScope } from '@accomplice/ui';
import { ReadOnlyMarkdown } from './read-only-markdown.js';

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
});

function render(children: ReactNode) {
  act(() => root.render(<OverlayScope target={host}>{children}</OverlayScope>));
}

const reader = (markdown: string) =>
  ({ kind: 'reader-projection', markdown }) as const;

test('keeps documents independent and preserves the mixed GFM dialect and literal code', () => {
  render(
    <>
      <ReadOnlyMarkdown
        openExternal={vi.fn()}
        source={reader(
          [
            '# Small heading',
            '',
            '> first  ',
            '> next',
            '',
            '3. numbered',
            '',
            '- [x] Finished ~~old~~',
            '  - [ ] Check later',
            '',
            '- [x] Loose task',
            '',
            '  Its second paragraph.',
            '',
            'Plain 🎉 :party_parrot: and `🎉 :party_parrot: accomplice://accounts/opaque`.',
            '',
            '| Step | State |',
            '| --- | --- |',
            '| Ship | Ready |',
            '',
            'Escaped reader\\@example.test and https\\://example.test; follow https://example.test/allowed.',
            '',
            '[Local][shared]',
            '',
            '[shared]: https://example.test/first',
            '',
            '```txt',
            '  code :literal:',
            '  accomplice://places/private',
          ].join('\n'),
        )}
      />
      <ReadOnlyMarkdown
        source={reader('Normal **next** and [undefined][shared].')}
      />
    </>,
  );
  expect(host.querySelector('h1, [role="heading"]')).toBeNull();
  expect(host.querySelector('blockquote br')).not.toBeNull();
  expect(host.querySelector('ol')?.start).toBe(3);
  expect(host.querySelector('del')?.textContent).toBe('old');
  expect(host.querySelector('th')?.scope).toBe('col');
  expect(
    [...host.querySelectorAll('.ac-ui-markdown-emoji')].map(
      (emoji) => emoji.textContent,
    ),
  ).toEqual(['🎉', ':party_parrot:']);
  expect(host.querySelector('p code')?.textContent).toBe(
    '🎉 :party_parrot: reference',
  );
  expect(host.querySelector('pre')?.textContent).toBe(
    '  code :literal:\n  reference\n',
  );
  const tasks = [...host.querySelectorAll<HTMLInputElement>('input')];
  expect(
    tasks.map((task) => [
      task.checked,
      task.disabled,
      task.tabIndex,
      task.ariaLabel?.trim(),
    ]),
  ).toEqual([
    [true, true, -1, 'Finished old'],
    [false, true, -1, 'Check later'],
    [true, true, -1, 'Loose task'],
  ]);
  expect(tasks[1]?.closest('.ac-ui-markdown-task-done')).toBeNull();
  expect(host.textContent).toContain(
    'reader@example.test and https://example.test',
  );
  expect(
    [...host.querySelectorAll('a')].map((link) => link.getAttribute('href')),
  ).toEqual(['https://example.test/allowed', 'https://example.test/first']);
  expect(host.querySelectorAll('.ac-ui-markdown-body')[1]?.textContent).toBe(
    'Normal next and [undefined][shared].',
  );
});

test('only marks standalone shortcodes and keeps standard emoji detection', () => {
  const markdown =
    '12:30:45 14:07:52 aa:11:bb:22 env:prod:eu _name:no: :no:_name ' +
    '::no:: é:no: :no:٢. :shipit: (:shipit:) :+1: Done :shipit:. 👍🏽🇨🇦1️⃣';
  render(<ReadOnlyMarkdown source={reader(markdown)} />);
  const paragraph = host.querySelector('p')!;
  expect(paragraph.textContent).toBe(markdown);
  expect(
    [...paragraph.querySelectorAll('.ac-ui-markdown-emoji')].map(
      (emoji) => emoji.textContent,
    ),
  ).toEqual([':shipit:', ':shipit:', ':+1:', ':shipit:', '👍🏽', '🇨🇦', '1️⃣']);
});

test('strikes only task wording while preserving whitespace in tight and loose lists', () => {
  render(
    <>
      <ReadOnlyMarkdown
        source={reader('- [x] **Finished** :shipit:\n  - [ ] Check later')}
      />
      <ReadOnlyMarkdown
        source={reader('- [x] Loose task\n\n  Its second paragraph.')}
      />
    </>,
  );
  const wording = [...host.querySelectorAll('.ac-ui-markdown-task-done')];
  expect(wording.map((span) => span.textContent)).toEqual([
    'Finished :shipit:',
    'Loose task',
    'Its second paragraph.',
  ]);
  expect(wording[0]?.previousSibling?.textContent).toBe(' ');
  expect(wording[0]?.nextSibling?.textContent).toBe('\n');
  expect(wording[1]?.previousSibling?.textContent).toBe(' ');
  expect(wording[0]?.querySelector('strong')?.textContent).toBe('Finished');
});

test('maps exact decoded destinations, safe images and both kinds of internal source', () => {
  const open = vi.fn();
  const mention = vi.fn();
  const projected =
    '[Mira](accomplice://accounts/mira) [#studio](accomplice://places/studio)';
  render(
    <>
      <ReadOnlyMarkdown
        source={reader(
          [
            projected,
            '[Private Talk](accomplice://conversations/opaque)',
            '[Indirect][id]',
            '[Malformed](accomplice://accounts/not%2Fcanonical)',
            '',
            '[id]: accomplice://accounts/opaque',
            '',
            '[Open guide](https://example.test/?a=1&amp;b=2 "not the destination")',
            '[Control](<https://example.test/a&#9;b> "no title")',
            '[No](https://@example.test/) [No](javascript:alert(1))',
            '[Ordinary](https://example.test/) and ![Insecure](http://example.test/photo)',
            '[![Same](https://example.test/same)](https://example.test/same)',
            '[![Different](https://example.test/image)](https://example.test/outer)',
            '![](/private) ![:rocket:](accomplice://emoji/x)',
            '<img src="/private"><video src="/media"></video>',
          ].join('\n'),
        )}
        openExternal={open}
      />
      <ReadOnlyMarkdown source={reader(projected)} openMention={mention} />
      <ReadOnlyMarkdown
        source={{ kind: 'display-text', markdown: projected }}
        openMention={mention}
      />
    </>,
  );
  expect(
    host.querySelector('a a, video, img, source, [src], [title]'),
  ).toBeNull();
  expect(host.innerHTML).not.toMatch(
    /accomplice:|not the destination|Private Talk|Indirect|Malformed/,
  );
  const hrefs = [...host.querySelectorAll('a')].map((a) =>
    a.getAttribute('href'),
  );
  expect(hrefs).toEqual([
    'https://example.test/?a=1&b=2',
    'https://example.test/',
    'https://example.test/same',
    'https://example.test/image',
    'https://example.test/outer',
  ]);
  const anchors = host.querySelectorAll('a');
  expect(anchors[0]?.ariaLabel).toBe(
    'Open guide — https://example.test/?a=1&b=2',
  );
  act(() => anchors[0]?.focus());
  expect(open).not.toHaveBeenCalled();
  act(() => anchors[0]?.click());
  expect(open).toHaveBeenCalledExactlyOnceWith('https://example.test/?a=1&b=2');
  expect(host.querySelectorAll('span.ac-ui-markdown-mention')).toHaveLength(2);
  expect(
    [...host.querySelectorAll('.ac-ui-markdown-body')].at(-1)?.textContent,
  ).toBe('@someone #channel');
  act(() => host.querySelector('button')?.click());
  expect(mention).toHaveBeenCalledExactlyOnceWith(
    {
      kind: 'account',
      id: 'mira',
    },
    host.querySelector('button'),
  );
  render(
    <ReadOnlyMarkdown
      source={{ kind: 'display-text', markdown: projected }}
      openMention={mention}
    />,
  );
  expect(host.querySelector('button')).toBeNull();
  expect(host.textContent).toBe('@someone #channel');
});

test('uses the same destination acceptance matrix as the native opener', () => {
  for (const [url, accepted] of destinations as [string, boolean][]) {
    expect(classifyDestination(url, 'link').kind === 'external', url).toBe(
      accepted,
    );
  }
});

test('exposes only safe rendered blocks and keeps the inline slot phrasing-only', () => {
  const wrap = vi.fn((_block, content: ReactNode) => content);
  const open = vi.fn();
  render(
    <>
      <ReadOnlyMarkdown
        source={reader(
          '![Sketch](https://example.test/diagram)\n\n~~~\nfile\n~~~\n\n| Name |\n| --- |\n| Note |',
        )}
        renderBlock={wrap}
      />
      <ReadOnlyMarkdown
        source={reader('**Inline** [link](https://example.test/)')}
        layout="inline"
        openExternal={open}
        renderBlock={wrap}
      />
      <ReadOnlyMarkdown
        source={{
          kind: 'display-text',
          markdown:
            '# Title\n\n[Private](accomplice://accounts/opaque)\n\n~~~\n  sample\n~~~',
        }}
        layout="inline"
        openExternal={open}
        renderBlock={wrap}
      />
      <ReadOnlyMarkdown
        source={reader('')}
        layout="inline"
        renderBlock={wrap}
      />
    </>,
  );
  expect(wrap.mock.calls.map(([block]) => block)).toEqual([
    { kind: 'image', ordinal: 0 },
    { kind: 'code', ordinal: 1 },
    { kind: 'table', ordinal: 2 },
  ]);
  const inline = host.querySelectorAll('.ac-ui-markdown-inline');
  expect(inline).toHaveLength(2);
  expect(inline[0]?.querySelector('strong')?.textContent).toBe('Inline');
  expect(inline[0]?.querySelector('p')).toBeNull();
  expect(inline[1]?.children).toHaveLength(0);
  expect(inline[1]?.textContent).toBe('Title @someone sample');
});

test.each([
  ['top-level fence', 'Earlier paragraph.\n\n```txt\n', ''],
  ['quote fence', 'Earlier paragraph.\n\n> ```txt\n> ', ''],
  ['list fence', 'Earlier paragraph.\n\n- ```txt\n  ', ''],
  ['table', 'Earlier paragraph.\n\n| Head |\n| --- |\n| ', ' |'],
  ['marker only', '```txt\n', ''],
])(
  'renders the projected byte cut inside a %s as a final independent paragraph',
  (_name, lead, end) => {
    const bytes = new TextEncoder().encode(lead + 'é🧪'.repeat(5000) + end);
    let boundary = displayBodyBytes;
    while ((bytes[boundary]! & 0xc0) === 0x80) boundary--;
    const prefix = new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.slice(0, boundary),
    );
    const output = projectDisplayBody(parseDisplayBody(prefix, true));
    let result = output.next();
    while (!result.done) result = output.next();
    render(
      <>
        <ReadOnlyMarkdown source={reader(result.value.markdown)} />
        <ReadOnlyMarkdown source={reader('Normal **next**.')} />
      </>,
    );
    const [first, next] = [...host.querySelectorAll('.ac-ui-markdown-body')];
    expect(first?.lastElementChild?.tagName).toBe('P');
    expect(first?.lastElementChild?.textContent).toBe('Message shortened.');
    if (_name === 'marker only')
      expect(first?.textContent).toBe('Message shortened.');
    expect(next?.querySelector('strong')?.textContent).toBe('next');
  },
);

test('contains one rendering error and retries only when its body changes', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  function Broken(): ReactNode {
    throw new Error('synthetic failure');
  }
  const renderBlock = () => <Broken />;
  const show = (body: string) =>
    render(
      <>
        <ReadOnlyMarkdown source={reader(body)} renderBlock={renderBlock} />
        <ReadOnlyMarkdown source={reader('The **neighbor**.')} />
      </>,
    );
  try {
    show('~~~\nDo not expose\n~~~');
    expect(host.textContent).toBe('Message unavailable.The neighbor.');
    show('Now **recovered**.');
    expect(host.textContent).toBe('Now recovered.The neighbor.');
  } finally {
    error.mockRestore();
  }
});

test('parses 240 mounted bodies once and measures unrelated and one-body commits', () => {
  const commits: number[] = [];
  const wall: number[] = [];
  const show = (revision: number, edit?: number) => {
    const started = performance.now();
    render(
      <Profiler
        id="preview"
        onRender={(_id, _phase, actual) => commits.push(actual)}
      >
        <div data-revision={revision}>
          {Array.from({ length: 240 }, (_, index) => (
            <ReadOnlyMarkdown
              key={index}
              source={reader(
                index === edit ? 'Changed **body**.' : 'Some **wording**.',
              )}
              openExternal={() => {}}
            />
          ))}
        </div>
      </Profiler>,
    );
    wall.push(performance.now() - started);
  };
  show(1);
  expect(parse).toHaveBeenCalledTimes(240);
  show(2);
  expect(parse).toHaveBeenCalledTimes(240);
  show(3, 42);
  expect(parse).toHaveBeenCalledTimes(241);
  console.info(
    '240-message Markdown preview (mount / unrelated / one-body edit, ms)',
    { wall, commits },
  );
});

test('local emoji slots have exact wording, never split a permitted link, and leave code and generic images alone', () => {
  const shortcode = ':shipit:';
  const marker = '![:shipit:](accomplice://emoji/shipit-id)';
  const source = reader(
    [
      '# Heading ' + marker,
      '',
      '- Item ' + marker,
      '',
      '| Picture | Text |',
      '| --- | --- |',
      '| ' + marker + ' | ready |',
      '',
      '[' + marker + '](https://example.test/release)',
      '',
      '`' + marker + '`',
      '',
      '![Generic](https://example.test/photo)',
      '',
      marker,
    ].join('\n'),
  );
  const openExternal = vi.fn();
  const renderState = (slot: import('@accomplice/ui').EmojiSlot) =>
    render(
      <ReadOnlyMarkdown
        source={source}
        openExternal={openExternal}
        emoji={(id, label) =>
          id === 'shipit-id' && label === shortcode ? slot : undefined
        }
      />,
    );

  renderState({ status: 'pending' });
  const boxes = [
    ...host.querySelectorAll<HTMLElement>('[data-emoji-shortcode]'),
  ];
  expect(boxes).toHaveLength(5);
  expect(host.querySelectorAll('img')).toHaveLength(0);
  for (const box of boxes) {
    expect(box.getAttribute('aria-label')).toBe(shortcode);
    expect(box.getAttribute('role')).toBe('img');
    expect(box.textContent).toBe(shortcode);
  }
  const link = host.querySelector<HTMLAnchorElement>(
    'a[href="https://example.test/release"]',
  )!;
  expect(link.getAttribute('aria-label')).toContain(shortcode);
  act(() => link.click());
  expect(openExternal).toHaveBeenCalledWith('https://example.test/release');

  renderState({
    status: 'ready',
    original: 'blob:original',
    still: 'blob:still',
  });
  expect(host.querySelectorAll('img[alt=":shipit:"]')).toHaveLength(10);
  expect(host.querySelectorAll('[data-box]')).toHaveLength(5);
  expect(host.querySelector('code')?.textContent).toContain('reference');
  expect(
    host.querySelector<HTMLAnchorElement>(
      'a[href="https://example.test/release"]',
    ),
  ).toBe(link);

  renderState({ status: 'text' });
  expect(host.querySelectorAll('img,[data-box]')).toHaveLength(0);
  expect(boxes.every((element) => element.textContent === shortcode)).toBe(
    true,
  );
});
