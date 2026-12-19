import type { MarkdownWriteInput } from '@accomplice/markdown';

export type Root = Extract<MarkdownWriteInput, { kind: 'draft' }>['tree'];
export type Block = Extract<
  Root['children'][number],
  { type: 'paragraph' | 'heading' | 'blockquote' | 'code' | 'list' }
>;
export type Inline = Extract<Block, { type: 'paragraph' }>['children'][number];
export type Range = readonly [start: number, end: number];
type Format = '*' | '_' | '~';
type Token =
  | {
      kind:
        | 'text'
        | 'angle'
        | 'url'
        | 'emoji'
        | 'code'
        | 'fence'
        | 'newline'
        | 'quote'
        | 'quote-rest';
      value: string;
      range: Range;
    }
  | { kind: 'format'; value: Format; range: Range };

type InlineHooks = {
  angle(value: string, range: Range): Inline[];
  url(value: string, range: Range): Inline[];
  emoji(value: string, range: Range): Inline[];
};

export const decodeSlack = (value: string) =>
  value.replace(/&(amp|lt|gt);/g, (_, code: string) =>
    code === 'amp' ? '&' : code === 'lt' ? '<' : '>',
  );

export const normalizeLines = (value: string) => value.replace(/\r\n?/g, '\n');
export const text = (value: string): Inline => ({ type: 'text', value });

export function literal(value: string): Inline[] {
  return normalizeLines(value)
    .split('\n')
    .flatMap((line, index): Inline[] => [
      ...(index ? [{ type: 'break' } as const] : []),
      ...(line ? [text(line)] : []),
    ]);
}

// Adjacent structured style runs can share delimiters without merging their evidence.
export function appendInline(target: Inline[], nodes: Inline[]) {
  for (const node of nodes) {
    const last = target.at(-1);
    if (node.type === 'inlineCode' && last?.type === 'inlineCode')
      last.value += node.value;
    else if (
      (node.type === 'strong' && last?.type === 'strong') ||
      (node.type === 'emphasis' && last?.type === 'emphasis') ||
      (node.type === 'delete' && last?.type === 'delete')
    )
      appendInline(last.children, node.children);
    else target.push(node);
  }
}

export function visible(
  node:
    | Root['children'][number]
    | Inline
    | Extract<Block, { type: 'list' }>['children'][number],
): string {
  switch (node.type) {
    case 'text':
    case 'inlineCode':
    case 'code':
      return node.value;
    case 'image':
      return node.alt ?? '';
    case 'break':
      return '\n';
    default:
      return 'children' in node
        ? node.children
            .map(visible)
            .join(
              node.type === 'list' ||
                node.type === 'listItem' ||
                node.type === 'blockquote'
                ? '\n'
                : '',
            )
        : '';
  }
}

export function paragraph(nodes: Inline[]): Block[] {
  // A blank Slack line separates paragraphs; a single nonblank line
  // boundary becomes a hard break. Drop empty edges.
  let content: Inline[] = [];
  const lines: Block[] = [];
  let line: Inline[] = [];
  const flush = () => {
    if (content.length) lines.push({ type: 'paragraph', children: content });
    content = [];
  };
  for (const node of nodes) {
    if (node.type === 'break') {
      if (line.some((part) => visible(part).trim())) {
        if (content.length) content.push({ type: 'break' });
        content.push(...line);
      } else flush();
      line = [];
    } else line.push(node);
  }
  if (line.some((part) => visible(part).trim())) {
    if (content.length) content.push({ type: 'break' });
    content.push(...line);
  }
  flush();
  return lines;
}

export function decorate(marker: Format, children: Inline[]): Inline {
  const type =
    marker === '*' ? 'strong' : marker === '_' ? 'emphasis' : 'delete';
  return { type, children };
}

function trimUrl(value: string) {
  let end = value.replace(/[.,!?]+$/, '').length;
  if (value[end - 1] === ';' && !/&(amp|lt|gt);$/.test(value.slice(0, end)))
    end--;
  let parentheses = 0;
  for (let i = 0; i < end; i++) {
    if (value[i] === '(') parentheses++;
    else if (value[i] === ')' && --parentheses < 0) {
      end = i;
      break;
    }
  }
  return value.slice(0, end);
}

function lex(raw: string): Token[] {
  const tokens: Token[] = [];
  const push = (
    kind: Exclude<Token['kind'], 'format'>,
    value: string,
    start: number,
    end: number,
  ) => {
    if (end > start) tokens.push({ kind, value, range: [start, end] });
  };
  const ticks = new Map<number, number>();
  const lastRun = new Map<number, number>();
  for (const run of [...raw.matchAll(/\x60+/g)].reverse()) {
    const next = lastRun.get(run[0].length);
    if (next !== undefined) ticks.set(run.index, next);
    lastRun.set(run[0].length, run.index);
  }
  // Detect syntax on the wire, never on entity-decoded wording. A nested
  // angle pair inside a link label belongs to that label, not the body.
  const syntax =
    /\x60+|<(?:[^<>\r\n]|<[^<>\r\n]*>)+>|&lt;(?:(?!&(?:lt|gt);)[^\r\n])*&gt;|^>{1,3}[ \t]?|\r\n?|\n|(?<![\w@="'&])https?:\/\/[^\s<>\x60]+|(?<!\w):[A-Za-z0-9_+-]+:(?::skin-tone-[2-6]:)?(?![A-Za-z0-9_+-])|[*_~]/gim;
  let end = 0;
  let match: RegExpExecArray | null;
  while ((match = syntax.exec(raw))) {
    const value = match[0];
    const start = match.index;
    push('text', raw.slice(end, start), end, start);
    end = syntax.lastIndex;
    if (value.charCodeAt(0) === 96) {
      const close = ticks.get(start);
      if (close === undefined) push('text', value, start, end);
      else {
        const fenced = value.length >= 3;
        let code = normalizeLines(raw.slice(end, close));
        if (fenced) code = code.replace(/^\n|\n$/g, '');
        end = syntax.lastIndex = close + value.length;
        push(fenced ? 'fence' : 'code', code, start, end);
      }
    } else if (value.startsWith('<')) push('angle', value, start, end);
    else if (value.startsWith('&')) push('text', value, start, end);
    else if (value.startsWith('>')) {
      if (value.startsWith('>>') && !value.startsWith('>>>'))
        push('text', value, start, end);
      else
        push(
          value.startsWith('>>>') ? 'quote-rest' : 'quote',
          value,
          start,
          end,
        );
    } else if (/^[\r\n]/.test(value)) push('newline', value, start, end);
    else if (value.startsWith(':')) push('emoji', value, start, end);
    else if (value === '*' || value === '_' || value === '~')
      tokens.push({ kind: 'format', value, range: [start, end] });
    else {
      let url = trimUrl(value);
      // Give matching Slack delimiters around a bare URL back to the
      // formatter without stripping punctuation from ordinary URL paths.
      let opening = start - 1;
      while (/[*_~]/.test(raw[opening] ?? '') && raw[opening] === url.at(-1)) {
        url = url.slice(0, -1);
        opening--;
      }
      const resume = start + url.length;
      // An unfinished Markdown example in Slack remains literal.
      push(
        raw.slice(start - 2, start) === '](' ? 'text' : 'url',
        url,
        start,
        resume,
      );
      end = syntax.lastIndex = resume;
    }
  }
  push('text', raw.slice(end), end, raw.length);
  return tokens;
}

function phrasing(
  raw: string,
  tokens: Token[],
  hooks: InlineHooks,
  formatting: boolean,
) {
  const base: Inline[] = [];
  const stack: { marker: Format; children: Inline[] }[] = [];
  const current = () => stack.at(-1)?.children ?? base;
  for (const token of tokens) {
    const { value, range } = token;
    switch (token.kind) {
      case 'format': {
        const { value } = token;
        const before = raw[range[0] - 1] ?? ' ';
        const after = raw[range[1]] ?? ' ';
        const word = /[\p{L}\p{N}]/u;
        if (
          formatting &&
          before !== value &&
          after !== value &&
          !(value === '_' && word.test(before) && word.test(after))
        ) {
          const frame = stack.at(-1);
          if (frame?.marker === value && /\S/.test(before)) {
            stack.pop();
            appendInline(current(), [decorate(value, frame.children)]);
            break;
          }
          if (
            /\S/.test(after) &&
            !stack.some(({ marker }) => marker === value)
          ) {
            stack.push({ marker: value, children: [] });
            break;
          }
        }
        current().push(text(value));
        break;
      }
      case 'angle':
      case 'url':
      case 'emoji':
        appendInline(current(), hooks[token.kind](value, range));
        break;
      case 'code':
        current().push(
          value ? { type: 'inlineCode', value } : text(raw.slice(...range)),
        );
        break;
      case 'newline':
        current().push({ type: 'break' });
        break;
      default:
        appendInline(current(), literal(decodeSlack(value)));
    }
  }
  while (stack.length) {
    const { marker, children } = stack.pop()!;
    current().push(text(marker), ...children);
  }
  return base;
}

export function readMrkdwn(
  raw: string,
  hooks: InlineHooks,
  formatting = true,
): Block[] {
  const blocks: Block[] = [];
  const quote: Block[] = [];
  let mode: 'quote' | 'quote-rest' | undefined;
  let lineStart = true;
  let lineBlank = true;
  let pending: Token[] = [];

  const flush = () => {
    (mode ? quote : blocks).push(
      ...paragraph(phrasing(raw, pending, hooks, formatting)),
    );
    pending = [];
  };
  const closeQuote = () => {
    flush();
    if (quote.length)
      blocks.push({ type: 'blockquote', children: quote.splice(0) });
    mode = undefined;
  };
  for (const token of lex(raw)) {
    if (formatting && (token.kind === 'quote' || token.kind === 'quote-rest')) {
      if (!mode) flush();
      mode = mode === 'quote-rest' ? mode : token.kind;
      lineStart = false;
      continue;
    }
    if (lineStart && mode === 'quote') closeQuote();
    if (token.kind === 'fence') {
      flush();
      const value =
        mode === 'quote'
          ? token.value.replace(/\n>[ \t]?/g, '\n')
          : token.value;
      (mode ? quote : blocks).push({ type: 'code', value });
      lineBlank = false;
    } else if (token.kind === 'newline') {
      if (lineBlank || pending.length === 0) flush();
      else pending.push(token);
      lineBlank = true;
    } else {
      pending.push(token);
      if (token.kind !== 'text' || token.value.trim()) lineBlank = false;
    }
    lineStart = token.kind === 'newline';
  }
  closeQuote();
  return blocks;
}
