import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { marker } from '../../../packages/contract/dist/index.js';
import { scratchClient } from './client.mjs';

try {
  const file = process.argv[2];
  const client = await scratchClient();
  let saved;
  if (file) {
    saved = await readFile(file, 'utf8').then(
      (value) => marker.parse(value),
      (error) => {
        if (error.code !== 'ENOENT') throw error;
      },
    );
  }
  const stream = client.openViewStream({
    views: ['scratch'],
    ...(saved ? { marker: saved } : {}),
    async onState(state) {
      if (state.status === 'snapshot-required') {
        if (file) await rm(file, { force: true });
        console.log(state.status, state.reason);
      } else if (state.status === 'reconciling' && state.replacementSnapshot) {
        console.log('snapshot', state.replacementSnapshot.count);
      }
    },
    async onEvent(event) {
      if (event.type === 'caught-up' && file) {
        const temp = file + '.' + randomUUID();
        try {
          await writeFile(temp, event.marker, { mode: 0o600, flag: 'wx' });
          await rename(temp, file);
        } finally {
          await rm(temp, { force: true });
        }
      } else if (event.type !== 'caught-up' && event.type !== 'heartbeat') {
        console.log(event.type, event.position);
      }
    },
  });
  process.once('SIGINT', stream.close);
  process.once('SIGTERM', stream.close);
  await stream.completion;
} catch {
  console.error('Could not follow the development scratch view.');
  process.exitCode = 1;
}
