import { expect, test } from 'vitest';
import {
  accountInput,
  activityInput,
  evidenceInput,
  messageInput,
  placeInput,
} from '@accomplice/sources';
import {
  mapBot,
  mapMarkup,
  mapMember,
  mapMessage,
  mapPlace,
  membership,
} from './index.js';
import { slackMessage, slackReadRequest, validatePage } from '../read.js';
import { richFixture } from '../../test/fixtures/translation.js';
const ctx = {
  sourceId: 'source-1',
  sequence: 3,
  identity: {
    workspaceId: 'TMAIN',
    workspaceName: 'Workshop',
    workspaceDomain: 'workshop',
    slackUserId: 'U1',
    slackUserDisplayName: null,
    appId: 'A1',
    grantedScopes: ['users:read.email'],
  },
};

test('new content fields do not alter legacy mapped markup or attachment names', () => {
  const original = {
    ts: '123.000001',
    user: 'U1',
    text: '<@U12> <https://example.test|original link>',
    files: [{ name: 'keep.pdf' }, {}],
  };
  const enriched = slackMessage.parse({
    ...original,
    ...richFixture,
    text: original.text,
    files: [
      {
        name: 'keep.pdf',
        id: 'F12',
        title: 'Do not use',
        permalink: 'https://example.test/file',
      },
      { title: 'Legacy does not substitute a title' },
    ],
  });
  const legacy = mapMessage(ctx, 'C1', slackMessage.parse(original));
  expect(legacy).toMatchObject({
    kind: 'message',
    message: {
      markup: { text: original.text, mentions: [{ identifier: 'U12' }] },
      attachmentNames: ['keep.pdf'],
    },
  });
  const mapped = mapMessage(ctx, 'C1', enriched);
  if (mapped.kind !== 'message' || legacy.kind !== 'message')
    throw new Error('Expected message mappings');
  const { body, ...record } = mapped.message;
  const { body: legacyBody, ...legacyRecord } = legacy.message;
  expect(record).toEqual(legacyRecord);
  expect(body?.original).toEqual({
    text: enriched.text,
    blocks: enriched.blocks,
    files: enriched.files,
    ...(enriched.attachments !== undefined
      ? { attachments: enriched.attachments }
      : {}),
  });
  expect(body?.original).not.toEqual(legacyBody?.original);
});

test('maps Slack tokens after tokenization and keeps visible references unresolved', () => {
  const text =
    '&lt;@U2&gt; <@U1> <#C1|A &amp; B> <!subteam^S1|People> <https://workshop.slack.com/archives/C1/p1234567890123456|old> <https://linear.app/OurSpace/issue/ENG-9/title|Issue> <https://github.com/Org/Repo/pull/7> <https://github.com/Org/Repo/issues/9> <https://ampcode.com/threads/T-1|&lt;Done&gt;> <https://ampcode.com.example/threads/T-1>';
  const markup = mapMarkup(text, { thread_id: 'T-1', event_id: 'EV1' });
  expect(markup.text).toBe(text);
  expect(markup.mentions).toEqual([
    { kind: 'user', identifier: 'U1', label: null },
    { kind: 'channel', identifier: 'C1', label: 'A & B' },
    { kind: 'user-group', identifier: 'S1', label: 'People' },
  ]);
  expect(markup.links).toHaveLength(6);
  expect(
    markup.references.map(
      ({ namespace, identifier, resolution, nativeEvent, label }) => ({
        namespace,
        identifier,
        resolution,
        nativeEvent,
        label,
      }),
    ),
  ).toEqual([
    {
      namespace: 'slack',
      identifier: 'workshop.slack.com/C1/1234567890.123456',
      resolution: 'unresolved',
      nativeEvent: null,
      label: 'old',
    },
    {
      namespace: 'linear',
      identifier: 'ourspace/ENG-9',
      resolution: 'unresolved',
      nativeEvent: null,
      label: 'Issue',
    },
    {
      namespace: 'github',
      identifier: 'org/repo/pull/7',
      resolution: 'unresolved',
      nativeEvent: null,
      label: null,
    },
    {
      namespace: 'github',
      identifier: 'org/repo/issues/9',
      resolution: 'unresolved',
      nativeEvent: null,
      label: null,
    },
    {
      namespace: 'amp',
      identifier: 'T-1',
      resolution: 'unresolved',
      nativeEvent: 'EV1',
      label: '<Done>',
    },
  ]);
  expect(
    mapMarkup('https://ampcode.com/threads/T-1').references[0]?.nativeEvent,
  ).toBeNull();
});

test('maps four types, directory identity evidence and place activity', () => {
  for (const [flags, type] of [
    [{ is_channel: true }, 'channel'],
    [{ is_group: true }, 'private-channel'],
    [{ is_im: true }, 'dm'],
    [{ is_mpim: true, is_private: true }, 'group-dm'],
  ] as const) {
    const place = placeInput.parse(mapPlace(ctx, { id: 'C1', ...flags }));
    expect(place.type).toBe(type);
    expect(place.link).toBe('https://workshop.slack.com/archives/C1');
  }
  expect(mapPlace(ctx, { id: 'D1', is_im: true, user: 'U1' })).toHaveProperty(
    'dmPeer',
    'U1',
  );
  expect(
    mapPlace(ctx, { id: 'G1', is_mpim: true, user: 'U1' }),
  ).not.toHaveProperty('dmPeer');
  expect(
    mapPlace(ctx, { id: 'C2', is_channel: true, is_member: false }),
  ).toBeNull();
  expect(
    evidenceInput.parse(
      membership(ctx, { sourceId: ctx.sourceId, identifier: 'C1' }),
    ),
  ).toMatchObject({
    subject: { identifier: 'U1' },
    assertion: { value: { kind: 'membership' } },
  });
  const { account, evidence } = mapMember(ctx, {
    id: 'U2',
    team_id: 'TEXTERNAL',
    deleted: true,
    profile: {
      email: 'directory@example.test',
      display_name: 'relay@example.test',
    },
  });
  expect(accountInput.parse(account)).toMatchObject({
    kind: 'person',
    homeWorkspace: 'TEXTERNAL',
    deactivated: true,
  });
  expect(evidenceInput.parse(evidence)).toMatchObject({
    assertion: {
      value: { kind: 'directory-email', email: 'directory@example.test' },
    },
  });
  expect(
    mapMember(
      { ...ctx, identity: { ...ctx.identity, grantedScopes: [] } },
      {
        id: 'U2',
        profile: { email: 'directory@example.test' },
      },
    ).evidence,
  ).toBeUndefined();
  expect(
    accountInput.parse(mapBot(ctx, { id: 'B1', name: 'bot' })),
  ).toMatchObject({ kind: 'bot' });
  expect(
    accountInput.parse(mapBot(ctx, { id: 'B2', app_id: 'A1' })),
  ).toMatchObject({ kind: 'app' });
  for (const [subtype, result] of [
    ['channel_rename', { kind: 'rename', name: 'new' }],
    ['channel_join', { kind: 'membership', joined: true }],
    ['group_leave', { kind: 'membership', joined: false }],
    ['channel_archive', { kind: 'place-state', archived: true }],
  ]) {
    const mapped = mapMessage(ctx, 'C1', {
      ts: '123.444444',
      user: 'U1',
      subtype: subtype as string,
      name: 'new',
    });
    expect(mapped.kind).toBe('activity');
    if (mapped.kind === 'activity')
      expect(activityInput.parse(mapped.activity)).toMatchObject({
        actor: { identifier: 'U1' },
        affected: { identifier: 'C1' },
        result,
      });
  }
});

test('edit and delete target the native message, not the envelope; broadcasts retain the parent', () => {
  const raw = {
    ts: '125.000000',
    thread_ts: '123.000000',
    user: 'U1',
    text: 'Hi',
    files: [{ name: 'draft' }],
    reactions: [{ name: 'wave', count: 1, users: ['U1'] }],
  };
  const edit = mapMessage(ctx, 'C1', {
    ts: '127.000000',
    subtype: 'message_changed',
    message: { ...raw, edited: { ts: '126.000001' } },
  });
  const gone = mapMessage(ctx, 'C1', {
    ts: '128.000000',
    subtype: 'message_deleted',
    deleted_ts: raw.ts,
    previous_message: raw,
  });
  const broadcast = mapMessage(ctx, 'C1', {
    ...raw,
    subtype: 'thread_broadcast',
  });
  for (const mapped of [edit, gone, broadcast]) {
    if (mapped.kind !== 'message') throw new Error('Missing message');
    const legacy = { ...mapped.message };
    delete legacy.body;
    expect(messageInput.parse(legacy)).toMatchObject({
      identifier: 'C1/125.000000',
      parent: { identifier: 'C1/123.000000' },
      link: 'https://workshop.slack.com/archives/C1/p125000000?thread_ts=123.000000&cid=C1',
    });
  }
  expect(edit).toMatchObject({
    message: {
      sourceVersion: { kind: 'edited', edited: '126.000001', observation: 3 },
      attachmentNames: ['draft'],
      reactions: [{ name: 'wave', count: 1, users: ['U1'] }],
    },
  });
  expect(gone).toMatchObject({
    message: { sourceVersion: { kind: 'deleted' } },
  });
  expect(gone.kind === 'message' && gone.message.markup).toBeUndefined();
  expect(
    validatePage(
      {
        method: 'conversations.replies',
        channel: 'C1',
        ts: raw.ts,
        cursor: '',
      },
      { ok: true, messages: [{ ts: 'broken' }] },
    ),
  ).toEqual({ kind: 'retry' });
});

test('keeps ordinary mail links and rejects unsafe links and malformed history bounds', () => {
  expect(
    mapMarkup('<mailto:fixture@example.test|Contact> <javascript:test|unsafe>')
      .links,
  ).toEqual([
    { url: 'mailto:fixture@example.test', label: 'Contact', position: 0 },
  ]);
  expect(
    slackReadRequest.safeParse({
      method: 'conversations.history',
      channel: 'C1',
      oldest: 'broken',
      latest: '100.000000',
      cursor: '',
    }).success,
  ).toBe(false);
});

test('keeps a Slack profile link ordinary and does not create a tag', () => {
  const markup = mapMarkup(
    '<https://workshop.slack.com/team/ULINK|someone> <@UTAG>',
  );
  expect(markup.mentions).toEqual([
    { kind: 'user', identifier: 'UTAG', label: null },
  ]);
  expect(markup.links).toEqual([
    {
      url: 'https://workshop.slack.com/team/ULINK',
      label: 'someone',
      position: 0,
    },
  ]);
  expect(markup.references).toEqual([]);
});
