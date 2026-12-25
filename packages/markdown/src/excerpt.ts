const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const ascii = /^[\x20-\x7e]*$/;
const shortcode = /:[A-Za-z0-9_+-]+:/;
const displayToken = new RegExp(
  `${shortcode.source}|(?:(?!${shortcode.source})\\S)+`,
  'gu',
);
const completeShortcode = new RegExp(shortcode.source + '$');
const edge = /[\s.,:;?!·…]+$/u;
const pairs = new Map([
  [')', '('],
  [']', '['],
  ['}', '{'],
  ['”', '“'],
  ['’', '‘'],
  ['»', '«'],
  ['"', '"'],
  ["'", "'"],
]);

function stripCut(text: string): string {
  for (;;) {
    const trimmed = text.replace(edge, (punctuation, offset: number) =>
      punctuation.startsWith(':') &&
      completeShortcode.test(text.slice(0, offset + 1))
        ? ':'
        : '',
    );
    const last = trimmed.at(-1);
    const opener = last && pairs.get(last);
    if (!last || !opener) return trimmed;
    const head = trimmed.slice(0, -1);
    const balanced =
      opener === last
        ? head.split(opener).length % 2 === 0
        : head.split(opener).length > head.split(last).length;
    if (balanced) return trimmed;
    text = head;
  }
}

export function countGraphemes(text: string): number {
  if (ascii.test(text)) return text.length;
  return Array.from(graphemes.segment(text)).length;
}

export function clipExcerpt(
  text: string,
  limit: number,
  clipped = false,
): string {
  if (!text || limit < 1) return '';
  let cutoff = Math.min(limit - 1, text.length);
  if (!ascii.test(text)) {
    let i = 0;
    for (const { index } of graphemes.segment(text)) {
      if (i === limit - 1) cutoff = index;
      if (++i > limit) {
        clipped = true;
        break;
      }
    }
    if (i < limit) cutoff = text.length;
  } else if (text.length > limit) clipped = true;
  if (!clipped) return text;
  let end = 0;
  for (const token of text.matchAll(displayToken)) {
    const next = token.index + token[0].length;
    if (next > cutoff) {
      const whole = stripCut(text.slice(0, next));
      if (whole.length <= cutoff) return whole + '…';
      if (!end && !shortcode.test(token[0])) end = cutoff;
      break;
    }
    end = next;
  }
  return stripCut(text.slice(0, end)) + '…';
}

export function sameExcerptContent(a: string, b: string): boolean {
  const normalize = (s: string) => stripCut(s.replace(/\s+/gu, ' ').trim());
  return normalize(a) === normalize(b);
}
