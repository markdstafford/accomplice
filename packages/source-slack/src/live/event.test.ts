import { describe, expect, test, vi } from 'vitest';
import type { SlackIdentity } from '@accomplice/contract';
import { fakeSocketMode, eventFrame } from '../../test/fake-slack/socket.js';
import { decodeDelivery } from './event.js';
import { createLiveSocket, type SocketCallbacks } from './socket.js';

const identity: SlackIdentity = {
  appId: 'AAPPCOMP',
  workspaceId: 'TACME',
  slackUserId: 'UPRIYA',
  workspaceDomain: 'acme',
  workspaceName: 'Acme',
  slackUserDisplayName: null,
  grantedScopes: [],
};
const frame = (event: object) => eventFrame('env1', 'Ev1', event);
const time = '1796000000.000000001';
describe('normalized live events', () => {
  test('checks authorized user independently of actor and team', () => {
    const event = frame({
      type: 'message',
      channel: 'CPUBLIC',
      user: 'UOTHER',
      ts: time,
      text: 'synthetic',
    });
    expect(decodeDelivery(event, identity)).toMatchObject({
      kind: 'event',
      event: { revision: time, kind: 'message' },
    });
    event.payload.authorizations[0]!.is_bot = true;
    expect(decodeDelivery(event, identity)).toMatchObject({
      kind: 'drop',
      reason: 'invalid-attribution',
    });
    event.payload.authorizations[0]!.is_bot = false;
    event.payload.authorizations[0]!.user_id = 'UOTHER';
    expect(decodeDelivery(event, identity)).toMatchObject({
      kind: 'drop',
      reason: 'invalid-attribution',
    });
  });
  test.each([
    [
      {
        type: 'message',
        channel: 'CONE',
        subtype: 'message_changed',
        event_ts: time,
        message: { ts: '1795999999.00', edited: { ts: time }, text: 'edit' },
      },
      'message',
    ],
    [
      {
        type: 'message',
        channel: 'CONE',
        subtype: 'message_deleted',
        event_ts: time,
        deleted_ts: '1795999999.00',
      },
      'message',
    ],
    [
      {
        type: 'message',
        channel: 'CONE',
        subtype: 'message_replied',
        event_ts: time,
        message: { ts: '1795999999.0', reply_count: 2, latest_reply: time },
      },
      'thread',
    ],
    [
      {
        type: 'reaction_removed',
        reaction: 'eyes',
        user: 'UOTHER',
        item: { type: 'message', channel: 'CONE', ts: time },
      },
      'reaction',
    ],
    [
      { type: 'member_left_channel', user: 'UPRIYA', channel: 'CONE' },
      'membership',
    ],
    [
      { type: 'group_rename', channel: { id: 'GONE', name: 'synthetic' } },
      'place',
    ],
    [{ type: 'channel_deleted', channel: 'CONE' }, 'place'],
    [
      { type: 'user_change', user: { id: 'UOTHER', real_name: 'Synthetic' } },
      'account',
    ],
    [{ type: 'tokens_revoked', tokens: { oauth: ['UPRIYA'] } }, 'revoked'],
    [{ type: 'app_uninstalled' }, 'revoked'],
  ])('decodes supported event %j', (event, kind) => {
    expect(decodeDelivery(frame(event), identity)).toMatchObject({
      kind: 'event',
      event: { kind },
    });
  });
  test('ignores other-user revocation and gaps malformed in-scope events', () => {
    expect(
      decodeDelivery(
        frame({ type: 'tokens_revoked', tokens: { oauth: ['UOTHER'] } }),
        identity,
      ),
    ).toMatchObject({ kind: 'drop', reason: 'ignored' });
    expect(
      decodeDelivery(frame({ type: 'message', channel: 'CPUBLIC' }), identity),
    ).toEqual({ kind: 'gap' });
  });
});

test('Socket Mode has no automatic or pre-hello acknowledgement on the wire', async () => {
  const mode = fakeSocketMode();
  const send = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(
      JSON.stringify({
        ok: true,
        url: 'wss://wss-primary.slack.com/link/?ticket=fake',
      }),
    ),
  );
  const callbacks: SocketCallbacks = {
    hello: vi.fn(),
    delivery: vi.fn(),
    refresh: vi.fn(),
    closed: vi.fn(),
    credential: vi.fn(),
    delayed: vi.fn(),
  };
  const socket = await createLiveSocket(send, mode.connect)(
    'xapp-synthetic',
    identity,
    callbacks,
    new AbortController().signal,
  );
  const wire = mode.sockets[0]!;
  socket.ack('no');
  expect(wire.acks).toEqual([]);
  wire.hello();
  wire.deliver('env1', 'Ev1', {
    type: 'message',
    channel: 'CPUBLIC',
    ts: time,
    text: 'synthetic',
  });
  expect(callbacks.delivery).toHaveBeenCalledOnce();
  expect(wire.acks).toEqual([]);
  socket.ack('env1');
  expect(wire.sent).toEqual(['{"envelope_id":"env1"}']);
  expect(wire.retry('env1', 'env2', 'Ev1', {}, Date.now())).toBe(false);
  wire.refresh();
  expect(callbacks.refresh).toHaveBeenCalledOnce();
  socket.close();
});
