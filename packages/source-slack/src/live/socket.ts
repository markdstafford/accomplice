import { monotonicMilliseconds } from '@accomplice/sources';
import WebSocket from 'ws';
import type { AccessIssue, SlackIdentity } from '@accomplice/contract';
import { decodeDelivery, type Delivery } from './event.js';
import { socketModeUrl } from '../validation.js';
import { retryAfter } from '../read.js';

export type LiveSocket = {
  close(): void;
  ack(envelopeId: string): void;
  coveragePoint(): { wall: number; mono: number };
};
export type SocketCallbacks = {
  hello(): void;
  delivery(delivery: Delivery): void;
  refresh(): void;
  closed(): void;
  credential(issue: AccessIssue): void;
  delayed(until: number | null): void;
  ackFailed?(): void;
};
export type OpenLiveSocket = (
  token: string,
  identity: SlackIdentity,
  callbacks: SocketCallbacks,
  stop: AbortSignal,
) => Promise<LiveSocket>;
const maximum = 1024 * 1024;
const asObject = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export function createLiveSocket(
  send: typeof fetch = fetch,
  connect: (url: URL) => WebSocket = (url) =>
    new WebSocket(url, {
      followRedirects: false,
      maxPayload: maximum,
      perMessageDeflate: false,
      handshakeTimeout: 10_000,
    }),
): OpenLiveSocket {
  return async (token, identity, callbacks, stop) => {
    if (!/^xapp-[\x21-\x7e]{1,4091}$/.test(token)) {
      callbacks.credential({ code: 'invalid-token', credentialRole: 'app' });
      throw new Error('Slack app credential unavailable');
    }
    const response = await send('https://slack.com/api/apps.connections.open', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([stop, AbortSignal.timeout(10_000)]),
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/x-www-form-urlencoded',
      },
    });
    if (response.status === 429) {
      void response.body?.cancel().catch(() => {});
      callbacks.delayed(
        retryAfter(response.headers.get('retry-after'), Date.now()),
      );
      throw new Error('Slack socket open delayed');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Slack socket open incomplete');
    let opened: Record<string, unknown>;
    try {
      let bytes = 0;
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 64 * 1024)
          throw new Error('Slack socket response too large');
        chunks.push(value);
      }
      opened = asObject(JSON.parse(Buffer.concat(chunks).toString()));
    } finally {
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (opened.ok !== true || !response.ok) {
      if (opened.error === 'ratelimited')
        callbacks.delayed(
          retryAfter(response.headers.get('retry-after'), Date.now()),
        );
      else if (
        [
          'invalid_auth',
          'invalid_token',
          'token_revoked',
          'token_expired',
          'not_authed',
        ].includes(String(opened.error))
      )
        callbacks.credential({ code: 'token-revoked', credentialRole: 'app' });
      else if (opened.error === 'socket_mode_disabled')
        callbacks.credential({
          code: 'socket-mode-disabled',
          credentialRole: 'app',
        });
      else if (opened.error === 'missing_scope')
        callbacks.credential({
          code: 'missing-scopes',
          credentialRole: 'app',
          missingScopes: ['connections:write'],
        });
      throw new Error('Slack socket open unavailable');
    }
    const url = socketModeUrl(opened.url);
    if (
      !url ||
      (opened.team_id !== undefined &&
        opened.team_id !== identity.workspaceId) ||
      (opened.app_id !== undefined && opened.app_id !== identity.appId)
    )
      throw new Error('Unexpected Slack socket destination');
    stop.throwIfAborted();
    const socket = connect(url);
    let trusted = false;
    let closed = false;
    let last = performance.now();
    let point = { wall: Date.now(), mono: monotonicMilliseconds() };
    const observed = () => {
      last = performance.now();
      point = { wall: Date.now(), mono: monotonicMilliseconds() };
    };
    function close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      stop.removeEventListener('abort', close);
      socket.terminate();
      callbacks.closed();
    }
    const timer = setInterval(() => {
      if (performance.now() - last > (trusted ? 30_000 : 10_000)) close();
      else if (trusted && socket.readyState === WebSocket.OPEN) socket.ping();
    }, 5_000);
    timer.unref();
    socket.on('error', close);
    socket.once('close', close);
    socket.on('pong', observed);
    socket.on('message', (data, binary) => {
      if (closed) return;
      observed();
      try {
        const bytes = Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data as Buffer);
        if (binary || bytes.length > maximum) {
          close();
          return;
        }
        const message = asObject(JSON.parse(bytes.toString()));
        if (!trusted) {
          const info = asObject(message.connection_info);
          if (
            message.type !== 'hello' ||
            info.app_id !== identity.appId ||
            (info.team_id !== undefined &&
              info.team_id !== identity.workspaceId)
          ) {
            close();
            return;
          }
          trusted = true;
          callbacks.hello();
        } else if (message.type === 'disconnect') {
          if (
            message.reason === 'warning' ||
            message.reason === 'refresh_requested'
          )
            callbacks.refresh();
          else close();
        } else if (message.type === 'events_api')
          callbacks.delivery(decodeDelivery(message, identity));
        else if (message.type !== 'hello') callbacks.delivery({ kind: 'gap' });
      } catch {
        close();
      }
    });
    stop.addEventListener('abort', close, { once: true });
    return {
      close,
      coveragePoint: () => point,
      ack(envelopeId) {
        if (closed || !trusted || socket.readyState !== WebSocket.OPEN) return;
        // No SDK auto-ack: this is the only wire path that sends acknowledgements.
        socket.send(JSON.stringify({ envelope_id: envelopeId }), (error) => {
          if (error) {
            callbacks.ackFailed?.();
            close();
          }
        });
      },
    };
  };
}
