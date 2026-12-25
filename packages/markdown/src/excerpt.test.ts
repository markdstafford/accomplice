import { describe, expect, it } from 'vitest';
import { clipExcerpt, countGraphemes, sameExcerptContent } from './excerpt.js';
import { parseDisplayBody, projectDisplayExcerpt } from './read-projection.js';

function excerpt(markdown: string, clipped = false) {
  const projection = projectDisplayExcerpt(
    parseDisplayBody(markdown, clipped),
    ({ kind }) =>
      kind === 'account' ? 'Robin' : kind === 'place' ? '#launch' : undefined,
  );
  for (;;) {
    const result = projection.next();
    if (result.done) return result.value;
  }
}

describe('compact normalized display wording', () => {
  it.each([
    [
      '[stale](accomplice://accounts/acct) can you review?',
      '@Robin can you review?',
    ],
    ['Ask in [stale](accomplice://places/place)', 'Ask in #launch'],
    [
      '[Budget draft](https://example.test/budget?token=secret)',
      'Budget draft',
    ],
    ['https://example.test/budget?token=secret', 'example.test'],
    ['[javascript:secret](javascript:secret)', 'Link'],
    ['Run `check()`', 'Run check()'],
    ['```\nsecret\n```\nPlease review the output', 'Please review the output'],
    ['    secret', 'Code'],
    ['`' + 'a'.repeat(33) + '`', 'Code'],
    ['[budget.pdf](https://example.test/file?id=secret)', 'budget.pdf'],
    ['![Release chart](https://example.test/chart?id=secret)', 'Release chart'],
    ['![](https://example.test/chart)', 'Image'],
    ['👩🏽‍💻', '👩🏽‍💻'],
    ['![:shipit:](accomplice://emoji/approved)', ':shipit:'],
    ['![secret](accomplice://emoji/approved)', ':emoji:'],
    ['> Review on Friday', 'Review on Friday'],
    ['- Review draft\n- Send notes', 'Review draft · Send notes'],
    [
      'Name | Status\n--- | ---\nRobin | Ready',
      'Name · Status · Robin · Ready',
    ],
    [
      'راجع الميزانية [stale](accomplice://accounts/acct)',
      'راجع الميزانية @Robin',
    ],
    ['[stale](accomplice://participants/hidden)', 'participant'],
    ['`accomplice://accounts/hidden`', 'reference'],
    ['[stale](accomplice://accounts/&#x61;cct)', '@someone'],
  ])('projects %j without layout or destinations', (markdown, expected) => {
    expect(excerpt(markdown)).toBe(expected);
  });

  it('drops an incomplete construct at the prefix boundary', () => {
    expect(
      excerpt('Review Friday [unfinished](https://example.test', true),
    ).toBe('Review Friday');
  });

  it('clips the Friday title but preserves the full Summary', () => {
    const source =
      'Please review the launch budget with the finance team before the planning meeting on Friday morning. Send comments in the draft.';
    expect(countGraphemes(clipExcerpt(source, 100))).toBe(100);
    expect(clipExcerpt(source, 100)).toBe(
      'Please review the launch budget with the finance team before the planning meeting on Friday morning…',
    );
    expect(clipExcerpt(source, 160)).toBe(source);
  });

  it.each([
    'Friday.',
    'Friday,',
    'Friday:',
    'Friday;',
    'Friday?',
    'Friday!',
    'Friday ·',
  ])(
    'strips cutoff punctuation from %s without affecting uncut text',
    (word) => {
      expect(clipExcerpt(word + ' tomorrow', 9)).toBe('Friday…');
      expect(clipExcerpt(word, 9)).toBe(word);
    },
  );

  it('keeps matching closers, complete shortcodes and joined graphemes', () => {
    expect(clipExcerpt('(Friday), tomorrow', 9)).toBe('(Friday)…');
    expect(clipExcerpt('“Friday”, tomorrow', 9)).toBe('“Friday”…');
    expect(clipExcerpt('Ready :shipit: tomorrow', 15)).toBe('Ready :shipit:…');
    expect(clipExcerpt('Ready :shipit: tomorrow', 14)).toBe('Ready…');
    expect(clipExcerpt('👩🏽‍💻'.repeat(101), 100)).toBe('👩🏽‍💻'.repeat(99) + '…');
    expect(sameExcerptContent('Review  on Friday…', 'Review on Friday?')).toBe(
      true,
    );
    expect(
      sameExcerptContent(
        'Review on Friday…',
        'Review on Friday. Send feedback.',
      ),
    ).toBe(false);
  });

  it('clips between adjacent shortcodes without discarding complete ones', () => {
    const check = ':white_check_mark:';
    expect(clipExcerpt(check.repeat(6), 100)).toBe(check.repeat(5) + '…');
    expect(clipExcerpt('Ready ' + check.repeat(6), 100)).toBe(
      'Ready ' + check.repeat(5) + '…',
    );
  });

  it('clips ordinary text attached to a shortcode without splitting the shortcode', () => {
    const text = 'Ready:shipit:tomorrow';
    expect(clipExcerpt(text, 14)).toBe('Ready:shipit:…');
    expect(clipExcerpt(text, 13)).toBe('Ready…');
    expect(clipExcerpt('a'.repeat(120) + ':shipit:', 100)).toBe(
      'a'.repeat(99) + '…',
    );
    expect(clipExcerpt(':shipit:tomorrow', 8)).toBe('…');
  });
});
