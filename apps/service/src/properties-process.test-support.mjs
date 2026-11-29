// Spawn the emitted service writer in a real process so SIGKILL drops all in-memory work.
import { DatabaseWorker } from '../dist/database-client.js';

process.once('message', async ({ filename, jobFixture }) => {
  try {
    const writer = new DatabaseWorker(
      { filename, composition: 'standard', jobFixture },
      () => {
        process.exitCode = 1;
        process.disconnect();
      },
      (event) => {
        if (
          event.event === 'commit' &&
          event.type === 'property.fixture.number'
        )
          process.send({ committed: event.outcome });
      },
    );
    if (await writer.ready) throw new Error('Writer failed to start');
    process.once('message', async () => {
      try {
        await writer.close();
      } catch {
        process.exitCode = 1;
      }
      process.disconnect();
    });
    process.send({ ready: true });
  } catch {
    process.stderr.write('Test writer launcher failed\n');
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  }
});
