// Reaches the service that owns a profile. A rehearsal keeps its own address and
// made-up password beside the profile. A real profile uses the login Keychain.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export function rehearsalOf(profile) {
  const marker = join(dirname(resolve(profile)), 'rehearsal.json');
  return existsSync(marker)
    ? JSON.parse(readFileSync(marker, 'utf8'))
    : undefined;
}

export async function connect(profile) {
  const rehearsal = rehearsalOf(profile);
  let bearer = rehearsal?.bearer;
  if (!rehearsal) {
    const { KeychainSecretStore, LOCAL_ACCESS_ITEM } = await import(
      new URL('../../packages/store/dist/index.js', import.meta.url).href
    );
    bearer = await new KeychainSecretStore().get(LOCAL_ACCESS_ITEM);
    if (!bearer)
      throw new Error(
        'No Accomplice password in the Keychain. Start the service once first.',
      );
  }
  const port = rehearsal?.port ?? Number(process.env.ACCOMPLICE_PORT ?? 43127);
  return async (path, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        authorization: 'Bearer ' + bearer,
        ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }),
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${method} ${path} answered ${response.status}`);
    return text ? JSON.parse(text) : undefined;
  };
}
