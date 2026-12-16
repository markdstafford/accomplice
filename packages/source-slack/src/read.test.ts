import { expect, test, vi } from 'vitest';
import {
  createSlackReadTransport,
  slackReadRequest,
  validatePage,
} from './read.js';

const ranged = {
  method: 'conversations.replies',
  channel: 'C0',
  ts: '100.000001',
  interval: { oldest: '101.000001', latest: '102.000003' },
  reconciliation: true,
  cursor: 'P1',
} as const;

test('reconciliation sends one member type and exact inclusive reply bounds', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ ok: true, channels: [] }))
    .mockResolvedValueOnce(Response.json({ ok: true, messages: [] }));
  const transport = createSlackReadTransport(async () => 'xoxp-fixture', fetch);
  const slot = 'memory-efcb5960-4e46-4e58-8593-f8353973aa5a';
  const signal = new AbortController().signal;
  await transport(
    {
      method: 'users.conversations',
      user: 'U0',
      memberType: 'im',
      cursor: '',
      reconciliation: true,
    },
    slot,
    signal,
  );
  await transport(ranged, slot, signal);
  expect(
    new URLSearchParams(String(fetch.mock.calls[0]![1]?.body)).get('types'),
  ).toBe('im');
  expect(
    Object.fromEntries(
      new URLSearchParams(String(fetch.mock.calls[1]![1]?.body)),
    ),
  ).toMatchObject({
    ts: ranged.ts,
    oldest: ranged.interval.oldest,
    latest: ranged.interval.latest,
    inclusive: 'true',
    cursor: 'P1',
  });
  expect(
    slackReadRequest.safeParse({ ...ranged, at: '101.000001' }).success,
  ).toBe(false);
  expect(
    slackReadRequest.safeParse({
      ...ranged,
      interval: { oldest: '2.1', latest: '2.09' },
    }).success,
  ).toBe(false);
});

test('empty continuation is valid, contradictory pagination is limited, and unsupported reply access is not a credential failure', () => {
  expect(
    validatePage(ranged, {
      ok: true,
      messages: [],
      has_more: true,
      response_metadata: { next_cursor: 'P2' },
    }),
  ).toMatchObject({ kind: 'page', page: { cursor: 'P2', limited: false } });
  expect(
    validatePage(ranged, { ok: true, messages: [], has_more: true }),
  ).toMatchObject({
    kind: 'page',
    page: { cursor: '', limited: true },
  });
  expect(
    validatePage(ranged, {
      ok: false,
      error: 'missing_scope',
      needed: 'channels:history',
    }),
  ).toEqual({ kind: 'restricted' });
});
