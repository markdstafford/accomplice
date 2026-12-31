import type { MessagePort } from 'node:worker_threads';
import {
  slackReadRequest,
  checkEmojiImageDetailed,
  type downloadEmoji,
  type SlackReadOutcome,
  type SlackReadRequest,
  type SlackReadTransport,
} from '@accomplice/source-slack';

type Request =
  | { id: number; request: SlackReadRequest; slot: string }
  | { cancel: number }
  | { id: number; picture: string };
type Response =
  | { id: number; outcome: SlackReadOutcome }
  | { id: number; bytes: Uint8Array | null };
export type PictureFixture = (
  address: string,
  signal: AbortSignal,
) => Promise<Uint8Array | null>;
const retry = { kind: 'retry' } as const;

// Only this main-thread endpoint can read the private user slot. The worker
// receives validated page data or safe outcomes, never credential bytes.
export function serveSlackHistory(
  port: MessagePort,
  transport: SlackReadTransport,
  picture?: PictureFixture,
) {
  const active = new Map<number, AbortController>();
  port.on('message', (message: Request) => {
    if ('cancel' in message) {
      active.get(message.cancel)?.abort();
      return;
    }
    if (!Number.isSafeInteger(message.id) || active.has(message.id)) return;
    if ('picture' in message) {
      const controller = new AbortController();
      active.set(message.id, controller);
      void Promise.resolve()
        .then(() => picture?.(message.picture, controller.signal) ?? null)
        .catch(() => null)
        .then((bytes) => {
          active.delete(message.id);
          if (!controller.signal.aborted)
            port.postMessage({ id: message.id, bytes } satisfies Response);
        });
      return;
    }
    const parsed = slackReadRequest.safeParse(message.request);
    if (!parsed.success) {
      port.postMessage({ id: message.id, outcome: retry } satisfies Response);
      return;
    }
    const controller = new AbortController();
    active.set(message.id, controller);
    void Promise.resolve()
      .then(() => transport(parsed.data, message.slot, controller.signal))
      .catch(() => retry)
      .then((outcome) => {
        active.delete(message.id);
        if (!controller.signal.aborted)
          port.postMessage({ id: message.id, outcome } satisfies Response);
      });
  });
  port.on('close', () => {
    for (const controller of active.values()) controller.abort();
    active.clear();
  });
}

export function workerPictureFixture(port: MessagePort): typeof downloadEmoji {
  let next = -1;
  const active = new Map<number, (bytes: Uint8Array | null) => void>();
  let closed = false;
  port.on('message', (response: Response) => {
    if ('bytes' in response) active.get(response.id)?.(response.bytes);
  });
  port.on('close', () => {
    closed = true;
    for (const resolve of active.values()) resolve(null);
  });
  return async (address, _headers, stop) => {
    const signal = AbortSignal.any([stop, AbortSignal.timeout(5000)]);
    const bytes = await new Promise<Uint8Array | null>((resolve) => {
      if (closed || signal.aborted) return resolve(null);
      const id = next--;
      const done = (bytes: Uint8Array | null) => {
        active.delete(id);
        signal.removeEventListener('abort', cancel);
        resolve(bytes);
      };
      const cancel = () => {
        port.postMessage({ cancel: id } satisfies Request);
        done(null);
      };
      active.set(id, done);
      signal.addEventListener('abort', cancel, { once: true });
      port.postMessage({ id, picture: address } satisfies Request);
    });
    if (signal.aborted || closed) return retry;
    if (!bytes) return { kind: 'unavailable', rule: 'incomplete-body' };
    const checked = checkEmojiImageDetailed(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    );
    return checked.kind === 'picture'
      ? { ...checked, validators: { etag: null, modified: null } }
      : checked;
  };
}

export function workerSlackHistory(port: MessagePort): SlackReadTransport {
  let next = 0;
  let closed = false;
  const requests = new Map<number, (outcome: SlackReadOutcome) => void>();
  port.on('message', (response: Response) => {
    if ('outcome' in response) requests.get(response.id)?.(response.outcome);
  });
  port.on('close', () => {
    closed = true;
    for (const settle of requests.values()) settle(retry);
  });
  return (request, slot, signal) =>
    new Promise((resolve) => {
      if (closed || signal.aborted) {
        resolve(retry);
        return;
      }
      const id = ++next;
      const cancel = () => {
        port.postMessage({ cancel: id } satisfies Request);
        settle(retry);
      };
      const settle = (outcome: SlackReadOutcome) => {
        requests.delete(id);
        signal.removeEventListener('abort', cancel);
        resolve(outcome);
      };
      signal.addEventListener('abort', cancel, { once: true });
      requests.set(id, settle);
      port.postMessage({ id, request, slot } satisfies Request);
    });
}
