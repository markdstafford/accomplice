import type { MessagePort } from 'node:worker_threads';
import {
  slackReadRequest,
  type SlackReadOutcome,
  type SlackReadRequest,
  type SlackReadTransport,
} from '@accomplice/source-slack';

type Request =
  { id: number; request: SlackReadRequest; slot: string } | { cancel: number };
type Response = { id: number; outcome: SlackReadOutcome };
const retry = { kind: 'retry' } as const;

// Only this main-thread endpoint can read the private user slot. The worker
// receives validated page data or safe outcomes, never credential bytes.
export function serveSlackHistory(
  port: MessagePort,
  transport: SlackReadTransport,
) {
  const active = new Map<number, AbortController>();
  port.on('message', (message: Request) => {
    if ('cancel' in message) {
      active.get(message.cancel)?.abort();
      return;
    }
    if (!Number.isSafeInteger(message.id) || active.has(message.id)) return;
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

export function workerSlackHistory(port: MessagePort): SlackReadTransport {
  let next = 0;
  let closed = false;
  const requests = new Map<number, (outcome: SlackReadOutcome) => void>();
  port.on('message', ({ id, outcome }: Response) =>
    requests.get(id)?.(outcome),
  );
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
