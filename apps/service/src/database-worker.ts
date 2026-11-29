import { parentPort, workerData } from 'node:worker_threads';
import { ApplicationDatabase, ConfigurationStore } from '@accomplice/store';
import type {
  DatabaseStartup,
  Request,
  Response,
} from './database-protocol.js';
import { composeNamespaces } from './namespaces.js';

const port = parentPort;
if (!port) throw new Error('Database worker requires a parent');

function send(message: Response): void {
  port!.postMessage(message);
}

function start({ filename, composition }: DatabaseStartup): void {
  let database: ApplicationDatabase | undefined;
  let stage: 'registry' | 'database' | 'migration' = 'registry';
  try {
    const registry = composeNamespaces(composition);
    stage = 'database';
    const db = (database = new ApplicationDatabase(filename));
    stage = 'migration';
    db.migrate();
    const config = new ConfigurationStore(db, registry);
    port!.on('message', (request: Request) => {
      if ('close' in request) {
        db.close();
        port!.close();
        return;
      }

      const { id, operation } = request;
      try {
        let value: Extract<Response, { type: 'result' }>['value'];
        switch (operation.op) {
          case 'probe':
            db.probe();
            value = true;
            break;
          case 'list':
            value = config.list(operation.namespace);
            break;
          case 'put':
            value = config.put(
              operation.namespace,
              operation.key,
              operation.value,
              operation.updatedAtMs,
            );
            break;
        }
        send({ type: 'result', id, value });
      } catch {
        send({ type: 'storage_unavailable', id });
      }
    });
    send({ type: 'ready' });
  } catch {
    try {
      database?.close();
    } finally {
      send({ type: 'startup_failed', stage });
      port!.close();
    }
  }
}

start(workerData as DatabaseStartup);
