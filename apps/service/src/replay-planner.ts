import { Worker } from 'node:worker_threads';
import type {
  ReplayPlanner,
  ReplayStagePlanner,
  ReplayStageRequest,
} from '@accomplice/conversations';

type Reply = {
  plan?: Awaited<ReturnType<ReplayPlanner>>;
  page?: Awaited<ReturnType<ReplayStagePlanner>>;
  failed?: boolean;
};

/** Separate committed readers keep legacy graph planning off the SQLite
 * writer event loop. A reply never queues behind a bulk prefix calculation. */
export function replayPlanner(filename: string) {
  type Lane = Parameters<ReplayPlanner>[1];
  const threads = new Map<Lane, Worker>();
  const busy = new Set<Lane>();
  const terminating = new Set<Promise<number>>();
  let closed = false;
  function retire(lane: Lane, thread: Worker) {
    if (threads.get(lane) !== thread) return;
    threads.delete(lane);
    const stopped = thread.terminate();
    terminating.add(stopped);
    void stopped.then(
      () => terminating.delete(stopped),
      () => terminating.delete(stopped),
    );
  }
  async function prepareInReader(
    request: Parameters<ReplayPlanner>[0] | ReplayStageRequest,
    lane: Lane,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    if (closed || busy.has(lane)) throw new Error('Replay planner unavailable');
    let thread = threads.get(lane);
    if (!thread) {
      thread = new Worker(
        new URL('./replay-planner-worker.js', import.meta.url),
        { workerData: { filename } },
      );
      threads.set(lane, thread);
      const opened = thread;
      opened.on('error', () => retire(lane, opened));
      opened.once('exit', () => {
        if (threads.get(lane) === opened) threads.delete(lane);
      });
    }
    const worker = thread;
    busy.add(lane);
    try {
      return await new Promise<Reply>((resolve, reject) => {
        function cleanup() {
          signal.removeEventListener('abort', cancelled);
          worker.off('message', message);
          worker.off('error', failed);
          worker.off('exit', failed);
        }
        function cancelled() {
          cleanup();
          retire(lane, worker);
          reject(signal.reason);
        }
        function failed() {
          cleanup();
          retire(lane, worker);
          reject(new Error('Replay reader exited'));
        }
        function message(reply: Reply) {
          cleanup();
          if (reply.failed) reject(new Error('Replay preparation failed'));
          else resolve(reply);
        }
        signal.addEventListener('abort', cancelled, { once: true });
        worker.once('message', message);
        worker.once('error', failed);
        worker.once('exit', failed);
        try {
          worker.postMessage(request);
        } catch {
          failed();
        }
      });
    } finally {
      busy.delete(lane);
    }
  }
  const prepare: ReplayPlanner = async (request, lane, signal) =>
    (await prepareInReader(request, lane, signal)).plan;
  const stage: ReplayStagePlanner = async (request, signal) =>
    (await prepareInReader(request, 'refresh', signal)).page;
  return {
    prepare,
    stage,
    async close() {
      closed = true;
      for (const [lane, thread] of threads) retire(lane, thread);
      await Promise.all(terminating);
    },
  };
}
