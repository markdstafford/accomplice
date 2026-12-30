import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { waitFor } from './wait-for.test-support.js';

export const serviceStateDeadlineMs = 10_000;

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

export function requester(port: number, bearer?: string) {
  return async (
    path: string,
    method = 'GET',
    data?: unknown,
    identity: string = randomUUID(),
    signal?: AbortSignal,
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
      signal: signal ?? AbortSignal.timeout(serviceStateDeadlineMs),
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
  return waitFor(
    async (signal) => {
      const response = await request(
        '/health',
        'GET',
        undefined,
        undefined,
        signal,
      ).catch((error: unknown) => {
        if (connectionRefused(error)) return undefined; // Not listening yet.
        throw error;
      });
      return response?.status === (status === 'ready' ? 200 : 503) &&
        response.json().status === status
        ? response
        : undefined;
    },
    {
      deadlineMs: serviceStateDeadlineMs,
      intervalMs: 50,
      description: `service health: ${status}`,
    },
  );
}

export function connectionRefused(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    (error.cause as NodeJS.ErrnoException | undefined)?.code === 'ECONNREFUSED'
  );
}
