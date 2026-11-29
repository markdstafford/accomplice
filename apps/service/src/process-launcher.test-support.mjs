import { LOCAL_ACCESS_ITEM, MemorySecretStore } from '@accomplice/store';
import { boot } from '../dist/boot.js';

process.once('message', async ({ accountHome, bearer, composition }) => {
  try {
    const secrets = new MemorySecretStore();
    await secrets.set(LOCAL_ACCESS_ITEM, bearer);
    process.disconnect();
    process.exitCode = await boot(composition, { accountHome, secrets });
  } catch {
    process.stderr.write('Test service launcher failed\n');
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  }
});
