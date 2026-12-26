import {
  routes,
  streamQuery,
  type SnapshotRequiredReason,
  type StreamEvent,
  type ViewMarker,
  type ViewSnapshot,
} from '@accomplice/contract';
import {
  abortable,
  ApiError,
  delay,
  InvalidReplyError,
  isTemporary,
  TransportError,
  type createTransport,
  type RestClient,
} from './rest.js';

export type ViewStreamState =
  | { status: 'connecting'; heldBack: true }
  | {
      status: 'reconciling';
      heldBack: true;
      replacementSnapshot?: ViewSnapshot;
    }
  | { status: 'live'; heldBack: false }
  | {
      status: 'snapshot-required';
      heldBack: true;
      reason: SnapshotRequiredReason;
    };

export interface OpenViewStreamOptions {
  views: readonly string[];
  marker?: ViewMarker;
  onEvent(event: StreamEvent): void | Promise<void>;
  onState(state: ViewStreamState): void | Promise<void>;
}
export interface ViewStreamHandle {
  readonly marker: ViewMarker | undefined;
  readonly completion: Promise<void>;
  close(): void;
}

/** The consumer cannot reconcile a valid frame against its staged placement. */
export class ViewProjectionMismatch extends Error {}

function decodeMarker(
  marker: ViewMarker,
): readonly [string, number] | undefined {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(marker)) return;
    const value: unknown = JSON.parse(
      atob(marker.replace(/-/g, '+').replace(/_/g, '/')),
    );
    if (
      Array.isArray(value) &&
      value.length === 3 &&
      value[0] === 1 &&
      typeof value[1] === 'string' &&
      Number.isSafeInteger(value[2]) &&
      value[2] >= 0
    )
      return [value[1], value[2]];
  } catch {
    // Unrecognized marker versions must be recovered with a fresh read.
  }
}

/** True once the committed view has reached the service head of a fenced read. */
export function viewCheckpointIncludes(
  checkpoint: ViewMarker,
  read: ViewMarker,
) {
  const view = decodeMarker(checkpoint);
  const item = decodeMarker(read);
  return !!view && !!item && view[0] === item[0] && view[1] >= item[1];
}

/** Compare an item read to an invalidation without exposing marker internals to UI code. */
export function itemReadIsCurrent(
  read: ViewMarker,
  checkpoint: ViewMarker,
  invalidatedAt?: number,
) {
  const baseline = decodeMarker(checkpoint);
  const item = decodeMarker(read);
  return (
    !!baseline &&
    !!item &&
    baseline[0] === item[0] &&
    (invalidatedAt === undefined || item[1] >= invalidatedAt)
  );
}

class ApplicationError extends Error {
  constructor(readonly failure: unknown) {
    super('Stream callback failed');
  }
}

const watchdogMs = 45_000;
const maxDecodedFrame = 4 * 1024 * 1024;

// Yields one event at a time, except that neighboring removals from one read
// come together so the consumer can hide them all before anything redraws.
async function* frames(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): AsyncGenerator<readonly StreamEvent[], never, void> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let parts: string[] = [];
  let data: string[] = [];
  let size = 0;
  let skipLf = false;
  for (;;) {
    let chunk: Awaited<ReturnType<typeof reader.read>>;
    try {
      chunk = await abortable(reader.read(), signal);
    } catch {
      signal.throwIfAborted();
      throw new TransportError();
    }
    if (chunk.done) throw new TransportError();
    let decoded: string;
    try {
      decoded = decoder.decode(chunk.value, { stream: true });
    } catch {
      throw new InvalidReplyError();
    }
    if (!decoded) continue;
    if (skipLf && decoded.startsWith('\n')) decoded = decoded.slice(1);
    skipLf = false;
    let removals: StreamEvent[] = [];
    let start = 0;
    try {
      for (const match of decoded.matchAll(/\r\n|[\r\n]/g)) {
        const index = match.index;
        size += index - start + match[0].length;
        if (size > maxDecodedFrame) throw new InvalidReplyError();
        parts.push(decoded.slice(start, index));
        const line = parts.join('');
        parts = [];
        start = index + match[0].length;
        if (match[0] === '\r' && start === decoded.length) skipLf = true;
        if (line.startsWith('data:'))
          data.push(line.slice(line[5] === ' ' ? 6 : 5));
        if (line) continue;
        if (data.length) {
          let value: unknown;
          try {
            value = JSON.parse(data.join('\n'));
          } catch {
            throw new InvalidReplyError();
          }
          const parsed = routes.stream.responses[200].schema.safeParse(value);
          if (!parsed.success) throw new InvalidReplyError();
          if (parsed.data.type === 'withdrawn') removals.push(parsed.data);
          else {
            if (removals.length) yield removals;
            removals = [];
            yield [parsed.data];
          }
        }
        size = 0;
        data = [];
      }
      const remainder = decoded.slice(start);
      size += remainder.length;
      if (size > maxDecodedFrame) throw new InvalidReplyError();
      if (remainder) parts.push(remainder);
    } catch (error) {
      // A bad frame must not cost the removals that came before it.
      if (removals.length) yield removals;
      throw error;
    }
    if (removals.length) yield removals;
  }
}

export function openViewStream(
  transport: ReturnType<typeof createTransport>,
  rest: RestClient,
  options: OpenViewStreamOptions,
): ViewStreamHandle {
  const ids = [...options.views];
  const views = ids.join(',');
  if (ids.length !== views.split(',').length)
    throw new TypeError('Invalid views');
  streamQuery.parse({ views, after: options.marker });
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  let checkpoint = options.marker;
  let step = 0;

  async function apply<T>(
    callback: (value: T) => void | Promise<void>,
    value: T,
  ) {
    signal.throwIfAborted();
    try {
      await callback(value);
    } catch (error) {
      throw new ApplicationError(error);
    }
    signal.throwIfAborted();
  }
  // Waits only when the consumer does, so removals that arrive together can
  // leave the screen in one redraw. Each keeps its own position and its turn.
  async function applyTogether(events: readonly StreamEvent[]) {
    for (const event of events) {
      signal.throwIfAborted();
      try {
        const pending = options.onEvent(event);
        if (pending) await pending;
      } catch (error) {
        throw new ApplicationError(error);
      }
    }
    signal.throwIfAborted();
  }
  const state = (value: ViewStreamState) => apply(options.onState, value);
  const connecting = () => state({ status: 'connecting', heldBack: true });
  const backoff = () =>
    delay(Math.min(5_000, 100 * 2 ** Math.min(step++, 6)), signal);

  async function follow(): Promise<void> {
    const attempt = new AbortController();
    const attemptSignal = AbortSignal.any([signal, attempt.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      timer = setTimeout(() => attempt.abort(new TransportError()), watchdogMs);
    };
    let live = false;
    start();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      reader = (
        await transport.open(views, checkpoint, attemptSignal)
      ).getReader();
      clearTimeout(timer);
      await state({ status: 'reconciling', heldBack: true });
      start();
      for await (const events of frames(reader, attemptSignal)) {
        clearTimeout(timer);
        const event = events[0]!;
        if (event.type === 'withdrawn') {
          await applyTogether(events);
          start();
          continue;
        }
        if (event.type === 'snapshot-required') {
          checkpoint = undefined;
          await state({
            status: 'snapshot-required',
            heldBack: true,
            reason: event.reason,
          });
          await apply(options.onEvent, event);
          return;
        }
        await apply(options.onEvent, event);
        if (event.type === 'caught-up') {
          checkpoint = event.marker;
          if (!live) {
            await state({ status: 'live', heldBack: false });
            live = true;
            step = 0;
          }
        }
        start();
      }
    } finally {
      clearTimeout(timer);
      attempt.abort();
      void reader?.cancel().catch(() => undefined);
      reader?.releaseLock();
    }
  }

  const completion = Promise.resolve().then(async () => {
    try {
      await connecting();
      while (!signal.aborted) {
        try {
          if (checkpoint === undefined) {
            if (ids.length !== 1)
              throw new TypeError('Snapshot recovery requires a single view');
            const read = new AbortController();
            const timer = setTimeout(
              () => read.abort(new TransportError()),
              5_000,
            );
            const replacementSnapshot = await rest
              .getViewSnapshot({
                params: { viewId: ids[0]! },
                signal: AbortSignal.any([signal, read.signal]),
              })
              .finally(() => clearTimeout(timer));
            if (replacementSnapshot.viewId !== ids[0])
              throw new InvalidReplyError();
            await state({
              status: 'reconciling',
              heldBack: true,
              replacementSnapshot,
            });
            checkpoint = replacementSnapshot.marker;
          }
          await follow();
          await connecting();
          await backoff();
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof ApplicationError) {
            if (!(error.failure instanceof ViewProjectionMismatch))
              throw error.failure;
            checkpoint = undefined;
            await state({
              status: 'snapshot-required',
              heldBack: true,
              reason: 'not-replayable',
            });
            await backoff();
            continue;
          }
          if (
            !isTemporary(error) &&
            !(
              checkpoint === undefined &&
              error instanceof ApiError &&
              error.code === 'view_catching_up'
            )
          )
            throw error;
          await connecting();
          await backoff();
        }
      }
    } catch (error) {
      if (!signal.aborted)
        throw error instanceof ApplicationError ? error.failure : error;
    }
  });

  return {
    get marker() {
      return checkpoint;
    },
    completion,
    close: () => lifetime.abort(),
  };
}
