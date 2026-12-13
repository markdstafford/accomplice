import { LOCAL_ACCESS_ITEM, MemorySecretStore } from '@accomplice/store';
import { boot } from '../../dist/boot.js';

process.once('message', async ({ accountHome, bearer }) => {
  try {
    const secrets = new MemorySecretStore();
    await secrets.set(LOCAL_ACCESS_ITEM, bearer);
    process.exitCode = await boot('development', {
      accountHome,
      secrets,
      slackFetch: async () => {
        throw new Error('Unexpected Slack call in settled rebuild fixture');
      },
      aiFetch: async () => {
        throw new Error('Unexpected model call in rebuild fixture');
      },
      prefixRebuildFixture: {
        trace: (trace) => process.send({ kind: 'trace', trace }),
        rest: {
          trace(event, reply) {
            if (event.kind === 'admitted') {
              reply.raw.setHeader('x-fixture-view-head', String(event.head));
              reply.raw.setHeader(
                'x-fixture-first-head',
                String(event.firstHead),
              );
            }
            process.send({ kind: 'read', event });
          },
        },
        ready(worker) {
          process.on('message', async ({ id, command }) => {
            try {
              const value = await worker.conversationFixture(command);
              process.send({ kind: 'reply', id, value });
            } catch (error) {
              process.send({ kind: 'reply', id, error: error.message });
            }
          });
          process.send({ kind: 'ready' });
        },
      },
    });
  } catch (error) {
    process.stderr.write('Rebuild fixture failed: ' + error.message + '\n');
    process.exitCode = 1;
  } finally {
    if (process.connected) process.disconnect();
  }
});
