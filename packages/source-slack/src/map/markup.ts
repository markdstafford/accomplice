import {
  nativeId,
  type recordReferenceInput,
  type markup,
} from '@accomplice/sources';
import type { z } from 'zod';
type Markup = z.infer<typeof markup>;
type Reference = z.infer<typeof recordReferenceInput>;

const decode = (s: string) =>
  s.replace(/&(amp|lt|gt);/g, (_, code: string) =>
    code === 'amp' ? '&' : code === 'lt' ? '<' : '>',
  );
function recognized(
  url: URL,
): Pick<Reference, 'namespace' | 'identifier'> | undefined {
  if (url.protocol !== 'https:' || url.port) return undefined;
  const h = url.hostname.toLowerCase();
  let m: RegExpExecArray | null;
  if (
    /^[a-z0-9-]+\.slack\.com$/.test(h) &&
    (m = /^\/archives\/([A-Z][A-Z0-9]*)\/p(\d{1,12})(\d{6})\/?$/.exec(
      url.pathname,
    ))
  )
    return { namespace: 'slack', identifier: `${h}/${m[1]}/${m[2]}.${m[3]}` };
  if (
    h === 'linear.app' &&
    (m = /^\/([a-z0-9_-]+)\/issue\/([a-z0-9]+-\d+)(?:\/|$)/i.exec(url.pathname))
  )
    return {
      namespace: 'linear',
      identifier: `${m[1]!.toLowerCase()}/${m[2]!.toUpperCase()}`,
    };
  if (
    h === 'github.com' &&
    (m = /^\/([\w.-]+)\/([\w.-]+)\/(issues|pull)\/(\d+)\/?$/.exec(url.pathname))
  )
    return {
      namespace: 'github',
      identifier: `${m[1]!.toLowerCase()}/${m[2]!.toLowerCase()}/${m[3]}/${m[4]}`,
    };
  if (
    h === 'ampcode.com' &&
    (m = /^\/threads\/([a-z0-9-]+)\/?$/i.exec(url.pathname))
  )
    return { namespace: 'amp', identifier: m[1]! };
}
export function mapMarkup(
  text: string,
  relay?: { thread_id: string; event_id: string },
): Markup & { references: Reference[] } {
  const mentions: Markup['mentions'] = [];
  const links: Markup['links'] = [];
  const references: Reference[] = [];
  const token = /<([^<>\r\n]+)>|(?<![\w@="'&])https?:\/\/[^\s<>]+/gi;
  for (const match of text.matchAll(token)) {
    if (mentions.length + links.length >= 2000) break;
    const raw = match[1] ?? match[0].replace(/[.,;!?]+$/, '');
    const sep = raw.indexOf('|');
    const value = sep === -1 ? raw : raw.slice(0, sep);
    const label = sep === -1 ? null : decode(raw.slice(sep + 1));
    const m = /^(@|#|!subteam\^)([A-Z][A-Z0-9]{0,63})$/.exec(value);
    if (match[1] && m) {
      mentions.push({
        kind: m[1] === '@' ? 'user' : m[1] === '#' ? 'channel' : 'user-group',
        identifier: m[2]!,
        label,
      });
      continue;
    }
    const url = decode(value);
    const parsed = URL.parse(url);
    if (
      url.length > 8192 ||
      !parsed ||
      !['http:', 'https:', 'mailto:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password
    )
      continue;
    const position = match.index;
    links.push({ url, label, position });
    const target = recognized(parsed);
    if (target && nativeId.safeParse(target.identifier).success) {
      references.push({
        ...target,
        position,
        label,
        resolution: 'unresolved',
        nativeEvent:
          target.namespace === 'amp' && relay?.thread_id === target.identifier
            ? relay.event_id
            : null,
      });
    }
  }
  return { text, mentions, links, references };
}
