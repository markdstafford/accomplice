import { ApiError } from '@accomplice/sdk';
import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { waitFor } from '../wait-for.test-support.js';
import {
  pair,
  syntheticHistory,
  fixture,
  tokens,
  route,
  connected,
  query,
  fixtureState,
  waitForHistory,
  launchHistory,
} from './sources.test-support.js';

test('emitted participants refresh the directory and replay VIP corrections through the SDK', async () => {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.splice(1);
  workspace.members.push(
    { id: 'UMANAGER', name: 'Manager', team_id: 'TACME', deleted: false },
    { id: 'UNEXT', name: 'Successor', team_id: 'TACME', deleted: false },
    { id: 'UPEER', name: 'Peer', team_id: 'TACME', deleted: false },
    { id: 'UREPORT', name: 'Report', team_id: 'TACME', deleted: false },
    { id: 'UGUEST', name: 'Local guest', team_id: 'TACME', deleted: false },
  );
  const time = (seconds: number) =>
    String(Math.floor(Date.now() / 1000) - seconds) + '.000001';
  for (let i = 0; i < 6; i++) {
    const ts = time(3200 + i * 1800),
      reply = time(3190 + i * 1800);
    const root = {
      ts,
      user: 'UMANAGER',
      text: 'Invented root',
      reply_count: 1,
    };
    workspace.messages.get('C0')!.unshift(root);
    workspace.threads.set('C0/' + ts, [
      root,
      { ts: reply, user: 'UMANAGER', thread_ts: ts, text: 'Invented reply' },
    ]);
  }
  let manager = 'UMANAGER',
    ambiguous = false;
  f.slack.history.override = (method, form) => {
    if (method === 'team.profile.get') {
      const fields = [{ id: 'XFMANAGER', type: 'user', label: ' Manager ' }];
      if (ambiguous)
        fields.push({ id: 'XFALT', type: 'user', label: 'Reports to' });
      return { body: { ok: true, profile: { fields } } };
    }
    if (method === 'users.profile.get') {
      const user = form.get('user');
      const value =
        user === 'UPRIYA' || user === 'UPEER'
          ? manager
          : user === 'UREPORT'
            ? 'UPRIYA'
            : '';
      return {
        body: { ok: true, profile: { fields: { XFMANAGER: { value } } } },
      };
    }
    return undefined;
  };
  const child = await launchHistory(f, false, true);
  const saved = connected((await child.request(tokens, 'POST', pair)).body);
  const { sdk } = child;
  const read = async (name: string) => {
    const found = (await sdk.listParticipants()).participants.find(
      (entry) => entry.name === name,
    );
    expect(found).toBeDefined();
    return found!;
  };
  const labels = (entry: Awaited<ReturnType<typeof read>>) =>
    entry.judgments!.labels.map((label) => label.label);
  const previous = await vi.waitFor(
    async () => {
      const entry = await read('Manager');
      expect(labels(entry)).toEqual(['manager', 'vip']);
      expect(entry.judgments!.importance.computed).toMatchObject({
        value: 'high',
        why: { eligible: 0 },
      });
      return entry;
    },
    { timeout: 8000 },
  );
  const beforeVip = query<{ id: string; source_version: string }>(
    f.filename,
    "SELECT id,source_version FROM source_evidence WHERE fact_key='participant-vip' AND current=1",
  )[0]!;
  const params = { participantId: previous.id, label: 'vip' as const };
  const body = {
    membershipRevision: previous.membershipRevision,
    present: false,
  };
  const identity = randomUUID();
  await sdk.setParticipantLabel({ params, body, identity });
  await sdk.setParticipantLabel({ params, body, identity });
  await expect(
    sdk.setParticipantLabel({
      params,
      body: { ...body, present: true },
      identity,
    }),
  ).rejects.toMatchObject({
    status: 409,
    code: 'idempotency_key_reused',
  });
  expect(labels(await read('Manager'))).toEqual(['manager']);
  manager = 'UNEXT';
  await vi.waitFor(
    async () => {
      expect(labels(await read('Manager'))).toEqual([]);
      expect(labels(await read('Successor'))).toEqual(['manager']);
      expect(labels(await read('Report'))).toEqual(['report']);
      expect(labels(await read('Peer'))).toEqual(['peer']);
      const vip = query<{ version: string }>(
        f.filename,
        'SELECT version FROM source_evidence_observations WHERE evidence_id=?',
        beforeVip.id,
      )[0]!;
      expect(JSON.parse(vip.version).sequence).toBeGreaterThan(
        JSON.parse(beforeVip.source_version).sequence,
      );
    },
    { timeout: 8000 },
  );
  expect(
    (await waitForHistory(child.list, saved.id)).health.history.status,
  ).toBe('complete');
  const peer = await vi.waitFor(
      async () => {
        const entry = await read('Peer');
        expect(entry.judgments!.importance.computed).toMatchObject({
          value: 'low',
        });
        return entry;
      },
      { timeout: 8000, interval: 100 },
    ),
    me = await read('Priya');
  expect(me.self).toBe(true);
  expect(labels(me)).toEqual([]);
  expect(me.judgments!.importance.computed).toMatchObject({
    value: 'low',
    why: { selfBehaviorExcluded: true },
  });
  const { joins, ...detail } = await sdk.getParticipant({
    params: { participantId: me.id },
  });
  expect(joins).toEqual([]);
  expect(detail).toEqual(me);
  expect((await read('external')).inactive).toBe(true);
  expect(labels(await read('external'))).toEqual(['external']);
  expect(labels(await read('Local guest'))).toEqual([]);
  expect(
    (await read('Fixture Relay')).judgments!.importance.computed,
  ).toMatchObject({ value: 'low' });

  const edit = {
    params: { participantId: peer.id },
    body: {
      membershipRevision: peer.membershipRevision,
      value: 'high' as const,
    },
  };
  await sdk.setParticipantImportance(edit);
  expect((await read('Peer')).judgments!.importance.effective).toMatchObject({
    value: 'high',
    why: { reason: 'set by you' },
  });
  await sdk.setParticipantImportance({
    ...edit,
    body: { ...edit.body, value: null },
  });
  await vi.waitFor(
    async () => {
      expect(
        (await read('Peer')).judgments!.importance.effective,
      ).toMatchObject({
        value: 'low',
      });
    },
    { timeout: 8000 },
  );
  await expect(
    sdk.setParticipantImportance({
      ...edit,
      body: { ...edit.body, membershipRevision: randomUUID() },
    }),
  ).rejects.toMatchObject({ status: 409, code: 'participant_view_changed' });

  const first = await sdk.listParticipants({ query: { limit: '1' } });
  const second = await sdk.listParticipants({
    query: { limit: '1', after: first.nextCursor! },
  });
  expect(second.participants[0]!.id > first.participants[0]!.id).toBe(true);
  expect((await child.request('/v1/participants?limit=201')).status).toBe(400);
  expect(
    (await child.request('/v1/participants?after=' + 'A'.repeat(91))).status,
  ).toBe(400);
  await expect(
    sdk.getParticipant({ params: { participantId: randomUUID() } }),
  ).rejects.toBeInstanceOf(ApiError);

  ambiguous = true;
  // Unlike the other waits, this one needs a whole fixture cycle: the cycle in
  // flight finishes its profile steps, idles for the fixture interval, and
  // only then reads the fields again. Each step is one background job, queued
  // in arrival order behind post-import catch-up. On the original fixture this
  // took about 1 s on an
  // idle machine and 5.5 to 8 s with every core contended, so 8 s was not a
  // hang bound. See context-agent/wiki/lifecycle.md.
  await vi.waitFor(
    async () => expect(labels(await read('Successor'))).toEqual([]),
    { timeout: 20_000 },
  );
  expect(
    (
      await child.request('/v1/config/slack/managerFieldLabel', 'PUT', {
        value: '  MANAGER  ',
      })
    ).status,
  ).toBe(200);
  await vi.waitFor(
    async () => expect(labels(await read('Successor'))).toEqual(['manager']),
    { timeout: 8000 },
  );
  expect(
    (
      await child.request('/v1/config/slack/managerFieldLabel', 'PUT', {
        value: null,
      })
    ).status,
  ).toBe(200);
  await vi.waitFor(
    async () => expect(labels(await read('Successor'))).toEqual([]),
    { timeout: 8000, interval: 100 },
  );
  await child.stop();
}, 120_000);

async function directoryFixture() {
  const f = await fixture(true);
  const workspace = (f.slack.history.workspace = syntheticHistory());
  workspace.places.length = 0;
  workspace.members.push(
    { id: 'UBOSS', name: 'Boss', team_id: 'TACME', deleted: false },
    { id: 'UNEW', name: 'New boss', team_id: 'TACME', deleted: false },
    { id: 'UPEER', name: 'Peer', team_id: 'TACME', deleted: false },
    { id: 'UREPORT', name: 'Report', team_id: 'TACME', deleted: false },
  );
  const cycle = () =>
    query<{
      generation: number;
      next_due: number;
      phase: string;
      field: string | null;
    }>(
      f.filename,
      'SELECT generation,next_due,phase,field FROM slack_directory_cycles',
    )[0];
  const settled = (after = 0) =>
    waitFor(() => {
      const row = cycle();
      if (row?.phase === 'idle' && row.generation > after) return row;
    }, fixtureState('a completed Slack directory cycle'));
  const calls = () =>
    f.slack.historyCalls.filter(
      ({ method }) =>
        method === 'team.profile.get' || method === 'users.profile.get',
    );
  const roles = async (client: Awaited<ReturnType<typeof launchHistory>>) => {
    const { participants } = await client.sdk.listParticipants();
    return Object.fromEntries(
      participants.flatMap((entry) =>
        (entry.judgments?.labels ?? []).flatMap((label) =>
          label.label === 'manager' ||
          label.label === 'peer' ||
          label.label === 'report'
            ? [[label.label, entry.name] as const]
            : [],
        ),
      ),
    );
  };
  const waitForRoles = (
    client: Parameters<typeof roles>[0],
    expected: Record<string, string>,
  ) =>
    vi.waitFor(async () => expect(await roles(client)).toEqual(expected), {
      timeout: 10_000,
      interval: 100,
    });
  return { f, cycle, settled, calls, roles, waitForRoles };
}

const managerField = { id: 'XFMANAGER', type: 'user', label: 'Manager' };
const alternateField = { id: 'XFALT', type: 'user', label: 'Reports to' };
const selectedProfile = (value: string, id = managerField.id) => ({
  body: { ok: true, profile: { fields: { [id]: { value } } } },
});
const initialDirectoryRoles = {
  manager: 'Boss',
  peer: 'Peer',
  report: 'Report',
};

test('emitted participant directory recovers a missed due date and refreshes on verified reconnect', async () => {
  const { f, cycle, settled, calls, waitForRoles } = await directoryFixture();
  let manager = 'UBOSS';
  f.slack.history.override = (method, form) => {
    if (method === 'team.profile.get')
      return { body: { ok: true, profile: { fields: [managerField] } } };
    if (method === 'users.profile.get') {
      const user = form.get('user');
      return selectedProfile(
        user === 'UPRIYA' || user === 'UPEER'
          ? manager
          : user === 'UREPORT'
            ? 'UPRIYA'
            : '',
      );
    }
    return undefined;
  };

  const first = await launchHistory(f, false, true);
  const sourceId = connected(
    (await first.request(tokens, 'POST', pair)).body,
  ).id;
  await settled();
  await waitForRoles(first, initialDirectoryRoles);
  await first.stop();
  const initialCycle = cycle()!;
  expect(initialCycle.phase).toBe('idle');
  const beforeRestart = calls().length;
  manager = 'UNEW';
  await waitFor(
    () => Date.now() >= initialCycle.next_due || undefined,
    fixtureState('the saved directory due date to elapse'),
  );
  const resumed = await launchHistory(f, false, true);
  const resumedCycle = await settled(initialCycle.generation);
  expect(calls().slice(beforeRestart, beforeRestart + 2)).toEqual([
    { method: 'team.profile.get', params: { visibility: 'visible' } },
    {
      method: 'users.profile.get',
      params: { user: 'UPRIYA', include_labels: 'false' },
    },
  ]);
  await waitForRoles(resumed, {
    ...initialDirectoryRoles,
    manager: 'New boss',
  });

  expect(
    (await resumed.request(route(sourceId, 'disconnect'), 'POST')).status,
  ).toBe(204);
  const beforeReconnect = calls().length;
  await waitFor(
    () => Date.now() >= resumedCycle.next_due || undefined,
    fixtureState('the directory due date while disconnected'),
  );
  expect(calls()).toHaveLength(beforeReconnect);
  manager = 'UBOSS';
  expect(
    connected(
      (await resumed.request(tokens, 'POST', { ...f.otherPair, sourceId }))
        .body,
    ).id,
  ).toBe(sourceId);
  await settled(resumedCycle.generation);
  expect(
    calls()
      .slice(beforeReconnect, beforeReconnect + 2)
      .map(({ method }) => method),
  ).toEqual(['team.profile.get', 'users.profile.get']);
  await waitForRoles(resumed, initialDirectoryRoles);
  await resumed.stop();
}, 80_000);

test('emitted participant directory retains partial observations, clears complete ones, and fences an in-flight old caption', async () => {
  const { f, cycle, settled, calls, roles, waitForRoles } =
    await directoryFixture();
  let mode:
    | 'initial'
    | 'temporary-field-error'
    | 'partial'
    | 'clear'
    | 'stale'
    | 'reconfigured' = 'initial';
  f.slack.history.override = (method, form) => {
    if (method === 'team.profile.get') {
      if (mode === 'temporary-field-error')
        return { status: 503, body: { ok: false } };
      return {
        body: {
          ok: true,
          profile: {
            fields:
              mode === 'reconfigured'
                ? [managerField, alternateField]
                : [managerField],
          },
        },
      };
    }
    if (method !== 'users.profile.get') return undefined;
    const user = form.get('user');
    if (mode === 'partial') {
      if (user === 'UPRIYA') return { body: { ok: true, profile: {} } };
      if (user === 'UPEER') return { status: 503, body: { ok: false } };
      if (user === 'UREPORT')
        return { body: { ok: true, profile: { fields: { XFMANAGER: {} } } } };
    }
    if (mode === 'clear') {
      const fields =
        user === 'UPRIYA'
          ? null
          : user === 'UREPORT'
            ? []
            : { XFOTHER: { value: 'not a manager field' } };
      return { body: { ok: true, profile: { fields } } };
    }
    if (mode === 'stale' && user === 'UPRIYA') return selectedProfile('USTALE');
    const manager = mode === 'reconfigured' ? 'UNEW' : 'UBOSS';
    return selectedProfile(
      user === 'UPRIYA' || user === 'UPEER'
        ? manager
        : user === 'UREPORT'
          ? 'UPRIYA'
          : '',
      mode === 'reconfigured' ? alternateField.id : managerField.id,
    );
  };
  const client = await launchHistory(f, false, true);
  expect((await client.request(tokens, 'POST', pair)).status).toBe(200);
  let current = await settled();
  await waitForRoles(client, initialDirectoryRoles);

  const beforeFieldError = calls().length;
  mode = 'temporary-field-error';
  current = await settled(current.generation);
  expect(
    calls()
      .slice(beforeFieldError)
      .map(({ method }) => method),
  ).toEqual(['team.profile.get']);
  expect(await roles(client)).toEqual(initialDirectoryRoles);

  const beforePartial = calls().length;
  mode = 'partial';
  current = await settled(current.generation);
  expect(
    calls()
      .slice(beforePartial)
      .filter((call) => call.method === 'users.profile.get')
      .map((call) => call.params.user),
  ).toEqual(expect.arrayContaining(['UPRIYA', 'UPEER', 'UREPORT']));
  expect(await roles(client)).toEqual(initialDirectoryRoles);

  mode = 'clear';
  await settled(current.generation);
  await waitForRoles(client, {});
  expect(
    query(
      f.filename,
      `SELECT subject_identifier, json_type(assertion, '$.value.manager') AS state
    FROM source_evidence WHERE current=1 AND fact_key='participant-manager'
      AND subject_identifier IN ('UPRIYA','UPEER','UREPORT') ORDER BY subject_identifier`,
    ),
  ).toEqual(
    ['UPEER', 'UPRIYA', 'UREPORT'].map((subject_identifier) => ({
      subject_identifier,
      state: 'null',
    })),
  );

  mode = 'stale';
  const gate = client.holdProfileReply('UPRIYA');
  await waitFor(
    () => gate.captured.then(() => true),
    fixtureState('the old profile reply to enter the gate'),
  );
  const held = cycle()!;
  expect(held).toMatchObject({ field: 'XFMANAGER', phase: 'self' });
  mode = 'reconfigured';
  try {
    expect(
      (
        await client.request('/v1/config/slack/managerFieldLabel', 'PUT', {
          value: 'Reports to',
        })
      ).status,
    ).toBe(200);
    expect(cycle()).toMatchObject({
      field: null,
      phase: 'fields',
      generation: held.generation + 1,
    });
  } finally {
    gate.release();
  }
  expect((await settled(held.generation)).field).toBe('XFALT');
  await waitForRoles(client, {
    ...initialDirectoryRoles,
    manager: 'New boss',
  });
  expect(
    query(
      f.filename,
      `SELECT id FROM source_evidence
    WHERE fact_key='participant-manager' AND json_extract(assertion, '$.value.manager')='USTALE'`,
    ),
  ).toEqual([]);
  await client.stop();
}, 80_000);

// Use the real pre-formation migration journal so the first emitted writer
