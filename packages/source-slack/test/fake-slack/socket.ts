import { EventEmitter } from 'node:events';
import type WebSocket from 'ws';

export class FakeSocket extends EventEmitter {
  readyState = 1;
  loseNextAck = false;
  readonly acks: string[] = [];
  readonly sent: string[] = [];
  send(data: string, done: (error?: Error) => void) {
    if (this.loseNextAck) {
      this.loseNextAck = false;
      this.terminate();
      done(new Error('Synthetic interrupted acknowledgement'));
      return;
    }
    const frame = JSON.parse(data);
    if (
      Object.keys(frame).length !== 1 ||
      typeof frame.envelope_id !== 'string'
    )
      throw new Error('Unexpected acknowledgement frame');
    this.sent.push(data);
    this.acks.push(frame.envelope_id);
    done();
  }
  ping() {
    this.emit('pong');
  }
  terminate() {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.emit('close');
  }
  message(value: unknown) {
    if (this.readyState === 1)
      this.emit('message', Buffer.from(JSON.stringify(value)), false);
  }
  hello(app = 'AAPPCOMP') {
    this.message({ type: 'hello', connection_info: { app_id: app } });
  }
  refresh() {
    this.message({ type: 'disconnect', reason: 'refresh_requested' });
  }
  deliver(envelope: string, id: string, event: object, at = Date.now()) {
    this.message(eventFrame(envelope, id, event, at));
  }
  retry(
    previous: string,
    envelope: string,
    id: string,
    event: object,
    at: number,
  ) {
    if (this.acks.includes(previous)) return false;
    this.deliver(envelope, id, event, at);
    return true;
  }
}

export function fakeSocketMode() {
  const sockets: FakeSocket[] = [];
  return {
    sockets,
    connect: (url: URL) => {
      if (url.protocol !== 'wss:')
        throw new Error('Unexpected fake socket URL');
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
  };
}

export function eventFrame(
  envelope: string,
  eventId: string,
  event: object,
  at = Date.now(),
) {
  return {
    type: 'events_api',
    envelope_id: envelope,
    accepts_response_payload: false,
    payload: {
      type: 'event_callback',
      api_app_id: 'AAPPCOMP',
      team_id: 'TACME',
      authorizations: [{ team_id: 'TACME', user_id: 'UPRIYA', is_bot: false }],
      event_id: eventId,
      event_time: Math.floor(at / 1000),
      event,
    },
  };
}
