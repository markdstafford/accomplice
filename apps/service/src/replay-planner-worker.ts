import { parentPort, workerData } from 'node:worker_threads';
import {
  prepareReplaySnapshot,
  createReplayStageReader,
  type ReplayStageRequest,
  type ReplayPreparation,
} from '@accomplice/conversations';
import { openCommittedReader } from '@accomplice/store';

const port = parentPort!;
const reader = openCommittedReader(
  (workerData as { filename: string }).filename,
);
port.on('close', () => reader.close());
const stage = createReplayStageReader();
port.on('message', (request: ReplayPreparation | ReplayStageRequest) => {
  try {
    if ('build' in request) {
      const page = reader.readCommitted((db) => stage(db, request));
      port.postMessage({ page });
    } else {
      const plan = reader.readCommitted((db) =>
        prepareReplaySnapshot(db, request),
      );
      port.postMessage({ plan });
    }
  } catch {
    // No replay data or source identifiers in error/log messages.
    port.postMessage({ failed: true });
  }
});
