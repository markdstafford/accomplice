import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

export async function openPort() {
  const server = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Expected an IPv4 listener'));
        return;
      }
      resolve(address.port);
    });
  });
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export async function freePort(): Promise<number> {
  const server = await openPort();
  await server.close();
  return server.port;
}

export async function poll<T>(
  fn: () => Promise<T | undefined>,
  timeout = 4000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await fn();
    if (result !== undefined) return result;
    await sleep(25);
  }
  throw new Error('Service did not reach the expected state in time');
}

export function requester(port: number, bearer?: string) {
  return async (
    path: string,
    method = 'GET',
    data?: unknown,
    identity: string = randomUUID(),
  ) => {
    const headers: Record<string, string> = {};
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    if (
      method !== 'GET' &&
      (path.startsWith('/v1/config/') || path.startsWith('/v1/secrets/'))
    )
      headers['idempotency-key'] = identity;
    if (data !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers,
      body: data === undefined ? null : JSON.stringify(data),
      signal: AbortSignal.timeout(1000),
    });
    const body = await response.text();
    if (bearer && body.includes(bearer))
      throw new Error('HTTP response exposed the local credential');
    return {
      status: response.status,
      headers: response.headers,
      body,
      json: () => JSON.parse(body),
    };
  };
}

export function waitForHealth(
  request: ReturnType<typeof requester>,
  status: 'starting' | 'ready',
) {
  return poll(async () => {
    const response = await request('/health').catch((error: unknown) => {
      if (error instanceof TypeError) return undefined; // Not listening yet.
      throw error;
    });
    return response?.status === 200 && response.json().status === status
      ? response
      : undefined;
  });
}
