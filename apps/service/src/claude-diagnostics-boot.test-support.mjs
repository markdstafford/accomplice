import process from 'node:process';
import { LOCAL_ACCESS_ITEM, MemorySecretStore } from '@accomplice/store';
import { boot } from '../dist/boot.js';
import {
  checkedClaudeFixture,
  reachable,
} from './claude-events.test-support.mjs';

process.once('message', async ({ bearer }) => {
  const secrets = new MemorySecretStore();
  await secrets.set(LOCAL_ACCESS_ITEM, bearer);
  let submissions = 0;
  const cutOff = new Set();
  const rejectTransport = async () => {
    throw new Error('Fixture has no provider transport');
  };
  process.exitCode = await boot('development', {
    accountHome: process.env.HOME,
    secrets,
    secretSlots: new MemorySecretStore(),
    slackFetch: rejectTransport,
    aiFetch: rejectTransport,
    claudeRuntime: reachable(
      checkedClaudeFixture(
        process.env.ACCOMPLICE_DATA_DIR,
        () => 'assistant-error',
        () => {
          submissions++;
        },
      ),
      cutOff,
    ),
    conversationFixture: {
      clock: true,
      ready(worker) {
        process.on(
          'message',
          async ({ id, command, advanceClockMs, ...sent }) => {
            try {
              if (sent.cutOff) cutOff.add(sent.cutOff);
              if (advanceClockMs !== undefined)
                await worker.advanceConversationFixtureClock(advanceClockMs);
              const result = command
                ? await worker.conversationFixture(command)
                : submissions;
              process.send({ id, result });
            } catch {
              process.send({ id, error: 'Boot fixture command failed' });
            }
          },
        );
        process.send({ ready: true });
      },
    },
  });
  process.disconnect();
});
