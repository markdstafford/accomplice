import { parentPort, workerData } from 'node:worker_threads';
import {
  prepareReplaySnapshot,
  type ReplayPreparation,
} from '@accomplice/conversations';
import { openCommittedReader } from '@accomplice/store';

const port = parentPort!;
const reader = openCommittedReader(
  (workerData as { filename: string }).filename,
);
port.on('close', () => reader.close());
port.on('message', (request: ReplayPreparation) => {
  try {
    const plan = reader.readCommitted((db) =>
      prepareReplaySnapshot(db, request),
    );
    port.postMessage({ plan });
  } catch {
    // No replay data or source identifiers in error/log messages.
    port.postMessage({ failed: true });
  }
});
