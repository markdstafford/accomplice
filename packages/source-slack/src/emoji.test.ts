import { crc32, deflateSync } from 'node:zlib';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { expect, test, vi } from 'vitest';
import { resolveEmojiAddress } from './emoji-catalog.js';
import { downloadEmoji, publicEmojiAddress } from './emoji-download.js';
import { checkEmojiImage, emojiFileLimit } from './emoji-image.js';
import { createSlackReadTransport, validatePage } from './read.js';

const asset = 'https://emoji.slack-edge.com/made-up/shipit.gif';
const gif = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==',
  'base64',
);
// Invented solid 10×10 raster, also encoded as a baseline JPEG.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFElEQVR4nGPQLZj+nxjMMKqQvgoBpS3b7aJXz9IAAAAASUVORK5CYII=',
  'base64',
);
const jpeg = Buffer.from(
  '/9j//gAQTGF2YzYzLjI0LjEwMAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABNAAEBAAAAAAAAAAAAAAAAAAAABgEBAQEAAAAAAAAAAAAAAAAAAAUGEAEAAAAAAAAAAAAAAAAAAAAAEQEAAAAAAAAAAAAAAAAAAAAA/8AAEQgACgAKAwESAAISAAMSAP/aAAwDAQACEQMRAD8AnxeGaAAH/9k=',
  'base64',
);
const stop = new AbortController().signal;
const slot = 'memory-00000000-0000-0000-0000-000000000000';
const list = { method: 'emoji.list' } as const;

test('list uses the user token, rejects duplicate and incomplete maps, and parks missing scope instead of reporting a credential fault', async () => {
  let json = '{"ok":true,"emoji":{"hi":"value","h\\u0069":"other"}}';
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(json));
  const read = createSlackReadTransport(async () => 'xoxp-invented', fetch);
  expect(await read(list, slot, stop)).toEqual({ kind: 'retry' });
  json = '{"ok":true,"emoji":{},"response_metadata":{"next_cursor":"Cmore"}}';
  expect(await read(list, slot, stop)).toEqual({ kind: 'retry' });
  json =
    '{"ok":false,"error":"missing_scope","needed":"users:read,emoji:read"}';
  expect(await read(list, slot, stop)).toEqual({
    kind: 'optional-unavailable',
  });
  expect(
    validatePage({ method: 'users.list', cursor: '' }, JSON.parse(json)),
  ).toMatchObject({
    kind: 'credential',
    issue: { code: 'missing-scopes', missingScopes: ['users:read'] },
  });
  json = JSON.stringify({ ok: true, emoji: { shipit: asset } });
  expect(await read(list, slot, stop)).toMatchObject({
    kind: 'page',
    page: { method: 'emoji.list', names: { shipit: asset } },
  });
  expect(fetch).toHaveBeenLastCalledWith(
    'https://slack.com/api/emoji.list',
    expect.objectContaining({
      headers: expect.objectContaining({
        authorization: 'Bearer xoxp-invented',
      }),
    }),
  );
});

test('aliases are exact, bounded, and do not expand host policy', () => {
  const names = {
    shipit: asset,
    alias: 'alias:shipit',
    a: 'alias:b',
    b: 'alias:a',
    caps: 'alias:Shipit',
    outside: 'https://slack.com/path',
    protocol: asset.replace('https:', 'http:'),
  };
  expect(resolveEmojiAddress(names, 'alias')).toEqual({ address: asset });
  expect(resolveEmojiAddress(names, 'a')).toEqual({});
  expect(resolveEmojiAddress(names, 'caps')).toEqual({});
  expect(resolveEmojiAddress(names, 'outside')).toEqual({ refusedHost: true });
  expect(resolveEmojiAddress(names, 'protocol').address).toBeUndefined();
  const chain = Object.fromEntries(
    Array.from({ length: 33 }, (_, i) => [String(i), 'alias:' + (i + 1)]),
  );
  expect(
    resolveEmojiAddress({ ...chain, 33: asset }, '0').address,
  ).toBeUndefined();
});

test('checks logical screens, frame rectangles, compressed pixels and extracts the first GIF frame', () => {
  expect(checkEmojiImage(gif)).toEqual({
    mediaType: 'image/gif',
    original: gif,
  });
  const animation = Buffer.concat([gif.subarray(0, -1), gif.subarray(19)]);
  expect(checkEmojiImage(animation)).toEqual({
    mediaType: 'image/gif',
    original: animation,
    still: gif,
  });
  const tooMany = Buffer.concat([
    gif.subarray(0, 19),
    ...Array.from({ length: 51 }, () => gif.subarray(19, -1)),
    gif.subarray(-1),
  ]);
  expect(checkEmojiImage(tooMany)).toBeUndefined();
  const outside = Buffer.from(gif);
  outside[28] = 2; // frame taller than the logical screen
  expect(checkEmojiImage(outside)).toBeUndefined();
  expect(checkEmojiImage(gif.subarray(0, -3))).toBeUndefined();
  expect(
    checkEmojiImage(Buffer.from('<svg width="1" height="1"/>')),
  ).toBeUndefined();
  expect(checkEmojiImage(Buffer.alloc(emojiFileLimit + 1))).toBeUndefined();
});

test('streams only permitted artwork without credentials, no redirects, and uses one safe rate floor outcome', async () => {
  const reply = (
    statusCode: number,
    headers: IncomingMessage['headers'],
    chunks: Buffer[],
  ) =>
    Object.assign(Readable.from(chunks), {
      statusCode,
      headers,
      complete: true,
    }) as unknown as IncomingMessage;
  const send = vi.fn(async () =>
    reply(200, { 'content-type': 'text/ignored' }, [gif]),
  );
  const validators = { etag: '"known"', modified: null };
  expect(
    await downloadEmoji(asset, validators, stop, () => 100, send),
  ).toMatchObject({ kind: 'picture' });
  expect(send).toHaveBeenCalledWith(
    asset,
    { 'accept-encoding': 'identity', 'if-none-match': '"known"' },
    expect.any(AbortSignal),
  );
  expect(
    await downloadEmoji(
      asset.replace('emoji.slack-edge.com', 'emoji.slack-edge.com.invalid'),
      validators,
      stop,
      () => 100,
      send,
    ),
  ).toEqual({ kind: 'unavailable' });
  expect(send).toHaveBeenCalledTimes(1);
  send.mockResolvedValueOnce(
    reply(302, { location: 'https://a.slack-edge.com/elsewhere' }, []),
  );
  send.mockResolvedValueOnce(reply(200, { 'content-encoding': 'gzip' }, [gif]));
  send.mockResolvedValueOnce(
    reply(200, {}, [Buffer.alloc(emojiFileLimit), gif]),
  );
  for (let i = 0; i < 3; i++)
    expect(
      await downloadEmoji(asset, validators, stop, () => 100, send),
    ).toEqual({ kind: 'unavailable' });
  send.mockResolvedValueOnce(reply(429, { 'retry-after': '3' }, []));
  expect(await downloadEmoji(asset, validators, stop, () => 100, send)).toEqual(
    { kind: 'limited', until: 3100 },
  );
  for (const address of [
    '127.0.0.1',
    '169.254.169.254',
    '100.64.1.1',
    '192.168.5.1',
    '::1',
    '10.9.8.7',
    '172.16.0.1',
  ])
    expect(publicEmojiAddress(address)).toBe(false);
});

test('cancels a fetch whose connection never settles', async () => {
  const cancel = new AbortController();
  const pending = downloadEmoji(
    asset,
    { etag: null, modified: null },
    cancel.signal,
    () => 0,
    () => new Promise(() => {}),
  );
  cancel.abort();
  expect(await pending).toEqual({ kind: 'retry' });
});

test('accepts ordinary PNG and JPEG, and rejects damaged copies', () => {
  for (const [original, mediaType] of [
    [png, 'image/png'],
    [jpeg, 'image/jpeg'],
  ] as const) {
    expect(checkEmojiImage(original)).toEqual({ mediaType, original });
    expect(checkEmojiImage(original.subarray(0, -1))).toBeUndefined();
  }
  const badCrc = Buffer.from(png);
  badCrc[41] = badCrc[41]! ^ 1; // Change IDAT without fixing its CRC.
  expect(checkEmojiImage(badCrc)).toBeUndefined();
  const badSegmentLength = Buffer.from(jpeg);
  badSegmentLength.writeUInt16BE(0xffff, 4);
  expect(checkEmojiImage(badSegmentLength)).toBeUndefined();
});

test('refuses huge PNG and JPEG dimensions, APNG, and multi-picture JPEG', () => {
  const header = Buffer.from(png.subarray(16, 29));
  header.writeUInt32BE(1, 4);
  const line = (width: number) => {
    header.writeUInt32BE(width, 0);
    return Buffer.concat([
      png.subarray(0, 8),
      pngChunk('IHDR', header),
      pngChunk('IDAT', deflateSync(Buffer.alloc(1 + width * 4))),
      png.subarray(-12),
    ]);
  };
  expect(checkEmojiImage(line(512))).toMatchObject({ mediaType: 'image/png' });
  expect(checkEmojiImage(line(513))).toBeUndefined();
  expect(checkEmojiImage(line(65_535))).toBeUndefined();
  const hugeJpeg = Buffer.from(jpeg);
  const frame = hugeJpeg.indexOf(Buffer.from([0xff, 0xc0]));
  hugeJpeg.writeUInt16BE(0xffff, frame + 7);
  expect(checkEmojiImage(hugeJpeg)).toBeUndefined();

  const animated = Buffer.concat([
    png.subarray(0, 33),
    pngChunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0])),
    frameControl(0),
    png.subarray(33, -12), // First frame uses the original IDAT.
    frameControl(1),
    pngChunk(
      'fdAT',
      Buffer.concat([Buffer.from([0, 0, 0, 2]), png.subarray(41, -16)]),
    ),
    png.subarray(-12),
  ]);
  expect(checkEmojiImage(animated)).toBeUndefined();
  expect(checkEmojiImage(Buffer.concat([jpeg, jpeg]))).toBeUndefined();
  // Even a complete first JPEG is unusable if its APP2 announces an MP image.
  expect(
    checkEmojiImage(
      Buffer.concat([
        jpeg.subarray(0, 2),
        Buffer.from([0xff, 0xe2, 0, 6, 0x4d, 0x50, 0x46, 0]),
        jpeg.subarray(2),
      ]),
    ),
  ).toBeUndefined();
});

function frameControl(sequence: number) {
  const frame = Buffer.alloc(26);
  frame.writeUInt32BE(sequence, 0);
  frame.writeUInt32BE(10, 4);
  frame.writeUInt32BE(10, 8);
  frame.writeUInt16BE(1, 20);
  frame.writeUInt16BE(10, 22);
  return pngChunk('fcTL', frame);
}

function pngChunk(type: string, data: Buffer) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 'ascii');
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}
