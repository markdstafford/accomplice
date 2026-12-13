/** Read persisted JSON without running one parser over an arbitrarily long
 * array or string. Typical short values keep the native parser fast path. */
export function* decodeReadJson(text: string): Generator<void, unknown> {
  const quantum = 4096;
  if (text.length <= quantum) return JSON.parse(text) as unknown;
  let cursor = 0;
  function* whitespace() {
    let scanned = 0;
    while (/[ \n\r\t]/.test(text[cursor] ?? '')) {
      cursor++;
      if (++scanned === quantum) {
        scanned = 0;
        yield;
      }
    }
  }
  const invalid = (): never => {
    throw new SyntaxError('Invalid persisted view JSON');
  };
  function* string(): Generator<void, string> {
    if (text[cursor++] !== '"') return invalid();
    let start = cursor;
    let result = '';
    while (cursor < text.length && text[cursor] !== '"') {
      if (text[cursor++] === '\\') cursor += text[cursor] === 'u' ? 5 : 1;
      if (cursor - start >= quantum) {
        result += JSON.parse('"' + text.slice(start, cursor) + '"') as string;
        start = cursor;
        yield;
      }
    }
    if (text[cursor] !== '"') return invalid();
    result += JSON.parse('"' + text.slice(start, cursor++) + '"') as string;
    return result;
  }
  function* value(): Generator<void, unknown> {
    yield* whitespace();
    switch (text[cursor]) {
      case '"':
        return yield* string();
      case '[': {
        cursor++;
        const items: unknown[] = [];
        yield* whitespace();
        if (text[cursor] !== ']') {
          for (;;) {
            items.push(yield* value());
            yield;
            yield* whitespace();
            if (text[cursor] !== ',') break;
            cursor++;
          }
        }
        if (text[cursor++] !== ']') return invalid();
        return items;
      }
      case '{': {
        cursor++;
        const record: Record<string, unknown> = {};
        yield* whitespace();
        if (text[cursor] !== '}') {
          for (;;) {
            yield* whitespace();
            const name = yield* string();
            yield* whitespace();
            if (text[cursor++] !== ':') return invalid();
            Object.defineProperty(record, name, {
              value: yield* value(),
              enumerable: true,
              writable: true,
              configurable: true,
            });
            yield;
            yield* whitespace();
            if (text[cursor] !== ',') break;
            cursor++;
          }
        }
        if (text[cursor++] !== '}') return invalid();
        return record;
      }
      default: {
        // Finite numbers written by JSON.stringify and the JSON literals
        // require only a few bytes. Reject malformed persisted tokens.
        const token =
          /^(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)/.exec(
            text.slice(cursor, cursor + 128),
          )?.[0];
        if (!token) return invalid();
        cursor += token.length;
        return JSON.parse(token) as unknown;
      }
    }
  }
  const result = yield* value();
  yield* whitespace();
  if (cursor !== text.length) return invalid();
  return result;
}
