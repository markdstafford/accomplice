import type { ShortcutOverrides } from '@accomplice/contract';
import { createClient } from '@accomplice/sdk';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  deferred,
  failure,
  Fixture,
  json,
  origin,
  secret,
} from '../app.test-support.js';
import { AppearancePreference } from '../settings/preference.js';
import { ShortcutPreference } from './preference.js';
import { propose, reset, type Edit } from './proposal.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = () => vi.advanceTimersByTimeAsync(0);
const alternatives = (...keys: string[]) =>
  keys.map((key) => [{ key, modifiers: [] }]);
const g = { key: 'g', modifiers: [] };
const map = {
  nextItem: [[g, { key: 'j', modifiers: [] }]],
  previousItem: [[g, { key: 'k', modifiers: [] }]],
};
const record = (value: unknown, revision = 1) => ({
  namespace: 'ui',
  key: 'shortcuts',
  value,
  revision,
  updatedAtMs: 0,
});
const config = (...records: unknown[]) => json({ namespace: 'ui', records });
function edit(value: ShortcutOverrides, edit: Edit) {
  const result = propose(value, edit);
  if (typeof result === 'string') throw new Error(result);
  return result;
}

function fixture() {
  const service = new Fixture();
  const appearance = new AppearancePreference(undefined, (serial, response) =>
    preference.accept(serial, response),
  );
  let id = 0;
  const preference = new ShortcutPreference(
    appearance,
    () => 'invented-' + ++id,
  );
  const session = (id: number) => ({
    id,
    client: createClient({ baseUrl: origin, secret, fetch: service.fetch }),
  });
  let current = session(1);
  function connect(healthy: boolean, replacement = false) {
    if (replacement) current = session(current.id + 1);
    preference.connect(current, healthy);
    appearance.connect(current, healthy);
  }
  connect(true);
  const read = () => appearance.read(current, new AbortController().signal);
  const state = preference.state.get;
  const put = (proposal: Edit) =>
    preference.save(state().snapshot, edit(state().snapshot.value, proposal));
  const writes = () =>
    service.calls
      .filter(({ init }) => init.method === 'PUT')
      .map(({ init }) => ({
        identity: new Headers(init.headers).get('Idempotency-Key'),
        body: init.body,
      }));
  return { service, preference, state, put, read, writes, connect, appearance };
}

test('conflict resolution removes only the alternatives named and supports both resets', () => {
  const x = { key: 'x', modifiers: [] };
  const initial = { ...map, nextItem: [[x], ...map.nextItem] };
  const proposal = edit(initial, { id: 'done', binding: [[g]] });
  expect(proposal.conflicts).toEqual([
    { id: 'nextItem', lost: map.nextItem },
    { id: 'previousItem', lost: map.previousItem },
  ]);
  expect(proposal.value).toEqual({
    nextItem: [[x]],
    previousItem: [],
    done: [[g]],
  });
  // Building or ignoring a proposal changes no inputs.
  expect(initial.nextItem).toEqual([[x], ...map.nextItem]);
  expect(edit({ undo: [] }, reset('undo')).value).toEqual({});
  expect(edit(initial, { id: 'all' }).value).toEqual({});
  expect(
    edit({ settings: alternatives('j'), nextItem: [] }, reset('nextItem'))
      .conflicts,
  ).toEqual([{ id: 'settings', lost: alternatives('j') }]);
});

test('shared reads isolate malformed maps, keep last confirmed bindings on outage, and reset on session replacement', async () => {
  const f = fixture();
  expect(f.state()).toMatchObject({
    snapshot: { value: {}, revision: 0 },
    available: false,
  });
  await f.read();
  expect(f.state().available).toBe(true);
  f.service.readMotion = () => config(record(map));
  await f.read();
  expect(f.state().snapshot.value).toEqual(map);
  f.service.readMotion = () =>
    config(record({ nextItem: null }, 2), {
      ...record('dark'),
      key: 'themeMode',
    });
  await f.read();
  expect(f.state()).toMatchObject({
    snapshot: { value: map, revision: 1 },
    available: false,
  });
  expect(f.appearance.state.get().themeMode.value).toBe('dark');
  f.connect(false);
  expect(f.state().snapshot.value).toEqual(map);
  f.connect(true, true);
  expect(f.state()).toMatchObject({
    snapshot: { value: {}, revision: 0 },
    available: false,
  });
});

test('one pending write fences old reads and keeps the old map until an advancing receipt; no-op does not write', async () => {
  const f = fixture();
  await f.read();
  expect(f.put(reset('undo'))).toBe(true);
  expect(f.writes()).toHaveLength(0);
  const firstRead = deferred<Response>();
  f.service.readMotion = () => firstRead.promise;
  const reading = f.read();
  const reply = deferred<Response>();
  f.service.saveAppearance = () => reply.promise;
  const value = { nextItem: alternatives('b') };
  expect(f.put({ id: 'nextItem', binding: value.nextItem })).toBe(true);
  expect(f.put({ id: 'all' })).toBe(false);
  expect(f.state().snapshot.value).toEqual({});
  reply.resolve(json(record(value)));
  await tick();
  expect(f.state()).toMatchObject({
    snapshot: { value },
    saved: { id: 'nextItem' },
  });
  firstRead.resolve(config());
  await reading;
  expect(f.state().snapshot.value).toEqual(value);
  expect(f.writes()).toHaveLength(1);
});

test('recovery read confirms a lost successful reply, and an unconfirmed Retry repeats the identical identity and body', async () => {
  const f = fixture();
  await f.read();
  const value = { nextItem: alternatives('b') };
  f.service.saveAppearance = () => {
    f.service.readMotion = () => config(record(value));
    return Promise.reject(new Error('lost acknowledgement'));
  };
  expect(f.put({ id: 'nextItem', binding: value.nextItem })).toBe(true);
  await tick();
  expect(f.state()).toMatchObject({
    snapshot: { value },
    saved: { id: 'nextItem' },
  });
  f.service.saveAppearance = () => json(record({ undo: [] }, 2)); // invalid success reply
  expect(f.put({ id: 'all' })).toBe(true);
  await tick();
  expect(f.state()).toMatchObject({
    snapshot: { value },
    intent: { stage: 'uncertain' },
  });
  expect(f.put({ id: 'undo', binding: [] })).toBe(false);
  f.service.saveAppearance = () => json(record({}, 2));
  f.preference.retry();
  await tick();
  expect(f.writes()[1]).toEqual(f.writes()[2]);
  expect(f.state()).toMatchObject({
    snapshot: { value: {}, revision: 2 },
    saved: { id: 'all' },
  });
});

test('newer competing snapshots win over stale receipts and force a new edit', async () => {
  const f = fixture();
  await f.read();
  const reply = deferred<Response>();
  f.service.saveAppearance = () => reply.promise;
  const value = { nextItem: alternatives('b') };
  expect(f.put({ id: 'nextItem', binding: value.nextItem })).toBe(true);
  f.service.readMotion = () => config(record({ undo: [] }, 2));
  await f.read();
  reply.resolve(json(record(value)));
  await tick();
  expect(f.state()).toEqual({
    snapshot: { value: { undo: [] }, revision: 2 },
    available: true,
    superseded: true,
  });
});

test('failed retry takes a new identity and requires approval for changed conflict choices', async () => {
  const f = fixture();
  await f.read();
  f.service.saveAppearance = () => failure(400, 'invalid_config');
  const before = f.state().snapshot;
  const proposal = edit({}, { id: 'done', binding: alternatives('j') });
  expect(f.preference.save(before, proposal)).toBe(true);
  await tick();
  f.service.readMotion = () =>
    config(record({ nextItem: [], mute: alternatives('j') }));
  await f.read();
  expect(f.preference.save(before, proposal)).toBe(false);
  const review = f.preference.retry();
  expect(review?.conflicts).toEqual([{ id: 'mute', lost: alternatives('j') }]);
  expect(f.writes()).toHaveLength(1);
  f.service.saveAppearance = () => json(record(review!.value, 2));
  expect(f.preference.save(f.state().snapshot, review!)).toBe(true);
  await tick();
  expect(f.writes()[0]?.identity).not.toBe(f.writes()[1]?.identity);
  expect(f.state().snapshot.value).toEqual({
    nextItem: [],
    mute: [],
    done: alternatives('j'),
  });
});

test('session replacement discards a pending intent and fences a late reply', async () => {
  const f = fixture();
  await f.read();
  const reply = deferred<Response>();
  f.service.saveAppearance = () => reply.promise;
  expect(f.put({ id: 'nextItem', binding: alternatives('b') })).toBe(true);
  f.connect(true, true);
  await f.read();
  reply.resolve(json(record({ nextItem: alternatives('b') })));
  await tick();
  expect(f.state()).toEqual({
    snapshot: { value: {}, revision: 0 },
    available: true,
  });
});

test('a lost reply reuses a newer in-flight UI read', async () => {
  const f = fixture();
  await f.read();
  const reply = deferred<Response>();
  const pending = deferred<Response>();
  const current = { nextItem: alternatives('b') };
  f.service.saveAppearance = () => reply.promise;
  expect(f.put({ id: 'nextItem', binding: current.nextItem })).toBe(true);
  f.service.readMotion = () => pending.promise;
  const concurrentRead = f.read();
  reply.reject(new Error('lost response'));
  await tick();
  expect(
    f.service.calls.filter((call) => call.url.pathname === '/v1/config/ui'),
  ).toHaveLength(2);
  pending.resolve(config(record(current)));
  await concurrentRead;
  await tick();
  expect(f.state()).toMatchObject({
    saved: { id: 'nextItem' },
    snapshot: { value: current },
  });
  expect(
    f.service.calls.filter((call) => call.url.pathname === '/v1/config/ui'),
  ).toHaveLength(2);
});
