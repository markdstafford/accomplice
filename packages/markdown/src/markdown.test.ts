import {
  parseDisplayBody,
  projectDisplayBody,
  projectDisplayExcerpt,
} from './read-projection.js';
import type { Nodes, PhrasingContent, Root } from 'mdast';
import { gfmAutolinkLiteralFromMarkdown } from 'mdast-util-gfm-autolink-literal';
import { remark } from 'remark';
import { unified } from 'unified';
import { describe, expect, it, test, vi } from 'vitest';
import { markdownFixtures as fixtures } from './fixtures.js';
import {
  admitGeneratedMarkdown,
  encodeGeneratedExcerpt,
  referenceAddress,
  classifyDestination,
  collectReferenceCandidates,
  contentRemarkPlugins,
  createTrustedReference,
  extractPlainText,
  parseMarkdown,
  projectModelBody,
  quoteMarkdownBodies,
  referenceNode,
  validateGeneratedMarkdown,
  writeMarkdown,
  type MarkdownWriteInput,
  type ReferenceTarget,
  type TrustedReference,
} from './index.js';
import { internalImageFallback } from './destinations.js';
import { indexDefinitions, referenceKey, walk } from './tree.js';

function stored(body: string): MarkdownWriteInput {
  return { kind: 'stored-normalized', body };
}

function draft(
  children: PhrasingContent[],
  trustedReferences: readonly TrustedReference[] = [],
): MarkdownWriteInput {
  return {
    kind: 'draft',
    tree: { type: 'root', children: [{ type: 'paragraph', children }] },
    trustedReferences,
  };
}

function structure(node: Nodes) {
  return JSON.parse(
    JSON.stringify(node, (key, value: unknown) =>
      key === 'position' ? undefined : value,
    ),
  ) as unknown;
}

function ofType<T extends Nodes['type']>(
  tree: Nodes,
  type: T,
): Extract<Nodes, { type: T }>[] {
  const found: Extract<Nodes, { type: T }>[] = [];
  walk(tree, (node) => {
    if (node.type === type) found.push(node as Extract<Nodes, { type: T }>);
  });
  return found;
}

function urls(tree: Nodes): string[] {
  const found: string[] = [];
  walk(tree, (node) => {
    if (node.type === 'link' || node.type === 'image') found.push(node.url);
  });
  return found;
}

function tokenFor(target: ReferenceTarget): TrustedReference {
  const result = createTrustedReference(target, (candidate) =>
    fixtures.references.evidence.some(
      (item) => JSON.stringify(item) === JSON.stringify(candidate),
    ),
  );
  if (!result.ok) throw new Error(result.error.kind);
  return result.token;
}

describe('shared dialect', () => {
  it('shares the dialect with a fresh consumer processor', () => {
    const list = contentRemarkPlugins();
    expect(list).not.toBe(contentRemarkPlugins());
    expect(list[0]).not.toBe(contentRemarkPlugins()[0]);
    // A renderer can supply remark-parse through its own processor; parsing
    // directly through remark exercises the same extension registration.
    const consumer = remark().use(list);
    for (const body of [fixtures.gfm.body, fixtures.escapedAutolinks.body]) {
      expect(consumer.parse(body)).toEqual(parseMarkdown(body));
    }
    const edited = consumer.parse(fixtures.gfm.body);
    edited.children.splice(0);
    expect(consumer.parse(fixtures.gfm.body).children).toHaveLength(4);
  });

  it('parses GFM formatting and hard breaks', () => {
    const tree = parseMarkdown(fixtures.gfm.body);
    expect(tree.children.map((node) => node.type)).toEqual(fixtures.gfm.blocks);
    expect(
      ofType(tree, 'list').map((list) => [list.ordered, list.start]),
    ).toEqual([
      [true, 3],
      [false, null],
    ]);
    expect(ofType(tree, 'listItem').map((item) => item.checked)).toEqual([
      true,
      false,
      null,
    ]);
    expect(ofType(tree, 'table')[0]?.align).toEqual(['left', 'right']);
    expect(ofType(tree, 'tableCell')[2]).toMatchObject({
      children: [{ type: 'text', value: 'a|b' }],
    });
    expect(ofType(tree, 'delete')).toHaveLength(1);
    expect(ofType(parseMarkdown('~one~ ~~two~~'), 'delete')).toHaveLength(1);
    expect(ofType(tree, 'break')).toHaveLength(1);
    expect(urls(tree)).toEqual(['https://example.org/quote']);
    expect(ofType(tree, 'definition')[0]).toMatchObject({
      identifier: 'shared',
    });
  });

  it('preserves stock autolinks while keeping escaped matches literal', () => {
    const stock = gfmAutolinkLiteralFromMarkdown().transforms?.[0];
    expect(stock).toBeTypeOf('function');
    const processor = unified().use(contentRemarkPlugins()).freeze();
    const transforms = processor
      .data('fromMarkdownExtensions')
      ?.flat()
      .flatMap((ext) => ext.transforms ?? []);
    expect(transforms).toHaveLength(1);
    expect(transforms?.[0]).not.toBe(stock);
    expect(urls(parseMarkdown(fixtures.autolinks.body))).toEqual(
      fixtures.autolinks.destinations,
    );
    const escaped = parseMarkdown(fixtures.escapedAutolinks.body);
    expect(urls(escaped)).toEqual(fixtures.escapedAutolinks.destinations);
    expect(extractPlainText(fixtures.escapedAutolinks.body)).toBe(
      fixtures.escapedAutolinks.text,
    );
    expect(Object.getOwnPropertySymbols(ofType(escaped, 'text')[0]!)).toEqual(
      [],
    );

    const mixed =
      '- [x] &#x1F600;/reader&#64;example.org See:www.example.org /ok@example.org';
    expect(urls(parseMarkdown(mixed))).toEqual([
      'http://www.example.org',
      'mailto:ok@example.org',
    ]);
    expect(extractPlainText(mixed)).toBe(
      '😀/reader@example.org See:www.example.org /ok@example.org',
    );
    expect(
      urls(parseMarkdown('[See:www.example.org](https://example.org)')),
    ).toEqual(['https://example.org']);
    expect(
      urls(parseMarkdown('See:&#119;ww.example.org and See:www.example.org')),
    ).toEqual(['http://www.example.org']);
    expect(
      urls(
        parseMarkdown(
          '[quoted See:www.example.org][id]\n\n[id]: https://example.org',
        ),
      ),
    ).toEqual([]);
  });
});

describe('references, destinations, and generated text', () => {
  it('builds reference nodes from evidenced targets', () => {
    const tokens = fixtures.references.evidence.map(tokenFor);
    expect(
      tokens.map(
        (token, index) =>
          referenceNode(token, index >= 4 ? { alt: ':party-parrot:' } : {}).url,
      ),
    ).toEqual(fixtures.references.destinations);
    expect(referenceNode(tokens[0]!)).toMatchObject({
      type: 'link',
      children: [{ type: 'text', value: fixtures.references.destinations[0] }],
    });
    expect(referenceNode(tokens[1]!, { label: '**literal**' })).toMatchObject({
      children: [{ type: 'text', value: '**literal**' }],
    });
    expect(referenceNode(tokens[4]!, { alt: ':party-parrot:' })).toMatchObject({
      type: 'image',
      alt: ':party-parrot:',
    });
    expect(() => referenceNode(tokens[4]!, { label: '' })).toThrow(TypeError);
    expect(() => referenceNode({} as TrustedReference)).toThrow(TypeError);

    const evidence = vi.fn(() => false);
    expect(
      createTrustedReference({ kind: 'account', id: 'aB_1' }, evidence),
    ).toEqual({ ok: false, error: { kind: 'missing-reference-evidence' } });
    expect(evidence).toHaveBeenCalledExactlyOnceWith({
      kind: 'account',
      id: 'aB_1',
    });
    for (const id of [
      '',
      'a/b',
      'a?b',
      'a%20b',
      'a:b',
      'a@b',
      'a#b',
      'a\\b',
      'a\n',
    ]) {
      expect(
        createTrustedReference({ kind: 'account', id }, () => true),
      ).toEqual({ ok: false, error: { kind: 'malformed-reference' } });
    }
    expect(
      collectReferenceCandidates(
        parseMarkdown('[profile](https://example.org/accounts/42)'),
      ),
    ).toEqual([]);
  });

  it('round-trips an ID-based emoji image with its exact shortcode alt', () => {
    const target = { kind: 'emoji', id: 'emoji-a' } as const;
    const token = tokenFor(target);
    const alt = ':ShipIt+_Now:';
    const destination = 'accomplice://emoji/emoji-a';
    const body = writeMarkdown(draft([referenceNode(token, { alt })], [token]));
    expect(writeMarkdown(stored(body))).toBe(body);
    expect(ofType(parseMarkdown(body), 'image')).toMatchObject([
      { url: destination, alt },
    ]);
    expect(collectReferenceCandidates(parseMarkdown(body))).toMatchObject([
      { ok: true, context: 'image', target },
    ]);
    for (const alt of ['', 'ShipIt', ':Ship It:']) {
      expect(() => referenceNode(token, { alt })).toThrow(TypeError);
      expect(internalImageFallback(destination, alt)).toBe(':emoji:');
    }
    expect(() => referenceNode(token)).toThrow(TypeError);
    for (const misplaced of [
      '[link](' + destination + ')',
      '<' + destination + '>',
      '![:ShipIt:][emoji]\n\n[emoji]: ' + destination,
      '[emoji]: ' + destination,
      '![:ShipIt:](accomplice://emoji/team/ShipIt)',
      '![:ShipIt:](accomplice://emoji/emoji%20a)',
      '![:ShipIt:](accomplice://emoji/emoji-a/)',
      '![:ShipIt:](accomplice://emoji/)',
    ]) {
      const candidates = collectReferenceCandidates(parseMarkdown(misplaced));
      expect(candidates.length, misplaced).toBeGreaterThan(0);
      expect(
        candidates.every(({ ok }) => !ok),
        misplaced,
      ).toBe(true);
    }
  });

  it('uses supplied artwork or exact shortcode for the same stored emoji image', () => {
    const body = '![:ShipIt:](accomplice://emoji/emoji-a)';
    const artwork = new Map<string, string>();
    const render = () => {
      const [image] = ofType(parseMarkdown(body), 'image');
      const alt = image!.alt ?? '';
      const result = classifyDestination(image!.url, 'image', { alt });
      const src =
        result.kind === 'internal' && result.target.kind === 'emoji'
          ? artwork.get(result.target.id)
          : undefined;
      return src ? { src, alt } : internalImageFallback(image!.url, alt);
    };
    artwork.set(
      'emoji-b',
      'https://example.test/same-shortcode-other-record.png',
    );
    expect(render()).toBe(':ShipIt:');
    artwork.set('emoji-a', 'https://example.test/shipit.png');
    expect(render()).toEqual({
      src: 'https://example.test/shipit.png',
      alt: ':ShipIt:',
    });
    artwork.delete('emoji-a');
    expect(render()).toBe(':ShipIt:');
    expect(
      internalImageFallback('accomplice://emoji/team/ShipIt', ':ShipIt:'),
    ).toBe(':emoji:');
  });

  it('rejects invalid and unadmitted generated references', () => {
    const bad = [
      ['<accomplice://accounts/42>', 'missing-reference-evidence'],
      ['<Accomplice://accounts/42>', 'malformed-reference'],
      ['<accomplice://accounts/42/extra>', 'malformed-reference'],
      ['<accomplice://accounts/42%30>', 'malformed-reference'],
      ['<accomplice://accounts:9/42>', 'malformed-reference'],
      ['<accomplice://accounts/42#part>', 'malformed-reference'],
      ['<accomplice://accounts/42?part>', 'malformed-reference'],
      ['<accomplice://user@accounts/42>', 'malformed-reference'],
      ['![x](accomplice://accounts/42)', 'misplaced-reference'],
      ['[x](accomplice://emoji/emoji-a)', 'misplaced-reference'],
      ['![wrong](accomplice://emoji/emoji-a)', 'misplaced-reference'],
      ['[internal]: accomplice://accounts/42', 'misplaced-reference'],
      ['[^n]: Footnote', 'footnote'],
    ] as const;
    for (const [body, kind] of bad) {
      const result = validateGeneratedMarkdown(body, {
        kind: 'body',
        allowedReferences: [],
      });
      expect(result, body).toMatchObject({
        ok: false,
        errors: [
          expect.objectContaining({ kind, position: expect.any(Object) }),
        ],
      });
      expect(result).not.toHaveProperty('tree');
      expect(result).not.toHaveProperty('trustedReferences');
    }
    const body =
      'Code \x60<accomplice://accounts/99>\x60 and \\<accomplice://accounts/99>.\n\n[missing][id] <accomplice://accounts/42>';
    expect(collectReferenceCandidates(parseMarkdown(body))).toMatchObject([
      {
        ok: true,
        context: 'link',
        target: { kind: 'account', id: '42' },
        position: { start: { line: 3 } },
      },
    ]);
    const misplaced = parseMarkdown(
      '[x][id]\n\n[id]: accomplice://accounts/42',
    );
    expect(collectReferenceCandidates(misplaced)).toMatchObject([
      { ok: false, context: 'link', error: { kind: 'misplaced-reference' } },
      {
        ok: false,
        context: 'definition',
        error: { kind: 'misplaced-reference' },
      },
    ]);
    const result = validateGeneratedMarkdown(body, {
      kind: 'body',
      allowedReferences: new Set(fixtures.references.evidence),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.trustedReferences).toHaveLength(1);
    expect(
      urls(parseMarkdown(writeMarkdown({ kind: 'draft', ...result }))),
    ).toEqual(['accomplice://accounts/42']);
  });

  it('enforces the link and image allowlists', () => {
    for (const url of [
      'HTTPS://example.org/a?q=x#y',
      'hTtp://example.org:8042',
      'MAILTO:reader@example.org',
    ]) {
      expect(classifyDestination(url, 'link')).toEqual({
        kind: 'external',
        destination: url,
      });
      expect(classifyDestination(url, 'image').kind).toBe(
        url.startsWith('HTTPS') ? 'external' : 'denied',
      );
    }

    for (const url of [
      'javaScript:alert(1)',
      'data:image/gif;base64,a',
      'file:///tmp/x',
      'blob:https://example.org/x',
      'xmpp:reader@example.org',
      'relative',
      '//example.org',
      ' https://example.org',
      'https://example.org ',
      'https://',
      'https:example.org',
      'https:///example.org',
      'https://?example.org',
      'https://[broken',
      'https://example.org:x',
      'https://user:pass@example.org',
      'https://@example.org',
      'https://example.org\\@other',
      'https://example.org/\u007f',
      'ht\ttps://example.org',
      'mailto:',
      'mailto:reader@example.org?subject=s',
      'mailto:reader@example.org#fragment',
    ]) {
      expect(classifyDestination(url, 'link').kind, url).toBe('denied');
      expect(classifyDestination(url, 'image').kind, url).toBe('denied');
    }
    for (const body of [
      '[x](j&#x61;vascript\\:alert(1))',
      '[x](<h&#x09;ttps://example.org>)',
      '[x][same] ![y][same]\n\n[same]: http://example.org',
      '[same]: JaVaScRiPt:alert(1)',
    ]) {
      expect(
        validateGeneratedMarkdown(body, {
          kind: 'body',
          allowedReferences: [],
        }),
        body,
      ).toMatchObject({
        ok: false,
        errors: expect.arrayContaining([
          expect.objectContaining({ kind: 'denied-destination' }),
        ]),
      });
    }
    expect(
      validateGeneratedMarkdown(
        '[x][same] ![y][same]\n\n[same]: https://example.org',
        { kind: 'body', allowedReferences: [] },
      ).ok,
    ).toBe(true);
    expect(
      validateGeneratedMarkdown('[undefined][id]', {
        kind: 'body',
        allowedReferences: [],
      }).ok,
    ).toBe(true);
  });

  it('accepts only inline generated titles', () => {
    for (const body of [
      '**Start** ~~later~~ \x60run\x60  \n*now*',
      '<accomplice://places/87> <https://example.org> https://example.org reader@example.org',
      '![diagram](https://example.org/p.png) <reader@example.org>',
    ])
      expect(
        validateGeneratedMarkdown(body, {
          kind: 'title',
          allowedReferences: fixtures.references.evidence,
        }).ok,
        body,
      ).toBe(true);
    for (const body of [
      '<accomplice://places/99>',
      '',
      ' &#32; ',
      '[](https://example.org)',
      '# Heading',
      'Two\n\nparagraphs',
      '> Quote',
      '- [ ] task',
      '| A |\n| - |\n| B |',
      '\x60\x60\x60\ncode\n\x60\x60\x60',
      '---',
      'Text\n\n[label]: https://example.org',
      'Text [^n]\n\n[^n]: Note',
      'Text <span>html</span>',
      'Text [*![x](http://example.org)*](https://example.org)',
    ])
      expect(
        validateGeneratedMarkdown(body, {
          kind: 'title',
          allowedReferences: fixtures.references.evidence,
        }).ok,
        body,
      ).toBe(false);
  });
});

describe('safe standalone writing', () => {
  it('round trips GFM and trusted references without changing meaning', () => {
    const formatted = writeMarkdown(stored(fixtures.gfm.body));
    expect(formatted).toContain('quote  \n');
    expect(structure(parseMarkdown(formatted))).toEqual(
      structure(parseMarkdown(fixtures.gfm.body)),
    );
    const tokens = fixtures.references.evidence.map(tokenFor);
    const children: PhrasingContent[] = tokens.flatMap((token, index) => [
      ...(index === 0 ? [] : [{ type: 'text' as const, value: ' ' }]),
      referenceNode(
        token,
        index === 1
          ? { label: '**literal**' }
          : index >= 4
            ? { alt: ':party-parrot:' }
            : {},
      ),
    ]);
    const normalized = writeMarkdown(draft(children, tokens));
    expect(normalized).toContain('<accomplice://accounts/42>');
    const result = parseMarkdown(normalized);
    expect(urls(result)).toEqual(fixtures.references.destinations);
    expect(ofType(result, 'link')[1]?.children).toMatchObject([
      { type: 'text', value: '**literal**' },
    ]);
    expect(ofType(result, 'image').map((node) => node.alt)).toEqual([
      ':party-parrot:',
      ':party-parrot:',
    ]);
  });

  it('preserves stored references without minting draft trust', () => {
    const invalid =
      ' <Accomplice://accounts/42> [room](accomplice://emoji/emoji-a)';
    const body = fixtures.stored.body + invalid;
    const tree = parseMarkdown(body);
    const kept = parseMarkdown(writeMarkdown(stored(body)));
    expect(urls(kept)).toEqual([
      fixtures.references.destinations[0],
      fixtures.references.destinations[4],
    ]);
    expect(
      ofType(kept, 'text')
        .map((node) => node.value)
        .join(''),
    ).toContain('<accomplice://places/87> reference room');
    const untrusted = writeMarkdown({
      kind: 'draft',
      tree,
      trustedReferences: [{} as TrustedReference],
    });
    expect(urls(parseMarkdown(untrusted))).toEqual([]);
    expect(untrusted).not.toContain('accomplice://accounts/42');
    expect(extractPlainText(untrusted)).toBe(
      '@someone :party-parrot: <accomplice://places/87> reference room',
    );
  });

  it('closes a longer fence and preserves code values', () => {
    const sample = '  spaces\n\n\x60\x60\x60\n@someone :party-parrot:\n';
    const bodies: Root['children'] = [
      { type: 'code', value: sample },
      {
        type: 'code',
        lang: 'lang\x60',
        meta: 'meta\x60',
        value: '~~~~~\n' + sample,
      },
      {
        type: 'paragraph',
        children: [{ type: 'inlineCode', value: ' \x60 a \x60 ' }],
      },
    ];
    const written = writeMarkdown({
      kind: 'draft',
      tree: { type: 'root', children: bodies },
      trustedReferences: [],
    });
    expect(written).toMatch(/^\x60{4}\n/);
    expect(written).toContain(
      '\n\x60\x60\x60\x60\n\n~~~~~~lang\x60 meta\x60\n',
    );
    expect(written).toContain('\n~~~~~~\n');
    expect(ofType(parseMarkdown(written), 'code')).toMatchObject(
      bodies.slice(0, 2),
    );
    expect(ofType(parseMarkdown(written), 'inlineCode')[0]?.value).toBe(
      ' \x60 a \x60 ',
    );
  });

  it('writes unfinished links and pasted internal addresses as text', () => {
    const written = writeMarkdown(fixtures.literal.input);
    expect(written).toContain('\\[notes]');
    expect(written).toMatch(/&#(?:104|x68);ttps/);
    const output = parseMarkdown(written);
    expect(ofType(output, 'text').map((node) => node.value)).toEqual([
      fixtures.literal.text,
    ]);
    expect(urls(output)).toEqual([]);
    expect(collectReferenceCandidates(output)).toEqual([]);
    expect(ofType(output, 'linkReference')).toEqual([]);
  });

  it('writes HTML and unsafe destinations without actionable markup', () => {
    const body = [
      'Text <img src=x> [label](javaScript:alert(1)) ![diagram](http://example.org) [](file:/test) [https://example.org](file:/test)',
      '',
      '<div>HTML</div>',
      '',
      'Footnote[^1].',
      '',
      '[^1]: Keep **words**',
      '',
      '[used][blocked] ![image][blocked]',
      '',
      '[blocked]: data:text/html,x',
    ].join('\n');
    const written = writeMarkdown(stored(body));
    const tree = parseMarkdown(written);
    expect(urls(tree)).toEqual([]);
    for (const type of [
      'html',
      'footnoteDefinition',
      'footnoteReference',
      'definition',
      'linkReference',
      'imageReference',
    ] as const) {
      expect(ofType(tree, type)).toEqual([]);
    }
    expect(extractPlainText(written)).toBe(
      'Text <img src=x> label diagram https://example.org <div>HTML</div> Footnote[^1]. [^1]: Keep words used image',
    );
    expect(writeMarkdown(stored('[](file:/test)'))).toBe('');
  });

  it('keeps distinct source identifiers that decode to the same label', () => {
    const body =
      '[one][&amp;] [two][&]\n\n[&amp;]: https://example.org/one\n[&]: https://example.org/two';
    const tree = parseMarkdown(writeMarkdown(stored(body)));
    const definitions = indexDefinitions(tree);
    expect(
      ofType(tree, 'linkReference').map(
        (node) => definitions.get(referenceKey(node.identifier))?.url,
      ),
    ).toEqual(['https://example.org/one', 'https://example.org/two']);
  });

  it('does not shorten a direct link into HTML or change its destination', () => {
    const body =
      '[sample](mailto:sample) [accomplice://accounts/42](mailto:accomplice://accounts/42)\n\n' +
      '| Link |\n| --- |\n| [https://example.org/a&#124;b](https://example.org/a&#124;b) |';
    const tree = parseMarkdown(writeMarkdown(stored(body)));
    expect(ofType(tree, 'html')).toEqual([]);
    expect(urls(tree)).toEqual([
      'mailto:sample',
      'mailto:accomplice://accounts/42',
      'https://example.org/a|b',
    ]);
    expect(extractPlainText(writeMarkdown(stored(body)))).toBe(
      extractPlainText(body),
    );
  });
});

describe('isolated assembly', () => {
  it('isolates open fences lists and quotes from the next body', () => {
    const inputs = [
      stored('\x60\x60\x60text\r\nline\r\n\r\n  indented'),
      stored('3. One\n   - nested'),
      stored('> already quoted\nlazy continuation'),
      stored(''),
      stored('Last'),
    ];
    const fragments = quoteMarkdownBodies(inputs);
    expect(fragments[0]).toBe(
      '> \x60\x60\x60text\n> line\r\n>\r\n>   indented\n> \x60\x60\x60',
    );
    expect(fragments[3]).toBe('>');
    const tree = parseMarkdown(fragments.join('\n\n'));
    expect(tree.children.map((node) => node.type)).toEqual(
      inputs.map(() => 'blockquote'),
    );
    const quotes = tree.children as Extract<Nodes, { type: 'blockquote' }>[];
    expect(ofType(quotes[0]!, 'code')[0]?.value).toBe('line\r\n\r\n  indented');
    expect(ofType(quotes[1]!, 'list')[0]?.start).toBe(3);
    expect(ofType(quotes[2]!, 'text')[0]?.value).toBe(
      'already quoted\nlazy continuation',
    );
    expect(quotes[3]?.children).toEqual([]);
  });

  it('keeps definitions and evidence local during assembly', () => {
    const token = tokenFor(fixtures.references.evidence[0]!);
    const inputs = [
      ...fixtures.localDefinitions,
      draft([referenceNode(token)]),
      draft([referenceNode(token)], [token]),
      fixtures.stored,
    ];
    const fragments = quoteMarkdownBodies(inputs);
    const tree = parseMarkdown(
      fragments
        .map((fragment) => '[author][attribution]\n\n' + fragment)
        .join('\n\n') +
        '\n\n[attribution]: https://example.org/author\n[same id 2]: https://example.org/not-for-body',
    );
    const quotes = tree.children.filter((node) => node.type === 'blockquote');
    expect(quotes.map(urls)).toEqual([
      ['https://example.org/one', 'https://example.org/one'],
      ['https://example.org/two'],
      [],
      [fixtures.references.destinations[0]],
      [
        fixtures.references.destinations[0],
        fixtures.references.destinations[4],
      ],
    ]);
    expect(ofType(quotes[0]!, 'image')[0]?.alt).toBe('diagram');
    for (const fragment of quotes) {
      expect(ofType(fragment, 'definition')).toEqual([]);
      expect(ofType(fragment, 'linkReference')).toEqual([]);
    }
    expect(ofType(quotes[0]!, 'text').at(-1)?.value).toContain('[attribution]');
    expect(ofType(quotes[1]!, 'text').at(-1)?.value).toContain(
      '[unresolved][SAME ID 2]',
    );
    expect(quoteMarkdownBodies([...inputs].reverse())).toEqual(
      [...fragments].reverse(),
    );
  });

  it('quotes a reader-prepared draft before document composition', () => {
    const original = parseMarkdown('<accomplice://accounts/42>');
    const node = ofType(original, 'link')[0]!;
    node.url = 'https://example.org/authorized';
    node.children = [{ type: 'text', value: '@Reader-allowed' }];
    const neighbor = stored('Neighbor');
    const fragments = quoteMarkdownBodies([
      neighbor,
      { kind: 'draft', tree: original, trustedReferences: [] },
      neighbor,
    ]);
    expect(fragments[0]).toBe(fragments[2]);
    const tree = parseMarkdown(fragments.join('\n\nSynthetic author\n\n'));
    expect(urls(tree)).toEqual(['https://example.org/authorized']);
    expect(extractPlainText(fragments[1]!)).toBe('@Reader-allowed');
    expect(fragments[1]).not.toContain('accomplice:');
  });
});

describe('fallback text and fixtures', () => {
  it('extracts visible labels alt text and code', () => {
    const body = [
      '[Notes](https://example.org/a) <https://example.org> /reader@example.org ![Diagram](https://example.org/d)',
      '<accomplice://accounts/42> [](accomplice://places/87) [private](accomplice://conversations/c) <accomplice://participants/p>',
      '[hidden](accomplice://accounts/%64) [private][blocked] ![untrusted][blocked] ![:party-parrot:](accomplice://emoji/emoji-a)',
      '\\<accomplice://accounts/42> \x60<example>  :party:\x60',
      '',
      '\x60\x60\x60',
      '  a   b',
      '\x60\x60\x60',
      '',
      '| Head |',
      '| --- |',
      '| Cell |',
      '',
      '[blocked]: accomplice://accounts/42',
    ].join('\n');
    expect(extractPlainText(body)).toBe(
      'Notes https://example.org /reader@example.org Diagram @someone #channel conversation participant reference @someone :emoji: :party-parrot: <accomplice://accounts/42> <example> :party: a b Head Cell',
    );
  });

  it('drops formatting controls and unused definitions', () => {
    expect(extractPlainText(fixtures.gfm.body)).toBe(fixtures.gfm.text);
    expect(
      extractPlainText('pre**mid**post <em>x</em> ~~kept~~  \n\\<i>'),
    ).toBe('premidpost x kept <i>');
    expect(
      extractPlainText(
        '<div>hidden</div>\n\n[unused]: https://example.org\n\n---',
      ),
    ).toBe('');
  });

  it('exports reusable synthetic Markdown fixtures', async () => {
    // Load the emitted export, not the source file used by the other unit tests.
    const fixtureUrl = import.meta.resolve('@accomplice/markdown/fixtures');
    expect(fixtureUrl).toMatch(/\/dist\/fixtures\.js$/);
    const { markdownFixtures }: { markdownFixtures: typeof fixtures } =
      await import(fixtureUrl);
    expect(markdownFixtures).toEqual(fixtures);
    expect(markdownFixtures.literal.input.kind).toBe('draft');
    expect(
      extractPlainText(writeMarkdown(markdownFixtures.literal.input)),
    ).toBe(markdownFixtures.literal.text);
    expect(markdownFixtures.references.evidence).toHaveLength(
      markdownFixtures.references.destinations.length,
    );
  });
});

test('uses shared reference shapes and falls back when proof is missing', () => {
  const account = { kind: 'account', id: 'opaque-id' } as const;
  const emoji = { kind: 'emoji', id: 'E1' } as const;
  const offered = new Map<string, ReferenceTarget>();
  const encoded = encodeGeneratedExcerpt(
    '[Private Name](accomplice://accounts/opaque-id) ' +
      '![:party:](accomplice://emoji/E1) ' +
      '[Other Name](accomplice://participants/other) ' +
      '[Secret](accomplice://unsupported/test) ' +
      '[Malformed](accomplice://accounts/bad.id) ' +
      '[Fake](ac-ref:r1) and `accomplice://accounts/pasted`',
    (target) => {
      if (
        referenceAddress(target) !== referenceAddress(account) &&
        referenceAddress(target) !== referenceAddress(emoji)
      )
        return;
      const alias = 'ac-ref:r' + (offered.size + 1);
      offered.set(alias, target);
      return alias;
    },
  );
  expect(encoded).toContain('[account](ac-ref:r1)');
  expect(encoded).toContain(' :party: ');
  expect(encoded.match(/ac-ref:/g)).toHaveLength(1);
  expect([...offered.values()]).toEqual([account]);
  expect(encoded).not.toMatch(
    /accomplice:|Private Name|Other Name|Secret|Malformed|Fake/,
  );
  expect(
    admitGeneratedMarkdown('[Model Label](ac-ref:r1) :party:', 'body', offered),
  ).toBe('[@someone](accomplice://accounts/opaque-id) :party:');
  // Generated text never cites emoji, even if a caller offers one: matching,
  // mismatched and invalid alt text, a link, and a pasted address all fail.
  const withEmoji = new Map(offered).set('ac-ref:r2', emoji);
  for (const output of [
    '![:party:](ac-ref:r2)',
    '![:other:](ac-ref:r2)',
    '![invalid alt](ac-ref:r2)',
    '[emoji](ac-ref:r2)',
    '![:party:](accomplice://emoji/E1)',
    '![account](ac-ref:r1)',
  ])
    for (const kind of ['title', 'body'] as const)
      expect(admitGeneratedMarkdown(output, kind, withEmoji)).toBeUndefined();
  // Clipping the close of an inline code example does not offer a citation,
  // even if this target has independent evidence elsewhere in the body.
  const unexpected = vi.fn(() => 'ac-ref:r1');
  expect(
    encodeGeneratedExcerpt(
      '`An example [account](accomplice://accounts/opaque-id)',
      unexpected,
      true,
    ),
  ).not.toContain('accomplice:');
  expect(unexpected).not.toHaveBeenCalled();
});

test('falls back to shortcode text for unoffered emoji images', () => {
  const body =
    '![:shipit:](accomplice://emoji/E1) ![invalid alt](accomplice://emoji/E1) ' +
    '![](accomplice://emoji/E1) ![:blocked:][emoji] ![invalid alt][emoji]\n\n' +
    '[emoji]: accomplice://emoji/E1';
  const fallback = ':shipit: :emoji: :emoji: :blocked: :emoji:';
  expect(encodeGeneratedExcerpt(body, () => undefined)).toBe(fallback);
  expect(extractPlainText(body)).toBe(fallback);
});

test.each([':_x:', ':x_:', ':_x_:', ':Ship-it_2:'])(
  'admits the exact writer spelling of %s for local pictures only',
  (shortcode) => {
    const trusted = createTrustedReference(
      { kind: 'emoji', id: 'emoji-x' },
      () => true,
    );
    if (!trusted.ok) throw new Error('Missing invented emoji reference');
    const body = writeMarkdown(
      draft(
        [referenceNode(trusted.token, { alt: shortcode })],
        [trusted.token],
      ),
    );
    if (shortcode.startsWith(':_') || shortcode.endsWith('_:'))
      expect(body).toContain('\\_');
    const parsed = parseDisplayBody(body, false, true);
    expect([...parsed.emoji.values()]).toEqual([{ id: 'emoji-x', shortcode }]);
    expect(parseDisplayBody(body).emoji.size).toBe(0);
    const localEmoji = vi.fn(() => true);
    const display = projectDisplayBody(parsed, {
      label: () => undefined,
      picture: () => undefined,
      localEmoji,
    });
    let step = display.next();
    while (!step.done) step = display.next();
    expect(step.value).toMatchObject({ text: shortcode, markdown: body });
    expect(localEmoji).toHaveBeenCalledExactlyOnceWith('emoji-x', shortcode);
    const compact = projectDisplayExcerpt(parsed, () => undefined);
    let excerpt = compact.next();
    while (!excerpt.done) excerpt = compact.next();
    expect(excerpt.value).toBe(shortcode);
    // The model omits emoji from vector prose and keeps the serialized
    // shortcode wording in its Markdown excerpt.
    expect(projectModelBody(body)).toMatchObject({
      plain: '',
      excerpt: body.slice(2, body.indexOf(']')),
    });
  },
);

test('noncanonical spellings and non-images do not admit a local picture', () => {
  const address = 'accomplice://emoji/emoji-x';
  const canonical = String.raw`![:\_x\_:](${address})`;
  for (const body of [
    canonical.replace('\\_', '&#95;'),
    canonical.replace('\\_', '\\\\_'),
    canonical.replace('\\_', '_'), // Writer escapes both edges.
    String.raw`![:x\_y:](${address})`, // Writer does not escape the interior underscore.
    canonical.replace('://', '\\://'),
    canonical.replace('emoji-x', 'emoji-%78'),
    canonical.replace(address, '<' + address + '>'),
    canonical.replace(address, address + ' "Title"'),
    String.raw`![:\_x\_:][sample]` + '\n\n[sample]: ' + address,
    '![:_' + 'x'.repeat(511) + '_:](' + address + ')',
    ':_x_:',
    '\x60' + canonical + '\x60',
  ])
    expect(parseDisplayBody(body, false, true).emoji.size, body).toBe(0);
});

test('display projection makes denied, unnamed, and unknown occurrences indistinguishable', () => {
  const result = (body: string, clipped = false) => {
    const steps = projectDisplayBody(parseDisplayBody(body, clipped), {
      label: () => undefined,
      picture: () => undefined,
    });
    for (;;) {
      const step = steps.next();
      if (step.done) return step.value;
    }
  };
  expect(
    result(
      'Ask [old account](accomplice://accounts/private "old title") in [private place](accomplice://places/CSECRET)',
    ),
  ).toEqual(
    result(
      'Ask [unknown](accomplice://accounts/other) in [unknown](accomplice://places/other)',
    ),
  );
  expect(
    result(
      'Ask [a](accomplice://accounts/private) in [b](accomplice://places/private)',
    ).text,
  ).toBe('Ask @someone in #channel');
  const code = result(
    '`accomplice://accounts/private` <accomplice://places/other> [name][bad]\n\n[bad]: accomplice://accounts/private "private"',
  );
  expect(code.text).toBe('reference #channel @someone');
  expect(code.markdown).not.toMatch(/accomplice:|private|\[bad\]:/);
  expect(
    result(
      '[File](http://example.invalid/one?q=two) ![art](https://example.invalid/F.png) ![:shipit:](accomplice://emoji/private)',
    ).markdown,
  ).toBe(
    '[File](http://example.invalid/one?q=two) ![art](https://example.invalid/F.png) :shipit:',
  );
  for (const partial of [
    'Safe π prose [old label',
    'Safe π prose [old label](accomplice://accounts/',
    'Safe π prose\n\n[bad]: <accomplice://accounts/',
    'Safe π prose <https://example.invalid/mid',
  ]) {
    const output = result(partial, true);
    expect(output.text).toBe('Safe π prose Message shortened.');
    expect(output.markdown).toBe('Safe π prose\n\nMessage shortened.');
  }
});

test('clipping keeps a complete earlier reference, not a tail made linkable by truncation', () => {
  const prefix =
    'Ask [Alex](accomplice://accounts/alex) then [private](accomplice://places/not-complete';
  const steps = projectDisplayBody(parseDisplayBody(prefix, true), {
    label: ({ kind }) => (kind === 'account' ? 'Alex' : 'Cannot be visible'),
    picture: () => undefined,
  });
  let result = steps.next();
  while (!result.done) result = steps.next();
  expect(result.value).toEqual({
    text: 'Ask @Alex then Message shortened.',
    markdown:
      'Ask [@Alex](accomplice://accounts/alex) then\n\nMessage shortened.',
    shortened: true,
  });
});

test('generated preview fields keep wording but never carry internal destinations', () => {
  const tree = parseDisplayBody(
    'Release [plan](accomplice://conversations/hidden "private title") and `accomplice://accounts/hidden`',
  );
  const steps = projectDisplayBody(tree);
  let result = steps.next();
  while (!result.done) result = steps.next();
  expect(result.value.text).toBe('Release plan and reference');
  expect(result.value.markdown).toBe('Release plan and `reference`');
});
