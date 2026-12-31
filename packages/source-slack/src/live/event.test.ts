import { describe, expect, test, vi } from 'vitest';
import type { SlackIdentity } from '@accomplice/contract';
import { fakeSocketMode, eventFrame } from '../../test/fake-slack/socket.js';
import { decodeDelivery } from './event.js';
import { createLiveSocket, type SocketCallbacks } from './socket.js';
import { slackMember, slackMessage } from '../read.js';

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
  test.each(['user_change', 'team_join'])(
    'projects unused custom fields out of %s only',
    (type) => {
      const profile = {
        display_name: 'Local label',
        email: 'test@example.org',
        team: 'TACME',
      };
      const user = { id: 'UOTHER', deleted: true, profile };
      for (const fields of [
        { XTEST: { value: ['unsupported'] } },
        [{ value: 'unused' }],
        { XTEST: { value: 'also omitted' } },
      ]) {
        const event = {
          type,
          user: { ...user, profile: { ...profile, fields } },
        };
        const decoded = decodeDelivery(frame(event), identity);
        expect(
          decoded.kind === 'event' &&
            decoded.event.kind === 'account' &&
            decoded.event.member,
        ).toEqual(user);
      }
      expect(
        slackMember.safeParse({
          ...user,
          profile: { fields: [{ value: 'unsupported' }] },
        }).success,
      ).toBe(false);
      for (const invalid of [
        { id: 'bad id' },
        { deleted: 'yes' },
        { profile: null },
        { profile: { email: 7 } },
        { profile: { bot_id: 'bad id', fields: 42 } },
      ]) {
        expect(
          decodeDelivery(
            frame({ type, user: { ...user, ...invalid } }),
            identity,
          ),
        ).toMatchObject({ kind: 'gap', eventFamily: 'other-known-event' });
      }
    },
  );
  test('ignores other-user revocation and gaps malformed in-scope events', () => {
    expect(
      decodeDelivery(
        frame({ type: 'tokens_revoked', tokens: { oauth: ['UOTHER'] } }),
        identity,
      ),
    ).toMatchObject({ kind: 'drop', reason: 'ignored' });
    expect(
      decodeDelivery(frame({ type: 'message', channel: 'CPUBLIC' }), identity),
    ).toMatchObject({
      kind: 'gap',
      cause: 'rejected-known-event',
      rejectionSite: 'decoder',
      eventFamily: 'other-known-event',
    });
  });
});

const copy = {
  type: 'message',
  user: 'UOTHER',
  ts: time,
  text: ' A plain message ',
};
const localePair = (
  next: Record<string, unknown> = {},
  previous: Record<string, unknown> = {},
  wrapper: Record<string, unknown> = {},
) => ({
  type: 'message',
  subtype: 'message_changed',
  channel: 'CONE',
  hidden: true,
  ts: '1796000100.000',
  event_ts: '1796000100.00001',
  message: { ...copy, locale: 'en-US', ...next },
  previous_message: { ...copy, ...previous },
  ...wrapper,
});

test('decodes sparse and explicitly empty locale pairs without a revision or shared-parser relaxation', () => {
  const explicit = {
    channel: 'CONE',
    files: [],
    reactions: [],
    reply_count: 0,
  };
  for (const pair of [
    localePair(),
    localePair({}, { locale: 'fr' }),
    localePair(
      { ...explicit, locale: undefined },
      { ...explicit, locale: 'en-US' },
    ),
  ]) {
    expect(slackMessage.safeParse(pair).success).toBe(false);
    const input = frame(JSON.parse(JSON.stringify(pair)));
    expect(decodeDelivery(input, identity)).toEqual({
      kind: 'event',
      envelopeId: 'env1',
      event: {
        kind: 'locale-candidate',
        eventId: 'Ev1',
        time: input.payload.event_time * 1000,
        place: 'CONE',
        ts: time,
        user: 'UOTHER',
        text: copy.text,
      },
    });
    input.payload.api_app_id = 'AOTHER';
    expect(decodeDelivery(input, identity)).toMatchObject({
      kind: 'drop',
      reason: 'invalid-attribution',
    });
  }
});

test.each([
  ['files', []],
  ['reactions', []],
  ['reply_count', 0],
] as const)(
  'rejects one-sided %s even when explicit evidence is empty',
  (field, value) => {
    for (const pair of [
      localePair({ [field]: value }),
      localePair({}, { [field]: value }),
    ])
      expect(decodeDelivery(frame(pair), identity)).toMatchObject({
        kind: 'gap',
        cause: 'rejected-known-event',
        rejectionSite: 'decoder',
        eventFamily: 'changed-message',
      });
  },
);

test.each([
  localePair({}, {}, { message: null }),
  localePair({ text: copy.text.trim() }),
  localePair({}, { locale: 'en-US' }),
  localePair({ locale: null }),
  localePair({ locale: ' ' }),
  localePair({ ts: '1796000000.0000000010' }),
  localePair({ user: 'UOTHER2' }),
  localePair({ channel: 'CONE' }),
  localePair({ channel: 'CTWO' }, { channel: 'CTWO' }),
  localePair({ hidden: true }),
  localePair({}, { hidden: null }),
  localePair({ deleted: true }),
  localePair({}, { is_deleted: true }),
  localePair({}, {}, { deleted: true }),
  localePair({}, {}, { hidden: 'true' }),
  localePair({ edited: null }),
  localePair({}, { edited: { ts: time } }),
  localePair({ unknown: true }, { unknown: true }),
  localePair({}, {}, { unknown: true }),
  localePair({ bot_id: 'BAPP' }, { bot_id: 'BAPP' }),
  localePair({ thread_ts: time }, { thread_ts: time }),
  localePair({ latest_reply: time }, { latest_reply: time }),
  localePair({ files: null }, { files: null }),
  localePair({ reactions: ['eyes'] }, { reactions: ['eyes'] }),
  localePair({ reply_count: 1 }, { reply_count: 1 }),
  localePair({ text: 'Hello <@UPRIYA>' }, { text: 'Hello <@UPRIYA>' }),
  localePair({ text: 'https://example.org' }, { text: 'https://example.org' }),
])('rejects ambiguous locale evidence %j', (event) => {
  expect(decodeDelivery(frame(event), identity)).toMatchObject({
    kind: 'gap',
    cause: 'rejected-known-event',
    rejectionSite: 'decoder',
    eventFamily: 'changed-message',
  });
});

test('refreshes only the proven thread address for an unedited rich reply', () => {
  const prior = {
    ...copy,
    bot_id: 'BAPP',
    thread_ts: '1795999900.00',
    blocks: [{ type: 'rich_text' }],
    metadata: { arbitrary: true },
  };
  const next = { ...prior, attachments: [{ fallback: 'Untrusted fallback' }] };
  const pair = {
    ...localePair(),
    channel_type: 'channel',
    message: next,
    previous_message: prior,
  };
  const broadcast = {
    ...prior,
    subtype: 'thread_broadcast',
    root: { ts: prior.thread_ts },
  };
  for (const input of [
    pair,
    { ...pair, previous_message: next },
    { ...pair, message: broadcast, previous_message: broadcast },
  ]) {
    const wire = frame(input);
    expect(decodeDelivery(wire, identity)).toEqual({
      kind: 'event',
      envelopeId: 'env1',
      event: {
        kind: 'refresh-thread',
        place: 'CONE',
        root: prior.thread_ts,
        eventId: 'Ev1',
        time: wire.payload.event_time * 1000,
      },
    });
    expect(slackMessage.safeParse(input).success).toBe(false);
  }
  const standalone = { ...copy, blocks: prior.blocks };
  expect(
    decodeDelivery(
      frame({ ...pair, message: standalone, previous_message: standalone }),
      identity,
    ),
  ).toMatchObject({
    kind: 'event',
    event: { kind: 'refresh-thread', root: copy.ts },
  });
  for (const change of [
    { user: 'UOTHER2' },
    { ts: '1795999900.01' },
    { text: 'different' },
    { thread_ts: '1795999200.00' },
    { hidden: true },
    { deleted: true },
    { files: [{ name: 'report' }] },
    { blocks: [] },
    { unknown: true },
    { attachments: 'malformed' },
    { channel: 'COTHER' },
    { edited: null },
  ]) {
    expect(
      decodeDelivery(
        frame({ ...pair, message: { ...next, ...change } }),
        identity,
      ),
    ).toMatchObject({ kind: 'gap' });
  }
  for (const invalid of [
    { thread_ts: '1796000200.00' },
    { channel: 'COTHER' },
    { is_deleted: true },
    { subtype: 'channel_leave' },
    { reply_count: -1 },
    { files: 'malformed' },
  ]) {
    expect(
      decodeDelivery(
        frame({
          ...pair,
          message: { ...next, ...invalid },
          previous_message: { ...prior, ...invalid },
        }),
        identity,
      ),
    ).toMatchObject({ kind: 'gap' });
  }
});

test('refreshes an unedited bot message with a language annotation only', () => {
  const original = {
    type: 'message',
    subtype: 'bot_message',
    bot_id: 'BAPP',
    app_id: 'AAPP',
    ts: time,
    thread_ts: '1795999900.00',
    text: 'Synthetic bot update',
    blocks: [{ type: 'rich_text' }],
    icons: { image_48: 'synthetic' },
  };
  const changed = { ...original, language: { code: 'en' } };
  const pair = {
    ...localePair(),
    channel_type: 'channel',
    previous_message: original,
    message: changed,
  };
  for (const input of [
    pair,
    { ...pair, previous_message: changed, message: original },
  ]) {
    const wire = frame(input);
    expect(decodeDelivery(wire, identity)).toEqual({
      kind: 'event',
      envelopeId: 'env1',
      event: {
        kind: 'refresh-thread',
        place: 'CONE',
        root: original.thread_ts,
        eventId: 'Ev1',
        time: wire.payload.event_time * 1000,
      },
    });
  }
  for (const change of [
    { text: 'A different message' },
    { bot_id: 'BOTHER' },
    { app_id: 'AOTHER' },
    { user: 'UOTHER' },
    { team: 'TOTHER' },
    { locale: 'fr' },
    { metadata: {} },
    { thread_ts: time },
    { unknown: 1 },
    { subtype: 'channel_leave' },
  ]) {
    expect(
      decodeDelivery(
        frame({ ...pair, message: { ...changed, ...change } }),
        identity,
      ),
    ).toMatchObject({ kind: 'gap' });
  }
});

const changed = (
  message: object,
  previous_message: object,
  wrapper: object = {},
) => ({
  type: 'message',
  subtype: 'message_changed',
  channel: 'CONE',
  channel_type: 'channel',
  event_ts: '1796000100.00001',
  message,
  previous_message,
  ...wrapper,
});
const root = { ...copy, thread_ts: time, reply_count: 2 };
const hostile = 'Invented private wording';

test.each([
  [
    'a deleted thread root',
    changed(
      { ...root, subtype: 'tombstone', user: 'USLACKBOT', hidden: true },
      root,
    ),
    {
      eventType: 'message',
      subtype: 'message_changed',
      messageType: 'tombstone',
      problems: expect.arrayContaining([
        { field: 'message.hidden', code: 'added' },
        { field: 'message.subtype', code: 'added' },
        { field: 'message.subtype', code: 'invalid_value' },
        { field: 'message.user', code: 'changed' },
      ]),
    },
  ],
  [
    'a deleted reply',
    changed({ ...root, reply_count: 1 }, root),
    {
      eventType: 'message',
      subtype: 'message_changed',
      problems: [{ field: 'message.reply_count', code: 'changed' }],
    },
  ],
  [
    'names and types Slack has not documented',
    changed(
      { ...copy, subtype: hostile, [hostile]: hostile },
      { ...copy, subtype: hostile },
    ),
    {
      eventType: 'message',
      subtype: 'message_changed',
      messageType: 'other',
      previousMessageType: 'other',
      problems: expect.arrayContaining([
        { field: 'message.other', code: 'added' },
      ]),
    },
  ],
  [
    'an edit with a malformed field',
    changed({ ...copy, user: null, edited: { ts: time } }, copy),
    {
      eventType: 'message',
      subtype: 'message_changed',
      problems: [{ field: 'message.user', code: 'invalid_type' }],
    },
  ],
  [
    'another known event',
    { type: 'member_joined_channel', channel: 'CONE', name: hostile },
    {
      eventType: 'member_joined_channel',
      problems: [{ field: 'user', code: 'invalid_type' }],
    },
  ],
])('names what did not fit in %s and nothing it said', (_, event, detail) => {
  const decoded = decodeDelivery(frame(event), identity);
  expect(decoded).toMatchObject({
    kind: 'gap',
    envelopeId: 'env1',
    eventId: 'Ev1',
  });
  if (decoded.kind !== 'gap' || decoded.cause !== 'rejected-known-event')
    throw new Error('Expected a rejected event');
  expect(decoded.detail).toEqual(detail);
  const written = JSON.stringify(decoded.detail);
  for (const value of [hostile, time, copy.text, 'UOTHER', 'CONE'])
    expect(written).not.toContain(value);
});

test('bounds how much one rejected event can report', () => {
  const extra = Object.fromEntries(
    [
      'app_id',
      'blocks',
      'bot_id',
      'bot_profile',
      'client_msg_id',
      'files',
      'icons',
      'is_locked',
      'item',
      'last_read',
      'latest_reply',
      'metadata',
      'name',
      'permalink',
      'pinned_info',
      'pinned_to',
      'purpose',
      'reactions',
      'replies',
      'reply_count',
      'reply_users',
      'room',
      'root',
      'saved',
    ].map((key) => [key, true]),
  );
  const decoded = decodeDelivery(
    frame(changed({ ...copy, ...extra }, copy)),
    identity,
  );
  expect(
    decoded.kind === 'gap' &&
      decoded.cause === 'rejected-known-event' &&
      decoded.detail.problems,
  ).toHaveLength(20);
});

test('separates invalid callback structure from recognized rejection', () => {
  const input = frame(localePair());
  input.payload.event_time = -1;
  expect(decodeDelivery(input, identity)).toEqual({
    kind: 'gap',
    cause: 'malformed-envelope',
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
