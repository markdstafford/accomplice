import type { Link, Nodes, Root } from 'mdast';
import { parseMarkdown } from './dialect.js';
import {
  classifyDestination,
  internalImageFallback,
  internalLinkFallback,
} from './destinations.js';
import { countGraphemes } from './excerpt.js';
import { projectPlainText } from './plain-text.js';
import {
  collectReferenceCandidates,
  isInternalDestination,
  referenceAddress,
  type ReferenceTarget,
} from './references.js';
import { indexDefinitions, referenceKey } from './tree.js';
import { serializeMarkdown } from './write.js';

export const displayBodyBytes = 8_000;
const shortened = 'Message shortened.';
const utf8 = new TextEncoder();

// Include malformed spellings and draft aliases. Decoding only locates
// unsafe spans; unrelated wording keeps its original spelling.
const literalAddress =
  /(?:a[\t\r\n]*c[\t\r\n]*c[\t\r\n]*o[\t\r\n]*m[\t\r\n]*p[\t\r\n]*l[\t\r\n]*i[\t\r\n]*c[\t\r\n]*e[\t\r\n]*|ac-ref):[^\s<>`"']*/gi;
const percentByte = /%([\da-f]{2})/gi;

export function safeReferenceWording(text: string): string {
  if (!text.includes('%')) return text.replace(literalAddress, 'reference');
  const decoded = text.replace(percentByte, (_, byte: string) =>
    String.fromCharCode(Number.parseInt(byte, 16)),
  );
  if (decoded === text) return text.replace(literalAddress, 'reference');
  const matches = [...decoded.matchAll(literalAddress)];
  if (!matches.length) return text;
  const offsets = [0];
  let original = 0;
  for (const escape of text.matchAll(percentByte)) {
    while (original < escape.index) offsets.push(++original);
    original += escape[0].length;
    offsets.push(original);
  }
  while (original < text.length) offsets.push(++original);
  let cursor = 0;
  let safe = '';
  for (const match of matches) {
    safe += text.slice(cursor, offsets[match.index]) + 'reference';
    cursor = offsets[match.index + match[0].length]!;
  }
  return safe + text.slice(cursor);
}

// Only complete blocks or unambiguous prose can end a clipped body. Drop
// the open construct as a unit instead of parsing it as newly literal text.
function prefixBoundary(prefix: string): string {
  let block = 0;
  let fence: string | undefined;
  let definition: number | undefined;
  for (const match of prefix.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    const { 0: line, index } = match;
    if (!line || !/[\r\n]$/.test(line)) break;
    const mark = /^\s*(`{3,}|~{3,})(.*)/.exec(line);
    if (fence) {
      if (mark?.[1]?.startsWith(fence) && !mark[2]?.trim()) {
        fence = undefined;
        block = index + line.length;
      }
    } else if (mark) fence = mark[1];
    else if (/^\s*$/.test(line)) {
      block = index + line.length;
      definition = undefined;
    } else if (/^\s*\[.*?\]:/.test(line)) definition ??= index;
  }
  if (fence) return prefix.slice(0, block).trimEnd();
  return prefix
    .slice(0, proseBoundary(prefix, block, definition ?? prefix.length))
    .trimEnd();
}

// Recognize only provably closed inline constructs in the open paragraph.
// The Markdown parser still decides their meaning; this is only a cut point.
function proseBoundary(source: string, start: number, end: number): number {
  let safe = start;
  for (let i = start; i < end; i++) {
    const ch = source[i]!;
    if (ch === '\n' || ch === '\r' || /\s/.test(ch)) {
      safe = i;
    } else if (ch === '[' || (ch === '!' && source[i + 1] === '[')) {
      const after = resourceEnd(source, ch === '[' ? i : i + 1, end);
      if (after === undefined) return safe;
      i = after - 1;
      safe = after;
    } else if (ch === '<') {
      const close = source.indexOf('>', i + 1);
      if (close < 0 || close >= end || /[\s<]/.test(source.slice(i + 1, close)))
        return safe;
      i = close;
      safe = i + 1;
    } else if (ch === '`') {
      let after = i + 1;
      while (source[after] === ch) after++;
      const run = source.slice(i, after);
      let close = source.indexOf(run, after);
      while (
        close >= 0 &&
        (source[close - 1] === ch || source[close + run.length] === ch)
      )
        close = source.indexOf(run, close + 1);
      // Do not mistake the end of the prefix for a closed delimiter run.
      if (close < 0 || close + run.length >= end) return safe;
      i = close + run.length - 1;
      safe = i + 1;
    } else if (/[\\*_~]/.test(ch)) {
      return safe;
    }
  }
  return safe;
}

function resourceEnd(
  source: string,
  start: number,
  end: number,
): number | undefined {
  let brackets = 1;
  let i = start + 1;
  for (; i < end && brackets; i++) {
    const ch = source[i];
    if (ch === '\\') i++;
    else if (ch === '[') brackets++;
    else if (ch === ']') brackets--;
  }
  if (source[i] !== '(') return;
  let parens = 1;
  let quote: string | undefined;
  for (i++; i < end; i++) {
    const ch = source[i];
    if (ch === '\\') i++;
    else if (quote) {
      if (ch === quote) quote = undefined;
    } else if (ch === '<') quote = '>';
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') parens++;
    else if (ch === ')' && --parens === 0) return i + 1;
  }
}

export interface DisplayBody {
  readonly tree: Root;
  readonly clipped: boolean;
  readonly candidates: ReadonlyMap<number, ReferenceTarget>;
  readonly emoji: ReadonlyMap<number, { id: string; shortcode: string }>;
}

const emojiShortcode = /^:[A-Za-z0-9_+-]{1,512}:$/;

function localEmojiShortcode(raw: string, label: string, address: string) {
  if (emojiShortcode.test(label)) return label;
  // Removing only underscore escapes leaves any other backslash (including
  // a doubled one) outside the shortcode alphabet.
  const alt = label.replace(/\\_/g, '_');
  if (
    emojiShortcode.test(alt) &&
    raw ===
      serializeMarkdown({
        type: 'root',
        children: [
          {
            type: 'paragraph',
            children: [{ type: 'image', url: address, alt }],
          },
        ],
      })
  )
    return alt;
}

export function parseDisplayBody(
  prefix: string,
  clipped = false,
  localEmoji = false,
): DisplayBody {
  const source = clipped ? prefixBoundary(prefix) : prefix;
  const tree = parseMarkdown(source);
  const candidates = new Map<number, ReferenceTarget>();
  const emoji = new Map<number, { id: string; shortcode: string }>();
  for (const candidate of collectReferenceCandidates(tree)) {
    if (!candidate.ok || candidate.position?.start.offset === undefined)
      continue;
    const start = candidate.position.start.offset;
    const raw = source.slice(start, candidate.position.end.offset);
    const address = referenceAddress(candidate.target)!;
    // Inspect the actual destination token, not another occurrence of the
    // spelling in the label or title. Entities and escapes are not grants.
    if (raw === '<' + address + '>') {
      candidates.set(start, candidate.target);
      continue;
    }
    const opener = raw.startsWith('![') ? 1 : raw.startsWith('[') ? 0 : -1;
    if (opener < 0) continue;
    let depth = 1;
    let i = opener + 1;
    for (; i < raw.length && depth; i++) {
      if (raw[i] === '\\') i++;
      else if (raw[i] === '[') depth++;
      else if (raw[i] === ']') depth--;
    }
    if (raw[i] !== '(') continue;
    const token = /^\s*(<[^>]*>|[^\s)]+)/.exec(raw.slice(i + 1))?.[1];
    if (token === address || token === '<' + address + '>')
      candidates.set(start, candidate.target);
    if (
      localEmoji &&
      candidate.target.kind === 'emoji' &&
      opener === 1 &&
      raw.slice(i) === '(' + address + ')'
    ) {
      const shortcode = localEmojiShortcode(raw, raw.slice(2, i - 1), address);
      if (shortcode) emoji.set(start, { id: candidate.target.id, shortcode });
    }
  }
  return { tree, clipped, candidates, emoji };
}

export interface DisplayReferences {
  label(target: ReferenceTarget): string | undefined;
  discardProjectedLinks?(): void;
  localEmoji?(id: string, shortcode: string): boolean;
  picture(
    target: Extract<ReferenceTarget, { kind: 'emoji' }>,
    alt: string,
  ): string | undefined;
}

function compactWebDestination(url: string) {
  return /^https?:/i.test(url) &&
    classifyDestination(url, 'link').kind === 'external' &&
    safeReferenceWording(url) === url
    ? new URL(url).hostname
    : 'Link';
}

function compactLiteral(value: string) {
  return safeReferenceWording(value).replace(
    /\b(?:https?:\/\/|www\.)[^\s<>]*/giu,
    (token) =>
      compactWebDestination(/^www\./i.test(token) ? 'http://' + token : token),
  );
}

/** No original reference label, destination, or metadata survives resolution. */
function* projectTree(
  body: DisplayBody,
  references?: DisplayReferences,
  compact = false,
): Generator<void, { tree: Root; over: boolean; code: boolean }> {
  const definitions = indexDefinitions(body.tree);
  const tree: Root = { type: 'root', children: [] };
  const frames: {
    input: readonly Nodes[];
    output: Nodes[];
    next: number;
    link?: Link;
  }[] = [{ input: body.tree.children, output: tree.children, next: 0 }];
  let work = 0;
  let projectedLength = 0;
  let over = false;
  let code = false;
  const add = (output: Nodes[], node: Nodes) => {
    output.push(node);
    if ('url' in node) projectedLength += node.url.length + 8;
    if ('value' in node && typeof node.value === 'string')
      projectedLength += node.value.length;
    if ('alt' in node) projectedLength += node.alt?.length ?? 0;
    over ||= !compact && projectedLength > displayBodyBytes;
  };
  const literal = (value: string): Nodes => ({ type: 'text', value });
  while (frames.length && !over) {
    if (work++ === 32) {
      yield;
      work = 1;
    }
    const frame = frames.at(-1)!;
    const node = frame.input[frame.next++];
    if (!node) {
      const label = frame.link?.children[0];
      if (
        frame.link?.children.length === 1 &&
        label?.type === 'text' &&
        (frame.link.url === 'mailto:' + label.value ||
          (frame.link.url === label.value && label.value.includes('|')))
      )
        frame.link.children.push({ type: 'text', value: '' });
      frames.pop();
      continue;
    }
    const { output } = frame;
    switch (node.type) {
      case 'definition':
      case 'footnoteDefinition':
      case 'footnoteReference':
      case 'html':
        break;
      case 'link':
      case 'linkReference':
      case 'image':
      case 'imageReference': {
        const indirect =
          node.type === 'linkReference' || node.type === 'imageReference';
        const resource = indirect
          ? definitions.get(referenceKey(node.identifier))
          : node;
        const image = node.type === 'image' || node.type === 'imageReference';
        const alt = image ? (node.alt ?? '') : undefined;
        const url = resource?.url ?? '';
        const target = body.candidates.get(node.position?.start.offset ?? -1);
        if (isInternalDestination(url)) {
          if (image) {
            const wording = internalImageFallback(url, alt ?? '');
            const occurrence =
              !compact && body.emoji.get(node.position?.start.offset ?? -1);
            if (
              occurrence &&
              occurrence.shortcode === alt &&
              references?.localEmoji?.(occurrence.id, alt)
            ) {
              add(output, { type: 'image', url, alt });
              break;
            }
            const picture =
              !compact && target?.kind === 'emoji'
                ? references?.picture(target, wording)
                : undefined;
            const external = picture && classifyDestination(picture, 'image');
            add(
              output,
              picture &&
                external &&
                external.kind === 'external' &&
                safeReferenceWording(picture) === picture
                ? { type: 'image', url: picture, alt: wording }
                : literal(wording),
            );
          } else {
            const label =
              target && (target.kind === 'account' || target.kind === 'place')
                ? references?.label(target)
                : undefined;
            const wording =
              label && target
                ? (target.kind === 'account' ? '@' : '') +
                  safeReferenceWording(label)
                : internalLinkFallback(url);
            if (!references) {
              frames.push({ input: node.children, output, next: 0 });
            } else {
              add(
                output,
                !compact && label && target
                  ? {
                      type: 'link',
                      url: referenceAddress(target)!,
                      children: [{ type: 'text', value: wording }],
                    }
                  : literal(wording),
              );
              if (label) projectedLength += wording.length;
            }
          }
          break;
        }
        const destination = classifyDestination(url, image ? 'image' : 'link', {
          alt,
          indirect,
        });
        const allowed =
          destination.kind === 'external' && safeReferenceWording(url) === url;
        if (image) {
          const wording =
            (compact || !allowed) && alt === url && url
              ? compact
                ? 'Image'
                : 'image'
              : compact
                ? safeReferenceWording(alt ?? '').trim() || 'Image'
                : safeReferenceWording(alt ?? '');
          add(
            output,
            !compact && allowed
              ? { type: 'image', url, alt: wording }
              : literal(wording),
          );
        } else {
          const children: typeof node.children = [];
          const link: Link | undefined =
            !compact && allowed ? { type: 'link', url, children } : undefined;
          if (link) add(output, link);
          if (
            (compact || !allowed) &&
            url &&
            node.children.length === 1 &&
            node.children[0]?.type === 'text' &&
            (node.children[0].value === url ||
              (compact &&
                (url === 'http://' + node.children[0].value ||
                  url === 'mailto:' + node.children[0].value)))
          ) {
            add(output, literal(compact ? compactWebDestination(url) : 'link'));
          } else
            frames.push({
              input: node.children,
              output: link ? children : output,
              next: 0,
              ...(link && { link }),
            });
        }
        break;
      }
      case 'code':
        if (compact) {
          code = true;
          break;
        }
        add(output, { type: 'code', value: safeReferenceWording(node.value) });
        break;
      case 'text':
      case 'inlineCode':
        if (
          compact &&
          node.type === 'inlineCode' &&
          countGraphemes(node.value) > 32
        ) {
          code = true;
          break;
        }
        add(output, {
          type: node.type,
          value: compact
            ? compactLiteral(node.value)
            : safeReferenceWording(node.value),
        });
        break;
      default:
        if ('children' in node) {
          const children: Nodes[] = [];
          add(output, { ...node, children } as Nodes);
          frames.push({ input: node.children, output: children, next: 0 });
        } else add(output, node);
    }
    over ||= !compact && projectedLength > displayBodyBytes;
  }
  return { tree, over, code };
}

export function* projectDisplayBody(
  body: DisplayBody,
  references?: DisplayReferences,
): Generator<void, { text: string; markdown: string; shortened: boolean }> {
  const { tree, over } = yield* projectTree(body, references);
  yield;
  const text = safeReferenceWording(projectPlainText(tree, true));
  const markdown = over ? '' : serializeMarkdown(tree);
  const suffix = over || body.clipped;
  const display =
    suffix && markdown
      ? markdown + '\n\n' + shortened
      : suffix
        ? shortened
        : markdown;
  if (over || utf8.encode(display).length > displayBodyBytes) {
    references?.discardProjectedLinks?.();
    // The transformed body can grow; retain only already resolved wording
    // within a conservative escape budget, never slice serialized syntax.
    const words = text
      .slice(0, 1500)
      .replace(/\s*\S*$/, '')
      .trim();
    const safe: Root = {
      type: 'root',
      children: words
        ? [{ type: 'paragraph', children: [{ type: 'text', value: words }] }]
        : [],
    };
    return {
      shortened: true,
      text: words ? words + ' ' + shortened : shortened,
      markdown: words
        ? serializeMarkdown(safe) + '\n\n' + shortened
        : shortened,
    };
  }
  return {
    text: suffix ? (text ? text + ' ' : '') + shortened : text,
    markdown: display,
    shortened: suffix,
  };
}

/** Compact reader wording, without serializing message Markdown. */
export function* projectDisplayExcerpt(
  body: DisplayBody,
  label: DisplayReferences['label'],
): Generator<void, string> {
  const { tree, code } = yield* projectTree(
    body,
    { label, picture: () => undefined },
    true,
  );
  const inline = (node: Nodes): string => {
    if (node.type === 'text' || node.type === 'inlineCode') return node.value;
    if (node.type === 'break') return ' ';
    if ('children' in node) return node.children.map(inline).join('');
    return '';
  };
  function block(node: Nodes): string {
    switch (node.type) {
      case 'root':
      case 'blockquote':
      case 'listItem':
        return node.children.map(block).filter(Boolean).join(' ');
      case 'list':
      case 'table':
      case 'tableRow':
        return node.children.map(block).filter(Boolean).join(' · ');
      default:
        return inline(node)
          .replace(/[\s\p{Cc}]+/gu, ' ')
          .trim();
    }
  }
  return safeReferenceWording(block(tree)) || (code ? 'Code' : '');
}
