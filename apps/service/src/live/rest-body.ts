// Fixed-size staging blocks avoid a final concatenation or a growing array
// copy. The response owns one contiguous buffer, touched a block at a time.
const blockBytes = 64 * 1024;
const stringUnits = 4096;

interface Block {
  data: Buffer;
  used: number;
  next?: Block;
}

export class RestBody {
  #first: Block | undefined;
  #last: Block | undefined;
  #bytes = 0;

  append(fragment: string) {
    const size = Buffer.byteLength(fragment);
    if (size > blockBytes) throw new RangeError('Unbounded JSON fragment');
    let block = this.#last;
    if (!block || block.used + size > blockBytes) {
      const next = { data: Buffer.allocUnsafe(blockBytes), used: 0 };
      if (block) block.next = next;
      else this.#first = next;
      this.#last = block = next;
    }
    const written = block.data.write(fragment, block.used, size);
    block.used += written;
    this.#bytes += written;
  }

  *assemble(): Generator<void, Buffer> {
    const result = Buffer.allocUnsafe(this.#bytes);
    yield;
    let offset = 0;
    while (this.#first) {
      const block = this.#first;
      offset += block.data.copy(result, offset, 0, block.used);
      this.#first = block.next;
      yield;
    }
    this.#last = undefined;
    return result;
  }
}

/** Encode known JSON component values. Split even scalars that can carry
 * arbitrary text, without cutting a valid UTF-16 surrogate pair in half. */
export function* encodeJson(body: RestBody, value: unknown): Generator<void> {
  if (typeof value === 'string') {
    if (value.length <= stringUnits) {
      body.append(JSON.stringify(value));
      yield;
      return;
    }
    body.append('"');
    for (let start = 0; start < value.length;) {
      let end = Math.min(start + stringUnits, value.length);
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
      body.append(JSON.stringify(value.slice(start, end)).slice(1, -1));
      start = end;
      yield;
    }
    body.append('"');
  } else if (Array.isArray(value)) {
    body.append('[');
    for (let i = 0; i < value.length; i++) {
      if (i) body.append(',');
      yield* encodeJson(body, value[i]);
    }
    body.append(']');
  } else if (
    value === null ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    body.append(JSON.stringify(value));
  } else if (
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    body.append('{');
    let first = true;
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      const field = (value as Record<string, unknown>)[key];
      if (field === undefined) continue;
      if (!first) body.append(',');
      first = false;
      yield* encodeJson(body, key);
      body.append(':');
      yield* encodeJson(body, field);
    }
    body.append('}');
  } else {
    throw new TypeError('Expected a JSON component');
  }
  yield;
}
