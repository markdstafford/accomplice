import { expect, test, vi } from 'vitest';
import {
  collectReferenceCandidates,
  extractPlainText,
  validateGeneratedMarkdown,
} from '@accomplice/markdown';
import { slackMessage } from '../read.js';
import {
  translateSlackMessage,
  type SlackTranslationContext,
} from './index.js';
import {
  botFixture,
  cardFixture,
  mediaFixture,
  partialFixture,
  richFixture,
} from '../../test/fixtures/translation.js';

const context = {
  sourceId: 'source-1',
  workspaceId: 'TTEAM',
  placeId: 'CMAIN',
  resolveEmoji: () => undefined,
  resolveIdentity: (kind, id) =>
    kind === 'account' && id === 'U12'
      ? 'account_12'
      : kind === 'place' && id === 'C12'
        ? 'place_12'
        : undefined,
} satisfies SlackTranslationContext;

function translate(
  message: Record<string, unknown>,
  ctx: SlackTranslationContext = context,
) {
  const result = translateSlackMessage(
    slackMessage.parse({ ts: '123.000001', ...message }),
    ctx,
  );
  const targets = result.evidence.occurrences.flatMap((item) =>
    'target' in item && item.target ? [item.target] : [],
  );
  const validated = validateGeneratedMarkdown(result.body, {
    kind: 'body',
    allowedReferences: targets,
  });
  expect(validated, result.body).toMatchObject({ ok: true });
  if (!validated.ok) throw new Error('Expected valid generated Markdown');
  expect(
    collectReferenceCandidates(validated.tree).map((item) => item.target),
  ).toEqual(targets);
  return {
    ...result,
    tree: validated.tree,
    wording: extractPlainText(result.body),
  };
}

test('rich content wins once and preserves structure, nesting, code and native paths', () => {
  const resolveIdentity = vi.fn(context.resolveIdentity);
  const { body, tree, evidence, wording } = translate(richFixture, {
    ...context,
    resolveIdentity,
  });
  expect(evidence.representation).toBe('blocks');
  expect(evidence.occurrences).toEqual([
    {
      kind: 'account',
      nativeId: 'U12',
      path: ['blocks', 0, 'elements', 0, 'elements', 1, 'user_id'],
      target: { kind: 'account', id: 'account_12' },
    },
    {
      kind: 'place',
      nativeId: 'C12',
      path: ['blocks', 0, 'elements', 0, 'elements', 3, 'channel_id'],
      target: { kind: 'place', id: 'place_12' },
    },
  ]);
  expect(resolveIdentity.mock.calls).toEqual([
    ['account', 'U12'],
    ['place', 'C12'],
  ]);
  expect(wording).not.toMatch(/duplicate/i);
  expect(tree.children.map((node) => node.type)).toEqual([
    'paragraph',
    'blockquote',
    'list',
    'code',
  ]);
  expect(tree.children[0]).toMatchObject({
    children: [
      { type: 'strong', children: [{ value: 'Hello' }] },
      { value: ' ' },
      { type: 'link' },
      { value: ' in ' },
      { type: 'link' },
    ],
  });
  expect(tree.children[1]).toMatchObject({
    children: [
      {
        children: [
          { type: 'emphasis' },
          { type: 'break' },
          { value: 'line two' },
        ],
      },
    ],
  });
  expect(tree.children[2]).toMatchObject({
    ordered: false,
    children: [
      {
        checked: null,
        children: [
          { children: [{ value: '[x] not a task' }] },
          {
            type: 'list',
            ordered: true,
            start: 4,
            children: [
              { children: [{ children: [{ type: 'delete' }] }] },
              { children: [{ children: [{ value: 'second' }] }] },
            ],
          },
        ],
      },
      { children: [{ children: [{ value: 'back out' }] }] },
    ],
  });
  expect(tree.children[3]).toMatchObject({
    value: ' <@U12>\n\x60\x60\x60\n  indent ',
  });
  expect(body).toContain('\x60\x60\x60\x60\n');
});

test('top-level authored bot blocks keep text objects and section fields in order', () => {
  const { tree, wording, evidence } = translate(botFixture);
  expect(wording).toBe(
    '_Deploy_ <@U12> Complete Field 1 Field 2 Footer <!here> Live @here',
  );
  expect(tree.children[0]).toMatchObject({
    type: 'heading',
    children: [{ type: 'text' }],
  });
  expect(tree.children[1]).toMatchObject({ children: [{ type: 'strong' }] });
  expect(tree.children[3]).toMatchObject({
    children: [{ value: 'Field ' }, { type: 'emphasis' }],
  });
  expect(evidence).toEqual({
    representation: 'blocks',
    occurrences: [],
    blocks: [],
  });
});

test('literal fallbacks stay in place without inferring table headings or references', () => {
  const resolveIdentity = vi.fn(context.resolveIdentity);
  const { wording, evidence } = translate(partialFixture, {
    ...context,
    resolveIdentity,
  });
  expect(wording).toBe(
    'Before Column 1: run 7 Column 3: pass Column 1: run 8@someone Column 2: two **literal** <@U12> next Unsupported Slack content Walkthrough See <#C12> After',
  );
  expect(evidence.blocks).toEqual([
    { path: ['blocks', 1], type: 'table', outcome: 'simplified' },
    { path: ['blocks', 2], type: 'markdown', outcome: 'simplified' },
    { path: ['blocks', 3], type: 'file', outcome: 'omitted' },
    { path: ['blocks', 4], type: 'video', outcome: 'simplified' },
  ]);
  expect(evidence.occurrences).toEqual([]);
  expect(resolveIdentity).not.toHaveBeenCalled();
  const fallback = translate({
    blocks: [partialFixture.blocks[3]],
    text: 'Real text',
  });
  expect(fallback.wording).toBe('Real text');
  expect(fallback.evidence).toEqual({
    representation: 'text',
    occurrences: [],
    blocks: [],
  });
});

test('mrkdwn recognizes real choices before decoding, with raw UTF-16 ranges', () => {
  const raw =
    '🙂 &amp; <@U12|@Priya> <#C12|#lab> <@U404> @Priya <https://example.test/profile|@Priya> \x60<@U12> &amp;\x60 <https://example.test/labels|<@U12>> &lt;@U12&gt; &amp;lt; <@U12';
  const resolveIdentity = vi.fn(context.resolveIdentity);
  const { evidence, tree, wording } = translate(
    { text: raw },
    { ...context, resolveIdentity },
  );
  expect(evidence.occurrences).toEqual([
    {
      kind: 'account',
      nativeId: 'U12',
      target: { kind: 'account', id: 'account_12' },
      path: ['text'],
      range: [9, 22],
    },
    {
      kind: 'place',
      nativeId: 'C12',
      target: { kind: 'place', id: 'place_12' },
      path: ['text'],
      range: [23, 34],
    },
    { kind: 'account', nativeId: 'U404', path: ['text'], range: [35, 42] },
  ]);
  expect(evidence.occurrences.map(({ range }) => raw.slice(...range!))).toEqual(
    ['<@U12|@Priya>', '<#C12|#lab>', '<@U404>'],
  );
  expect(resolveIdentity.mock.calls).toEqual([
    ['account', 'U12'],
    ['place', 'C12'],
    ['account', 'U404'],
  ]);
  expect(tree.children[0]).toMatchObject({
    children: expect.arrayContaining([
      expect.objectContaining({
        type: 'link',
        url: 'https://example.test/profile',
      }),
      expect.objectContaining({ type: 'inlineCode', value: '<@U12> &amp;' }),
      expect.objectContaining({
        type: 'link',
        url: 'https://example.test/labels',
        children: [expect.objectContaining({ value: '<@U12>' })],
      }),
    ]),
  });
  expect(wording).toBe(
    '🙂 & @someone #channel @someone @Priya @Priya <@U12> &amp; <@U12> <@U12> &lt; <@U12',
  );
  const invalid = translate(
    { blocks: richFixture.blocks },
    { ...context, resolveIdentity: () => 'bad/id' },
  );
  expect(invalid.wording).toContain('Hello @someone in #channel');
  expect(invalid.evidence.occurrences).toHaveLength(2);
  expect(
    invalid.evidence.occurrences.every((item) => !('target' in item)),
  ).toBe(true);
});

test('mrkdwn keeps formatting, intentional line breaks, quotes, and fenced examples literal', () => {
  const { tree, evidence } = translate({
    text: '*bold _with emphasis_* and ~strike~\r\nnext\n\n> quote\n> line two\noutside\n\x60\x60\x60\x60\n<@U12>\n\x60\x60\x60\n  literal \n\x60\x60\x60\x60\n>>> tail\nall quoted',
  });
  expect(tree.children.map((node) => node.type)).toEqual([
    'paragraph',
    'blockquote',
    'paragraph',
    'code',
    'blockquote',
  ]);
  expect(tree.children[0]).toMatchObject({
    children: [
      { type: 'strong', children: [{ value: 'bold ' }, { type: 'emphasis' }] },
      { value: ' and ' },
      { type: 'delete' },
      { type: 'break' },
      { value: 'next' },
    ],
  });
  expect(tree.children[1]).toMatchObject({
    children: [
      {
        children: [
          { value: 'quote' },
          { type: 'break' },
          { value: 'line two' },
        ],
      },
    ],
  });
  expect(tree.children[3]).toMatchObject({
    value: '<@U12>\n\x60\x60\x60\n  literal ',
  });
  expect(tree.children[4]).toMatchObject({
    children: [
      {
        children: [
          { value: 'tail' },
          { type: 'break' },
          { value: 'all quoted' },
        ],
      },
    ],
  });
  expect(evidence.occurrences).toEqual([]);
});

test('dates, broadcast and control labels stay readable; malformed and denied targets stay literal', () => {
  const { evidence, wording, tree } = translate({
    text: '<!date^1392734382^{date_short}^https://example.test|Feb 18> <!date^1392734382^{date}> <!unknown^id|<@U12>> <!unknown> <!everyone> <!subteam^S1> <javascript:bad|denied> <https://a:b@example.test|credentials> <accomplice://accounts/account_12> <b>HTML</b> [unfinished](https://example.test',
  });
  expect(evidence.occurrences).toEqual([]);
  expect(wording).toBe(
    'Feb 18 Date <@U12> <!unknown> @everyone @group denied credentials <accomplice://accounts/account_12> <b>HTML</b> [unfinished](https://example.test',
  );
  expect(tree.children[0]).toMatchObject({ children: [{ type: 'text' }] });
  const rich = translate({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              {
                type: 'date',
                timestamp: 1392734382,
                fallback: 'Since <@U12>',
                url: 'https://example.test',
              },
              { type: 'text', text: '\n' },
              { type: 'date', timestamp: 1392734382 },
            ],
          },
        ],
      },
    ],
  });
  expect(rich.wording).toBe('Since <@U12> Date');
  expect(rich.evidence.occurrences).toEqual([]);
});

function richEmoji(...elements: object[]) {
  return {
    type: 'rich_text',
    elements: [{ type: 'rich_text_section', elements }],
  };
}

test('keeps typed :not-an-emoji: as text beside a structured emoji', () => {
  const resolveEmoji = vi.fn<SlackTranslationContext['resolveEmoji']>(
    () => 'emoji-a',
  );
  const result = translate(
    {
      text: 'Unused fallback :unused:',
      blocks: [
        richEmoji(
          { type: 'text', text: ':not-an-emoji: :ShipIt: ' },
          { type: 'emoji', name: 'ShipIt' },
        ),
      ],
      attachments: [{ blocks: [richEmoji({ type: 'emoji', name: 'unfurl' })] }],
    },
    { ...context, resolveEmoji, place: { is_ext_shared: false } },
  );
  expect(result.body).toBe(
    ':not-an-emoji: :ShipIt: ![:ShipIt:](accomplice://emoji/emoji-a)',
  );
  expect(resolveEmoji).toHaveBeenCalledExactlyOnceWith({
    scope: 'workspace',
    workspaceId: 'TTEAM',
    shortcode: 'ShipIt',
  });
  expect(result.evidence.occurrences).toEqual([
    {
      kind: 'emoji',
      shortcode: 'ShipIt',
      target: { kind: 'emoji', id: 'emoji-a' },
      path: ['blocks', 0, 'elements', 0, 'elements', 1, 'name'],
    },
  ]);
});

test('leaves ambiguous mrkdwn shortcodes and code spans and blocks untouched', () => {
  const resolveEmoji = vi.fn(() => 'emoji-a');
  const local = { ...context, resolveEmoji, place: { is_ext_shared: false } };
  const code = String.fromCharCode(96);
  const fence = code.repeat(3);
  const topLevel = translate(
    {
      text:
        ':shipit: ' +
        code +
        ':shipit:' +
        code +
        '\n' +
        fence +
        '\n:shipit:\n' +
        fence,
    },
    local,
  );
  expect(topLevel.wording).toBe(':shipit: :shipit: :shipit:');
  expect(topLevel.tree.children[1]).toMatchObject({
    type: 'code',
    value: ':shipit:',
  });
  const scoped = translate(
    {
      blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: ':shipit:' } },
        { type: 'section', text: { type: 'plain_text', text: ':shipit:' } },
        richEmoji({ type: 'emoji', name: 'shipit', style: { code: true } }),
        {
          type: 'rich_text',
          elements: [
            {
              type: 'rich_text_preformatted',
              elements: [{ type: 'emoji', name: 'shipit' }],
            },
          ],
        },
      ],
    },
    local,
  );
  expect(scoped.wording).toBe(':shipit: :shipit: :shipit: :shipit:');
  expect(scoped.tree.children[2]).toMatchObject({
    children: [{ type: 'inlineCode', value: ':shipit:' }],
  });
  expect(scoped.tree.children[3]).toMatchObject({
    type: 'code',
    value: ':shipit:',
  });
  const card = translate(
    {
      attachments: [{ blocks: [richEmoji({ type: 'emoji', name: 'shipit' })] }],
    },
    local,
  );
  expect(card.evidence.representation).toBe('attachments');
  expect(card.wording).toBe(':shipit:');
  expect(resolveEmoji).not.toHaveBeenCalled();
});

test('preserves supplied Unicode and leaves unsupported tone shortcodes literal', () => {
  const resolveEmoji = vi.fn(() => 'emoji-a');
  const raw = {
    ts: '123.000001',
    blocks: [
      richEmoji(
        {
          type: 'emoji',
          name: 'technologist',
          unicode: '1f469-1f3fd-200d-1f4bb',
          skin_tone: 6,
        },
        { type: 'text', text: ' ' },
        { type: 'emoji', name: 'heart', unicode: '2764-fe0f', skin_tone: 3 },
        { type: 'text', text: ' ' },
        { type: 'emoji', name: 'wave::skin-tone-5', skin_tone: 4 },
        { type: 'text', text: ' ' },
        { type: 'emoji', name: 'wave', skin_tone: 3, unicode: 'not emoji' },
        { type: 'text', text: ' ' },
        { type: 'emoji', name: 'wave', skin_tone: '3' },
        { type: 'text', text: ' ' },
        { type: 'emoji', name: 'not a valid name' },
        { type: 'text', text: ' 👋🏿' },
      ),
    ],
  };
  const parsed = slackMessage.parse(raw);
  expect(parsed.blocks).toMatchObject([
    {
      elements: [
        {
          elements: [
            { skin_tone: 6 },
            {},
            { skin_tone: 3 },
            {},
            { skin_tone: 4 },
            {},
            { skin_tone: 3 },
            {},
            { skin_tone: null },
            {},
            expect.not.objectContaining({ skin_tone: expect.anything() }),
            {},
          ],
        },
      ],
    },
  ]);
  const { body } = translateSlackMessage(parsed, { ...context, resolveEmoji });
  expect(extractPlainText(body)).toBe(
    '👩🏽‍💻 ❤️ :wave::skin-tone-5: :wave::skin-tone-3: :wave: :not a valid name: 👋🏿',
  );
  expect(resolveEmoji).not.toHaveBeenCalled();
});

test('a selected rich table cell keeps its emoji but not preformatted evidence', () => {
  const resolveEmoji = vi.fn<SlackTranslationContext['resolveEmoji']>(
    () => 'emoji-place',
  );
  const result = translate(
    {
      blocks: [
        {
          type: 'table',
          rows: [
            [
              richEmoji({ type: 'emoji', name: 'shipit' }),
              {
                type: 'rich_text',
                elements: [
                  {
                    type: 'rich_text_preformatted',
                    elements: [{ type: 'emoji', name: 'shipit' }],
                  },
                ],
              },
            ],
          ],
        },
      ],
    },
    {
      ...context,
      resolveEmoji,
      workspaceId: null,
      place: { is_ext_shared: false },
    },
  );
  expect(result.wording).toBe('Column 1: :shipit: Column 2: :shipit:');
  expect(resolveEmoji).toHaveBeenCalledExactlyOnceWith({
    scope: 'place',
    shortcode: 'shipit',
  });
  expect(result.evidence.occurrences).toMatchObject([
    {
      path: ['blocks', 0, 'rows', 0, 0, 'elements', 0, 'elements', 0, 'name'],
      target: { kind: 'emoji', id: 'emoji-place' },
    },
  ]);
});

test('inline and already-linked files keep their positions without duplicate attachments', () => {
  const { evidence, wording, tree } = translate(mediaFixture, {
    ...context,
    messagePermalink: 'https://example.test/message',
  });
  expect(wording).toBe(
    'Before linked file Inline chart After Insecure screenshot same.pdf same.pdf Title only Another fallback',
  );
  expect(tree.children[1]).toMatchObject({
    children: [{ type: 'link', url: 'https://example.test/chart' }],
  });
  expect(tree.children[3]).toMatchObject({
    children: [{ type: 'text', value: 'Insecure screenshot' }],
  });
  expect(evidence.occurrences).toMatchObject([
    {
      kind: 'file',
      fileId: 'F6',
      path: ['blocks', 0, 'text', 'text'],
      destination: 'https://example.test/inline-doc',
      destinationKind: 'direct',
    },
    {
      kind: 'image',
      fileId: 'F1',
      path: ['blocks', 1, 'slack_file', 'id'],
      destination: 'https://example.test/chart',
      destinationKind: 'direct',
    },
    { kind: 'image', path: ['blocks', 3] },
    {
      kind: 'file',
      fileId: 'F2',
      path: ['files', 1],
      destination: 'https://example.test/report?a=1&b=2',
      destinationKind: 'direct',
    },
    {
      kind: 'file',
      fileId: 'F3',
      path: ['files', 2],
      destination: 'https://example.test/second',
      destinationKind: 'direct',
    },
    {
      kind: 'file',
      fileId: 'F5',
      path: ['files', 5],
      destination: 'https://example.test/message',
      destinationKind: 'containing-message',
    },
    {
      kind: 'file',
      path: ['files', 6],
      destination: 'https://example.test/message',
      destinationKind: 'containing-message',
    },
  ]);
  expect(evidence.occurrences[2]).not.toHaveProperty('destination');
  const fallback = translate(
    { files: [{ name: 'file.txt' }] },
    { ...context, messagePermalink: 'accomplice://places/place_12' },
  );
  expect(fallback.wording).toBe('file.txt');
  expect(fallback.evidence).toEqual({
    representation: 'empty',
    occurrences: [{ kind: 'file', path: ['files', 0] }],
    blocks: [],
  });
  const generic = translate({
    blocks: [
      { type: 'section', text: { type: 'plain_text', text: 'Check' } },
      { type: 'image', slack_file: { url: 'https://example.test/screenshot' } },
      { type: 'image' },
    ],
  });
  expect(generic.wording).toBe('Check Image Image');
  expect(generic.evidence.blocks).toEqual([
    { path: ['blocks', 2], type: 'image', outcome: 'omitted' },
  ]);
  expect(generic.tree.children[1]).toMatchObject({
    children: [{ type: 'link', url: 'https://example.test/screenshot' }],
  });
});

test('standalone cards keep readable quoted content, without tag evidence or duplicate copies', () => {
  const resolveIdentity = vi.fn(context.resolveIdentity);
  const { tree, wording, evidence } = translate(cardFixture, {
    ...context,
    resolveIdentity,
  });
  expect(resolveIdentity).not.toHaveBeenCalled();
  expect(wording).toBe(
    'Forwarded @Priya #channel @here @team <@U12> Details: #lab notes Literal <@U12> @someone Fallback @everyone @someone #lab https://example.test/destination',
  );
  expect(tree.children.map((node) => node.type)).toEqual([
    'blockquote',
    'blockquote',
    'blockquote',
  ]);
  expect(evidence).toMatchObject({
    representation: 'attachments',
    occurrences: [
      {
        kind: 'card',
        path: ['attachments', 0, 'title_link'],
        destination: 'https://example.test/original',
      },
      {
        kind: 'card',
        path: ['attachments', 0, 'blocks', 0, 'text', 'text'],
        destination: 'https://example.test/notes',
      },
      {
        kind: 'card',
        path: ['attachments', 4, 'original_url'],
        destination: 'https://example.test/destination',
      },
    ],
    blocks: [],
  });
  expect(
    translate({
      text: 'One actual message',
      attachments: cardFixture.attachments,
    }).wording,
  ).toBe('One actual message');
});

test('no readable source content produces valid empty Markdown and no evidence', () => {
  const { body, tree, evidence } = translate({
    blocks: [{ type: 'divider' }, { type: 'actions' }, { type: 'image' }],
    text: ' ',
    attachments: [
      { fallback: ' ', title_link: 'accomplice://accounts/account_12' },
    ],
  });
  expect(body).toBe('');
  expect(tree.children).toEqual([]);
  expect(evidence).toEqual({
    representation: 'empty',
    occurrences: [],
    blocks: [],
  });
});

test('split rich code runs and escaped angle examples round-trip without inventing targets', () => {
  const { tree, wording, evidence } = translate({
    blocks: [
      {
        type: 'rich_text',
        elements: [
          {
            type: 'rich_text_section',
            elements: [
              { type: 'text', text: 'a', style: { code: true } },
              { type: 'text', text: '<@U12>', style: { code: true } },
              { type: 'text', text: 'b', style: { code: true } },
              { type: 'text', text: '\n' },
              {
                type: 'text',
                text: 'bold\n\nnew paragraph',
                style: { bold: true },
              },
            ],
          },
        ],
      },
    ],
  });
  expect(wording).toBe('a<@U12>b bold new paragraph');
  expect(tree.children).toMatchObject([
    {
      children: [
        { type: 'inlineCode', value: 'a<@U12>b' },
        { type: 'break' },
        { type: 'strong' },
      ],
    },
    { children: [{ type: 'strong' }] },
  ]);
  expect(evidence.occurrences).toEqual([]);
  const escaped = translate({
    text: '&lt;https://example.test/destination&gt;\n \n*https://example.test/actual*',
  });
  expect(escaped.tree.children).toMatchObject([
    {
      children: [{ type: 'text', value: '<https://example.test/destination>' }],
    },
    {
      children: [
        {
          type: 'strong',
          children: [{ type: 'link', url: 'https://example.test/actual' }],
        },
      ],
    },
  ]);
});
