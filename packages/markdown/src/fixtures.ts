import type { ReferenceTarget } from './references.js';
import type { MarkdownWriteInput } from './write.js';

const gfmBody = [
  '3. [x] **Ready**',
  '   - [ ] Nested ~~later~~',
  '4. Next',
  '',
  '> A quote  ',
  '> with a break and <https://example.org/quote>.',
  '',
  '| Left | Right |',
  '| :--- | ---: |',
  '| a\\|b | [notes][shared] |',
  '',
  '[shared]: https://example.org/notes "Notes"',
].join('\n');

const literalText =
  '[notes](https://example.org /reader@example.org and <accomplice://accounts/42>';
const literalDraft: MarkdownWriteInput = {
  kind: 'draft',
  trustedReferences: [],
  tree: {
    type: 'root',
    children: [
      { type: 'paragraph', children: [{ type: 'text', value: literalText }] },
    ],
  },
};

export const markdownFixtures = {
  gfm: {
    body: gfmBody,
    text: 'Ready Nested later Next A quote with a break and https://example.org/quote. Left Right a|b notes',
    blocks: ['list', 'blockquote', 'table', 'definition'],
  },
  autolinks: {
    body: 'https://example.org www.example.org reader@example.org See:www.example.org /reader@example.org prefixhttps://example.org',
    destinations: [
      'https://example.org',
      'http://www.example.org',
      'mailto:reader@example.org',
      'http://www.example.org',
      'mailto:reader@example.org',
    ],
  },
  escapedAutolinks: {
    body: 'www\\.example.org reader\\@example.org /bad&#64;example.org &#104;ttps://example.org /good@example.org',
    destinations: ['mailto:good@example.org'],
    text: 'www.example.org reader@example.org /bad@example.org https://example.org /good@example.org',
  },
  literal: { input: literalDraft, text: literalText },
  references: {
    evidence: [
      { kind: 'account', id: '42' },
      { kind: 'place', id: '87' },
      { kind: 'conversation', id: 'conversation-A' },
      { kind: 'participant', id: 'd943b17a-9a62-4570-a623-b18f765b0ea3' },
      {
        kind: 'workspace-emoji',
        workspace: 'workspace-a',
        shortcode: 'party-parrot',
      },
      {
        kind: 'workspace-emoji',
        workspace: 'workspace-b',
        shortcode: 'party-parrot',
      },
    ] satisfies readonly ReferenceTarget[],
    destinations: [
      'accomplice://accounts/42',
      'accomplice://places/87',
      'accomplice://conversations/conversation-A',
      'accomplice://participants/d943b17a-9a62-4570-a623-b18f765b0ea3',
      'accomplice://emoji/workspace-a/party-parrot',
      'accomplice://emoji/workspace-b/party-parrot',
    ],
  },
  stored: {
    kind: 'stored-normalized',
    body: '<accomplice://accounts/42> ![:party-parrot:](accomplice://emoji/workspace-a/party-parrot) \\<accomplice://places/87>',
  } satisfies MarkdownWriteInput,
  localDefinitions: [
    {
      kind: 'stored-normalized',
      body: '[local][SAME   ID] ![diagram][same id] [attribution]\n\n[same id]: https://example.org/one\n[SAME ID]: https://example.org/ignored',
    },
    {
      kind: 'stored-normalized',
      body: '[local][same id] [unresolved][SAME ID 2]\n\n[same id]: https://example.org/two',
    },
  ] satisfies readonly MarkdownWriteInput[],
} as const;
