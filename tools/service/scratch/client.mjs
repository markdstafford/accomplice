import {
  KeychainSecretStore,
  LOCAL_ACCESS_ITEM,
} from '../../../packages/store/dist/index.js';
import { createClient } from '../../../packages/sdk/dist/index.js';

export async function scratchClient() {
  const port = Number(process.env.ACCOMPLICE_PORT ?? 43127);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Invalid service port');
  const secret = await new KeychainSecretStore().get(LOCAL_ACCESS_ITEM);
  if (!secret) throw new Error('Service bearer unavailable');
  return createClient({ baseUrl: `http://127.0.0.1:${port}`, secret });
}
