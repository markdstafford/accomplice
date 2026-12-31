import { inflateSync, crc32 } from 'node:zlib';

export const emojiFileLimit = 128 * 1024;
const gifFrameLimit = 200;
const gifPixelLimit = 4_194_304;
const dimensions = (w: number, h: number) =>
  w > 0 && w <= 512 && h > 0 && h <= 512;
export type CheckedEmoji = {
  mediaType: 'image/png' | 'image/gif' | 'image/jpeg';
  original: Buffer;
  still?: Buffer;
};

function png(bytes: Buffer) {
  let offset = 8;
  let header: Buffer | undefined;
  let endedData = false;
  let palette = false;
  const data: Buffer[] = [];
  while (offset + 12 <= bytes.length) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + size + 12;
    if (end > bytes.length) return false;
    const name = bytes.toString('latin1', offset + 4, offset + 8);
    const chunk = bytes.subarray(offset + 8, end - 4);
    if (
      !/^[A-Za-z]{4}$/.test(name) ||
      crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)
    )
      return false;
    if (!header) {
      if (name !== 'IHDR' || size !== 13) return false;
      header = chunk;
    } else if (name === 'IDAT') {
      if (endedData) return false;
      data.push(chunk);
    } else if (name === 'IEND') {
      if (end !== bytes.length || size || !data.length) return false;
      const w = header.readUInt32BE(0),
        h = header.readUInt32BE(4);
      const [depth, color, compression, filter, interlace] = header.subarray(8);
      if (
        !dimensions(w, h) ||
        compression ||
        filter ||
        (interlace !== 0 && interlace !== 1)
      )
        return false;
      const channels =
        color === 0 || color === 3
          ? 1
          : color === 2
            ? 3
            : color === 4
              ? 2
              : color === 6
                ? 4
                : 0;
      if (
        !channels ||
        !(
          color === 0 ? [1, 2, 4, 8, 16] : color === 3 ? [1, 2, 4, 8] : [8, 16]
        ).includes(depth!) ||
        (color === 3 && !palette)
      )
        return false;
      const passes = interlace
        ? [
            [0, 0, 8, 8],
            [4, 0, 8, 8],
            [0, 4, 4, 8],
            [2, 0, 4, 4],
            [0, 2, 2, 4],
            [1, 0, 2, 2],
            [0, 1, 1, 2],
          ]
        : [[0, 0, 1, 1]];
      const lines: number[] = [];
      for (const [x, y, dx, dy] of passes) {
        if (x! >= w || y! >= h) continue;
        const stride =
          1 + Math.ceil((Math.ceil((w - x!) / dx!) * channels * depth!) / 8);
        for (let row = y!; row < h; row += dy!) lines.push(stride);
      }
      const length = lines.reduce((sum, stride) => sum + stride, 0);
      const raw = inflateSync(Buffer.concat(data), { maxOutputLength: length });
      if (raw.length !== length) return false;
      let pos = 0;
      for (const stride of lines) {
        if (raw[pos]! > 4) return false;
        pos += stride;
      }
      return true;
    } else {
      endedData ||= data.length > 0;
      if (name === 'PLTE') {
        if (palette || endedData || !size || size > 768 || size % 3)
          return false;
        palette = true;
      } else if (/^[A-Z]/.test(name) || ['acTL', 'fcTL', 'fdAT'].includes(name))
        return false;
    }
    offset = end;
  }
  return false;
}

// Validate raster length and code references without allocating a raster or
// expanding dictionary entries. The caller has already bounded each frame.
function gifPixels(
  data: Buffer,
  minimum: number,
  pixels: number,
  colors: number,
) {
  const clear = 1 << minimum,
    end = clear + 1;
  const lengths = new Int32Array(4096);
  let width = minimum + 1,
    next = end + 1,
    previous = 0,
    decoded = 0;
  let bit = 0,
    cleared = false;
  while (bit + width <= data.length * 8) {
    const byte = bit >> 3,
      shift = bit & 7;
    const code =
      ((data[byte]! |
        ((data[byte + 1] ?? 0) << 8) |
        ((data[byte + 2] ?? 0) << 16)) >>
        shift) &
      ((1 << width) - 1);
    bit += width;
    if (code === clear) {
      cleared = true;
      width = minimum + 1;
      next = end + 1;
      previous = 0;
      continue;
    }
    if (!cleared) return false;
    if (code === end) return decoded === pixels;
    const count =
      code < clear
        ? code < colors
          ? 1
          : 0
        : code < next
          ? lengths[code]!
          : code === next && previous
            ? previous + 1
            : 0;
    if (!count || (decoded += count) > pixels) return false;
    if (previous && next < 4096) {
      lengths[next++] = previous + 1;
      if (next === 1 << width && width < 12) width++;
    }
    previous = count;
  }
  return false;
}

type GifLimitRefusal = 'gif-canvas' | 'gif-frames' | 'gif-pixels';

function gif(bytes: Buffer): { still?: Buffer } | GifLimitRefusal | undefined {
  if (bytes.length < 14) return;
  const w = bytes.readUInt16LE(6),
    h = bytes.readUInt16LE(8);
  if (!dimensions(w, h)) return 'gif-canvas';
  const table = (packed: number) =>
    packed & 128 ? 3 * (2 << (packed & 7)) : 0;
  const global = 13 + table(bytes[10]!);
  let pos = global,
    frames = 0,
    charged = 0;
  let control: Buffer | undefined, first: Buffer | undefined;
  const blocks = () => {
    while (pos < bytes.length) {
      const size = bytes[pos++]!;
      if (!size) return true;
      pos += size;
    }
    return false;
  };
  while (pos < bytes.length) {
    const start = pos;
    switch (bytes[pos++]) {
      case 0x3b:
        if (frames && pos === bytes.length)
          return frames === 1
            ? {}
            : {
                still: Buffer.concat([
                  bytes.subarray(0, global),
                  first!,
                  Buffer.from([0x3b]),
                ]),
              };
        return;
      case 0x21: {
        const kind = bytes[pos++];
        if (kind === 0xf9) {
          if (
            control ||
            bytes[pos] !== 4 ||
            bytes[pos + 5] !== 0 ||
            ((bytes[pos + 1]! >> 2) & 7) > 3
          )
            return;
          pos += 6;
          control = bytes.subarray(start, pos);
        } else {
          // Plain-text extensions draw pixels outside an image block.
          if (
            (kind !== 0xff && kind !== 0xfe) ||
            (kind === 0xff && bytes[pos] !== 11) ||
            !blocks()
          )
            return;
        }
        break;
      }
      case 0x2c: {
        if (pos + 9 >= bytes.length) return;
        const x = bytes.readUInt16LE(pos),
          y = bytes.readUInt16LE(pos + 2);
        const fw = bytes.readUInt16LE(pos + 4),
          fh = bytes.readUInt16LE(pos + 6);
        if (!fw || !fh) return;
        if (++frames > gifFrameLimit) return 'gif-frames';
        // Charge the canvas and any overflow, not just visible pixels.
        charged += Math.max(w, x + fw) * Math.max(h, y + fh);
        if (charged > gifPixelLimit) return 'gif-pixels';
        const local = table(bytes[pos + 8]!);
        if (!local && global === 13) return;
        pos += 9 + local;
        const code = bytes[pos++];
        if (code === undefined || code < 2 || code > 8 || !bytes[pos]) return;
        const chunks: Buffer[] = [];
        while (pos < bytes.length && bytes[pos]) {
          const length = bytes[pos++]!,
            last = pos + length;
          if (last >= bytes.length) return;
          chunks.push(bytes.subarray(pos, last));
          pos = last;
        }
        if (
          bytes[pos++] !== 0 ||
          !gifPixels(
            Buffer.concat(chunks),
            code,
            fw * fh,
            (local || global - 13) / 3,
          )
        )
          return;
        if (frames === 1)
          first = Buffer.concat([
            control ?? Buffer.alloc(0),
            bytes.subarray(start, pos),
          ]);
        control = undefined;
        break;
      }
      default:
        return;
    }
  }
}

function jpeg(bytes: Buffer) {
  let pos = 2,
    frame = false,
    scans = 0;
  while (pos < bytes.length) {
    if (bytes[pos++] !== 255) return false;
    while (bytes[pos] === 255) pos++;
    const marker = bytes[pos++];
    if (marker === 0xd9) return frame && scans > 0 && pos === bytes.length;
    if (marker === undefined || pos + 2 > bytes.length) return false;
    const size = bytes.readUInt16BE(pos);
    const end = pos + size;
    if (size < 2 || end > bytes.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (
        frame ||
        size < 11 ||
        bytes[pos + 2] !== 8 ||
        !dimensions(bytes.readUInt16BE(pos + 5), bytes.readUInt16BE(pos + 3)) ||
        ![1, 3, 4].includes(bytes[pos + 7]!) ||
        size !== 8 + 3 * bytes[pos + 7]!
      )
        return false;
      frame = true;
    } else if (marker === 0xda) {
      if (!frame || size < 8 || size !== 6 + 2 * bytes[pos + 2]!) return false;
      scans++;
      pos = end;
      while (pos < bytes.length) {
        if (bytes[pos++] !== 255) continue;
        const next = bytes[pos];
        if (next === 0 || (next !== undefined && next >= 0xd0 && next <= 0xd7))
          pos++;
        else {
          pos--;
          break;
        }
      }
      if (pos === end) return false;
      continue;
    } else if (
      marker === 0xe2 &&
      bytes.toString('ascii', pos + 2, pos + 6) === 'MPF\0'
    ) {
      return false;
    } else if (
      !(marker >= 0xe0 && marker <= 0xef) &&
      ![0xc4, 0xdb, 0xdd, 0xfe].includes(marker)
    )
      return false;
    pos = end;
  }
  return false;
}

export type EmojiImageRefusal =
  | GifLimitRefusal
  | 'gif-invalid'
  | 'file-size'
  | 'unsupported-format'
  | 'png-invalid'
  | 'jpeg-invalid';

type EmojiImageCheck =
  | { kind: 'picture'; image: CheckedEmoji }
  | { kind: 'unavailable'; rule: EmojiImageRefusal };

export function checkEmojiImageDetailed(original: Buffer): EmojiImageCheck {
  const refuse = (rule: EmojiImageRefusal) =>
    ({ kind: 'unavailable', rule }) as const;
  if (!original.length || original.length > emojiFileLimit)
    return refuse('file-size');
  if (original.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    try {
      if (png(original))
        return { kind: 'picture', image: { mediaType: 'image/png', original } };
    } catch {
      /* Bad structure or a bounded inflate failure. */
    }
    return refuse('png-invalid');
  }
  if (['GIF87a', 'GIF89a'].includes(original.toString('latin1', 0, 6))) {
    const result = gif(original);
    if (!result || typeof result === 'string')
      return refuse(result ?? 'gif-invalid');
    if (result.still) {
      const still = checkEmojiImageDetailed(result.still);
      if (still.kind === 'unavailable') return still;
    }
    return {
      kind: 'picture',
      image: { mediaType: 'image/gif', original, ...result },
    };
  }
  if (original[0] === 255 && original[1] === 216)
    return jpeg(original)
      ? { kind: 'picture', image: { mediaType: 'image/jpeg', original } }
      : refuse('jpeg-invalid');
  return refuse('unsupported-format');
}

export function checkEmojiImage(original: Buffer): CheckedEmoji | undefined {
  const result = checkEmojiImageDetailed(original);
  return result.kind === 'picture' ? result.image : undefined;
}
