import { setTimeout as sleep } from 'node:timers/promises';

// Undefined means "not yet". Probe failures are not evidence of an unsettled
// state and propagate immediately. Probes that do I/O can use the abort signal.
export async function waitFor<T>(
  probe: (signal: AbortSignal) => T | undefined | Promise<T | undefined>,
  {
    deadlineMs,
    intervalMs,
    description,
  }: { deadlineMs: number; intervalMs: number; description: string },
): Promise<T> {
  const abort = new AbortController();
  const timeout = new Error(
    `Timed out after ${deadlineMs} ms waiting for ${description}`,
  );
  const expired = sleep(deadlineMs, undefined, { signal: abort.signal }).then(
    () => {
      throw timeout;
    },
  );
  const poll = async () => {
    while (!abort.signal.aborted) {
      const result = await probe(abort.signal);
      abort.signal.throwIfAborted();
      if (result !== undefined) return result;
      await sleep(intervalMs, undefined, { signal: abort.signal });
    }
    throw timeout;
  };
  try {
    return await Promise.race([poll(), expired]);
  } finally {
    abort.abort();
  }
}
