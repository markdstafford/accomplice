// Split from source-reconciliation.int.test.ts (#182) so the hosted shards can
// balance it. Unchanged.
import { waitFor } from '../wait-for.test-support.js';
import { expect, test } from 'vitest';
import { slackTime, type SlackReadTransport } from '@accomplice/source-slack';
import {
  connected,
  fixture,
  hello,
  pair,
  pause,
  route,
  syntheticHistory,
  tokens,
  until,
} from './sources.test-support.js';

const open = '/v1/sources/slack/client-open';

test('multi_day_catch_up_coalesces_triggers_across_restart', async () => {
  const f = await fixture(true);
  const workspace = syntheticHistory();
  workspace.places.splice(1);
  workspace.messages.clear();
  workspace.messages.set('C0', []);
  workspace.threads.clear();
  f.slack.history.workspace = workspace;
  const placeCount = 120;
  for (let i = 1; i < placeCount; i++) {
    const id = 'C' + i;
    workspace.places.push({
      ...workspace.places[0]!,
      id,
      name: 'Invented channel ' + i,
    });
    workspace.messages.set(id, []);
  }
  // Leave room to prove the real first import, then check a short interval
  // extending beyond that proof before starting the multi-day scenario.
  const base = Date.now() + 10 * 60_000;
  const frontier = base - 120_000;
  const initial = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: base,
    afterRead: async (request) => {
      if ('reconciliation' in request && request.reconciliation)
        await initial.database.advanceConversationFixtureClock(6000);
    },
  });
  const saved = connected((await initial.request(tokens, 'POST', pair)).body);
  await hello(initial);
  await waitFor(
    async () => {
      const checked = (await initial.list())[0]!.health.reconciliation?.recent
        .checked;
      return checked?.scope === 'all-known-eligible' && checked.to === frontier
        ? checked
        : undefined;
    },
    {
      description: 'the completed established checkpoint',
      deadlineMs: 240_000,
      intervalMs: 80,
    },
  );
  await initial.stop();
  const now = base + 72 * 3_600_000;
  const target = now - 120_000;
  const calls = new Map<string, { from: string; to: string }[]>();
  let count = 0;
  let client: Awaited<ReturnType<typeof f.restart>>;
  const cut = pause();
  const successor = pause();
  let elapsed = 0;
  const afterRead = async (
    cutSecond: boolean,
    ...args: Parameters<SlackReadTransport>
  ) => {
    const [request, , signal] = args;
    if (!('reconciliation' in request && request.reconciliation)) return;
    if (request.method === 'conversations.history') {
      if (Number(request.latest) * 1000 > target + 0.01)
        return successor.read(signal);
      if (Number(request.oldest) * 1000 >= frontier - 120_000 - 0.01) {
        count++;
        if (cutSecond && count === 2) return cut.read(signal);
        const history = calls.get(request.channel) ?? [];
        history.push({ from: request.oldest, to: request.latest });
        calls.set(request.channel, history);
      }
    }
    elapsed += 6000;
    await client.database.advanceConversationFixtureClock(6000);
  };
  client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now,
    afterRead: (...args) => afterRead(true, ...args),
  });
  await hello(client);
  await until('a committed window and a held page', () => count >= 2);
  expect(
    await client.request(open, 'POST', undefined, 'catchup-open'),
  ).toMatchObject({ status: 204 });
  expect(await client.request(route(saved.id, 'sync'), 'POST')).toMatchObject({
    status: 202,
  });
  await client.stop();
  cut.release();
  client = await f.restart({
    history: true,
    live: true,
    reconciliationFixtureStart: now + elapsed + 6000,
    afterRead: (...args) => afterRead(false, ...args),
  });
  await hello(client);
  await waitFor(
    async () => {
      const checked = (await client.list())[0]!.health.reconciliation?.recent
        .checked;
      return checked?.to === target && checked.scope === 'all-known-eligible'
        ? checked
        : undefined;
    },
    {
      description: 'the original 120-place target after restart',
      deadlineMs: 240_000,
      intervalMs: 80,
    },
  );
  expect(count).toBe(1561); // 1,560 successful windows plus the interrupted attempt.
  expect(calls.size).toBe(placeCount);
  const windows = Array.from({ length: 13 }, (_, i) => ({
    from: slackTime(frontier - 120_000 + i * 6 * 3_600_000),
    to: slackTime(
      Math.min(target, frontier - 120_000 + (i + 1) * 6 * 3_600_000),
    ),
  }));
  for (const history of calls.values()) expect(history).toEqual(windows);
  successor.release();
}, 520_000);
