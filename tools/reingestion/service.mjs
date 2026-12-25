// Reaches the service that owns a profile. A rehearsal keeps its own address and
// made-up password beside the profile. A real profile uses the login Keychain.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readInstalledBearer } from '../mac/read-installed-bearer.mjs';
import installed from '../local-service-settings.json' with { type: 'json' };

export function installedProfile() {
  return join(userInfo().homedir, 'Library/Application Support/Accomplice');
}

export async function connectInstalled({
  port = installed.DEFAULT_PORT,
  readBearer = readInstalledBearer,
  fetch = globalThis.fetch,
} = {}) {
  const bearer = await readBearer();
  if (!bearer)
    throw new Error(
      'No installed local access password. Start the installed service first.',
    );
  const request = requester(port, bearer, { fetch, installed: true });
  const health = await request('/health');
  if (health?.status !== 'ready' || health.database !== 'ok')
    throw new Error('The installed service is not ready.');
  return request;
}

export function rehearsalOf(profile) {
  const marker = join(dirname(resolve(profile)), 'rehearsal.json');
  return existsSync(marker)
    ? JSON.parse(readFileSync(marker, 'utf8'))
    : undefined;
}

async function developmentBearer() {
  const { KeychainSecretStore, LOCAL_ACCESS_ITEM } = await import(
    new URL('../../packages/store/dist/index.js', import.meta.url).href
  );
  return new KeychainSecretStore().get(LOCAL_ACCESS_ITEM);
}

export async function connect(
  profile,
  {
    fetch = globalThis.fetch,
    readDevelopmentBearer = developmentBearer,
    developmentPort = Number(
      process.env.ACCOMPLICE_PORT ?? installed.DEFAULT_PORT,
    ),
  } = {},
) {
  const rehearsal = rehearsalOf(profile);
  const bearer = rehearsal ? rehearsal.bearer : await readDevelopmentBearer();
  if (!rehearsal && !bearer)
    throw new Error(
      'No Accomplice password in the Keychain. Start the service once first.',
    );
  return requester(rehearsal?.port ?? developmentPort, bearer, { fetch });
}

function requester(port, bearer, options) {
  if (
    options.installed &&
    (!Number.isInteger(port) || port < 1 || port > 65535)
  )
    throw new Error('Invalid installed loopback port.');
  const origin = `http://127.0.0.1:${port}`;
  return async (path, method = 'GET', body) => {
    const url = new URL(origin + path);
    if (options.installed && (!path.startsWith('/') || url.origin !== origin))
      throw new Error('Invalid installed loopback request.');
    const response = await options.fetch(url.href, {
      ...(options.installed && {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      }),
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
