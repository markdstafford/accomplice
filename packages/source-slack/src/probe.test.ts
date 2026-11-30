import { afterAll, afterEach, expect, test, vi } from 'vitest';
import { fakeSlack, pair } from '../test/fake-slack/index.js';
import { createSlackValidator } from './validation.js';

const fakeSocket = vi.hoisted(() => ({
  connected: undefined as ((options: object) => void) | undefined,
  reply: undefined as string | undefined,
  closed: vi.fn(),
}));

vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    default: class extends EventEmitter {
      constructor(_url: URL, options: object) {
        super();
        fakeSocket.connected?.(options);
        if (fakeSocket.reply !== undefined)
          queueMicrotask(() =>
            this.emit('message', Buffer.from(fakeSocket.reply!), false),
          );
      }
      terminate() {
        fakeSocket.closed();
      }
    },
  };
});

const slack = fakeSlack();
afterAll(slack.close);
afterEach(() => {
  fakeSocket.connected = undefined;
  fakeSocket.reply = undefined;
  fakeSocket.closed.mockClear();
});
test.each([
  ['{"type":"hello","connection_info":{"app_id":"AAPPCOMP"}}', 'verified'],
  ['{"type":"hello","connection_info":{}}', 'check-deferred'],
  ['broken-json', 'check-deferred'],
])('closes the production probe after receiving %s', async (reply, outcome) => {
  fakeSocket.reply = reply;
  fakeSocket.connected = (options) =>
    expect(options).toMatchObject({
      followRedirects: false,
      maxPayload: 65536,
    });
  const result = await createSlackValidator({ fetch: slack.send })(pair, {
    signal: new AbortController().signal,
  });
  expect(result.outcome).toBe(outcome);
  expect(fakeSocket.closed).toHaveBeenCalledOnce();
});
test('terminates a pending socket when the check is canceled', async () => {
  const abort = new AbortController();
  let ready!: () => void;
  const connected = new Promise<void>((resolve) => {
    ready = resolve;
  });
  fakeSocket.connected = ready;
  const check = createSlackValidator({ fetch: slack.send })(pair, {
    signal: abort.signal,
  });
  await connected;
  abort.abort();
  expect(await check).toMatchObject({ outcome: 'check-deferred' });
  expect(fakeSocket.closed).toHaveBeenCalledOnce();
});
