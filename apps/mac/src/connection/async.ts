import { ApiError, TransportError } from '@accomplice/sdk';

export class Deadline extends Error {}

export const transientRead = (error: unknown) =>
  error instanceof Deadline ||
  error instanceof TransportError ||
  (error instanceof ApiError &&
    (error.code === 'starting' || error.code === 'storage_unavailable'));

export async function retryContentRead<T>(
  signal: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
  retries = Infinity,
): Promise<T> {
  for (let retry = 0; ; retry++) {
    const attempt = new AbortController();
    try {
      return await bounded(
        AbortSignal.any([signal, attempt.signal]),
        5_000,
        run,
      );
    } catch (error) {
      // A parallel Settings read may still have siblings in flight.
      attempt.abort();
      if (signal.aborted || retry >= retries || !transientRead(error))
        throw error;
      await delay(Math.min(100 * 2 ** retry, 2_000), signal);
    }
  }
}

export function wait<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    void promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}

export async function bounded<T>(
  parent: AbortSignal,
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const timer = new AbortController();
  const signal = AbortSignal.any([parent, timer.signal]);
  const id = setTimeout(() => timer.abort(new Deadline()), ms);
  try {
    signal.throwIfAborted();
    return await wait(run(signal), signal);
  } finally {
    clearTimeout(id);
  }
}

export function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(id);
      reject(signal.reason);
    };
    const id = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

export function paintStarting(signal: AbortSignal): Promise<void> {
  if (typeof requestAnimationFrame !== 'function' || document.hidden)
    return delay(0, signal);
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        signal.removeEventListener('abort', abort);
        resolve();
      });
    });
    const abort = () => {
      cancelAnimationFrame(frame);
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}
