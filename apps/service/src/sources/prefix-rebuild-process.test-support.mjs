import { LOCAL_ACCESS_ITEM, MemorySecretStore } from '@accomplice/store';
import { boot } from '../../dist/boot.js';

// The default stream work clock is this thread's CPU time. A test can arm
// a one-shot overrun: the next budget check after the next stream start
// sees the budget exhausted, and every later reading moves normally.
const cpuMs = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};
let overrun = 0;
let offset = 0;
const liveWorkNow = () => {
  if (overrun && --overrun === 0) offset += 1_000;
  return cpuMs() + offset;
};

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
      liveWorkNow,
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
              if (command.kind === 'overrun-next-stream') {
                overrun = 2;
                process.send({ kind: 'reply', id, value: null });
                return;
              }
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
