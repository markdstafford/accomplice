import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { isIPv4 } from 'node:net';
import { emojiAddress } from './emoji-catalog.js';
import {
  checkEmojiImageDetailed,
  emojiFileLimit,
  type CheckedEmoji,
  type EmojiImageRefusal,
} from './emoji-image.js';
import { retryAfter } from './read.js';

type Validators = { etag: string | null; modified: string | null };
export type EmojiRefusalRule =
  | EmojiImageRefusal
  | 'address-policy'
  | 'destination-policy'
  | 'http-status'
  | 'content-encoding'
  | 'body-format'
  | 'incomplete-body';
export type EmojiDownload =
  | { kind: 'picture'; image: CheckedEmoji; validators: Validators }
  | { kind: 'limited'; until: number | null }
  | { kind: 'unavailable'; rule: EmojiRefusalRule }
  | { kind: 'unchanged' | 'retry' };
export type EmojiPictureTransport = (
  address: string,
  headers: Record<string, string>,
  signal: AbortSignal,
) => Promise<IncomingMessage>;

export function publicEmojiAddress(address: string) {
  if (!isIPv4(address)) return false;
  const [a, b, c] = address.split('.').map(Number);
  return (
    a! > 0 &&
    a! < 224 &&
    !(
      a === 10 ||
      a === 127 ||
      (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
      (a === 100 && b! >= 64 && b! <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b! >= 16 && b! <= 31) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
      (a === 203 && b === 0 && c === 113)
    )
  );
}
class RefusedDestination extends Error {}

const send: EmojiPictureTransport = async (address, headers, signal) => {
  const url = new URL(address);
  const candidates = await lookup(url.hostname, { family: 4, all: true });
  signal.throwIfAborted();
  const pinned = candidates[0]?.address;
  if (!pinned || candidates.some((row) => !publicEmojiAddress(row.address)))
    throw new RefusedDestination();
  return new Promise((resolve, reject) => {
    // Connect only to the checked address while keeping the original TLS
    // server name, certificate validation and HTTP Host. No pool or proxy.
    const req = request(
      url,
      {
        agent: false,
        family: 4,
        signal,
        headers,
        lookup: (_host, _options, done) => done(null, pinned, 4),
      },
      resolve,
    );
    req.on('error', reject);
    req.end();
  });
};
const validator = (value: string | undefined) =>
  value && /^[\x20-\x7e]{1,512}$/.test(value) ? value : null;

export async function downloadEmoji(
  address: string,
  previous: Validators,
  stop: AbortSignal,
  now: () => number,
  transport: EmojiPictureTransport = send,
): Promise<EmojiDownload> {
  if (!emojiAddress(address))
    return { kind: 'unavailable', rule: 'address-policy' };
  const signal = AbortSignal.any([stop, AbortSignal.timeout(5000)]);
  let response: IncomingMessage | undefined;
  // DNS itself is not cancellable. Do not let it postpone the job outcome
  // beyond the deadline, and the transport must not connect after abort.
  let cancel: (() => void) | undefined;
  try {
    const abort = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
    });
    signal.throwIfAborted();
    response = await Promise.race([
      abort,
      transport(
        address,
        {
          'accept-encoding': 'identity',
          ...(previous.etag && { 'if-none-match': previous.etag }),
          ...(previous.modified && { 'if-modified-since': previous.modified }),
        },
        signal,
      ),
    ]);
    const status = response.statusCode ?? 0;
    if (status === 429)
      return {
        kind: 'limited',
        until: retryAfter(
          typeof response.headers['retry-after'] === 'string'
            ? response.headers['retry-after']
            : null,
          now(),
        ),
      };
    if (status === 304) return { kind: 'unchanged' };
    if (status >= 500) return { kind: 'retry' };
    if (status !== 200) return { kind: 'unavailable', rule: 'http-status' };
    if ((response.headers['content-encoding'] ?? 'identity') !== 'identity')
      return { kind: 'unavailable', rule: 'content-encoding' };
    const stream = response;
    return await Promise.race([
      abort,
      (async (): Promise<EmojiDownload> => {
        let size = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of stream) {
          if (!Buffer.isBuffer(chunk))
            return { kind: 'unavailable', rule: 'body-format' };
          if ((size += chunk.length) > emojiFileLimit)
            return { kind: 'unavailable', rule: 'file-size' };
          chunks.push(chunk);
        }
        if (!stream.complete)
          return { kind: 'unavailable', rule: 'incomplete-body' };
        const checked = checkEmojiImageDetailed(Buffer.concat(chunks, size));
        if (checked.kind === 'unavailable') return checked;
        return {
          ...checked,
          validators: {
            etag: validator(stream.headers.etag),
            modified: validator(stream.headers['last-modified']),
          },
        };
      })(),
    ]);
  } catch (error) {
    return error instanceof RefusedDestination
      ? { kind: 'unavailable', rule: 'destination-policy' }
      : { kind: 'retry' };
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
    response?.destroy();
  }
}
