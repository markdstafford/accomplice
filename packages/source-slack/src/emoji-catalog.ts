const decoder = new TextDecoder('utf-8', { fatal: true });

// JSON.parse alone silently replaces duplicate keys. Walk the JSON tokens
// after validating the grammar, checking decoded keys before using the map.
export function parseEmojiReply(bytes: Uint8Array): unknown {
  const text = decoder.decode(bytes);
  const parsed: unknown = JSON.parse(text);
  const objects: (Set<string> | null)[] = [];
  for (const [token] of text.matchAll(
    /"(?:[^"\\]|\\[\s\S])*"(?:[\x20\t\r\n]*:)?|[{}[\]]/g,
  )) {
    if (objects.length > 64) return undefined;
    if (token === '{') objects.push(new Set());
    else if (token === '[') objects.push(null);
    else if (token === '}' || token === ']') objects.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      const object = objects.at(-1)!;
      if (object.has(key)) return undefined;
      object.add(key);
    }
  }
  return parsed;
}

const record = (input: unknown): input is Record<string, unknown> =>
  typeof input === 'object' && input !== null && !Array.isArray(input);

export function emojiMap(input: unknown): Record<string, string> | undefined {
  if (!record(input) || !record(input.emoji)) return;
  if (input.has_more !== undefined && input.has_more !== false) return;
  if (input.is_limited !== undefined && input.is_limited !== false) return;
  const metadata = input.response_metadata;
  if (
    metadata !== undefined &&
    (!record(metadata) ||
      (metadata.next_cursor !== undefined && metadata.next_cursor !== ''))
  )
    return;
  const rows = Object.entries(input.emoji);
  if (rows.length > 20_000) return;
  const names = Object.create(null) as Record<string, string>;
  for (const [name, address] of rows) {
    if (
      !name ||
      Buffer.byteLength(name) > 512 ||
      typeof address !== 'string' ||
      Buffer.byteLength(address) > 1024
    )
      return;
    names[name] = address;
  }
  return names;
}

const pictureHosts = new Set(['emoji.slack-edge.com', 'a.slack-edge.com']);
export function emojiAddress(value: string): URL | undefined {
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      pictureHosts.has(url.hostname) &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.hash &&
      Buffer.byteLength(url.href) <= 1024
    )
      return url;
  } catch {
    /* Not a usable address. */
  }
}

export function resolveEmojiAddress(
  names: Record<string, string>,
  name: string,
) {
  const visited = new Set([name]);
  let target = names[name];
  while (target?.startsWith('alias:')) {
    const next = target.slice(6);
    if (visited.size > 32 || visited.has(next) || !Object.hasOwn(names, next))
      return {};
    visited.add(next);
    target = names[next];
  }
  if (!target) return {};
  const address = emojiAddress(target);
  if (address) return { address: address.href };
  try {
    return { refusedHost: !pictureHosts.has(new URL(target).hostname) };
  } catch {
    return {};
  }
}
