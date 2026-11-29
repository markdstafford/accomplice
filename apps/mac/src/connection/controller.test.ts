import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  caught,
  changedSecret,
  failure,
  Fixture,
  health,
  json,
  origin,
  row,
  secret,
  snapshot,
} from '../app.test-support.js';
import { createClientCache } from '../live/cache.js';
import { LiveView } from '../live/use-live-view.js';
import { attemptMs, ConnectionController } from './controller.js';

let client: ConnectionController | undefined;
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
function setup(fixture: Fixture, available = true) {
  const view = new LiveView('scratch', createClientCache());
  const log = vi.fn();
  const controller = new ConnectionController(
    fixture.native,
    view,
    available ? fixture.fetch : undefined,
    async () => {},
    () => true,
    log,
  );
  client = controller;
  controller.open();
  return { controller, view, log, phase: () => controller.state.get().phase };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  client?.close();
  vi.useRealTimers();
});

test('without an injected transport it does not read the bearer, start, or fetch', async () => {
  const service = new Fixture();
  const { phase } = setup(service, false);
  await tick();
  expect(phase()).toBe('unavailable');
  expect(service.info).not.toHaveBeenCalled();
  expect(service.start).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
});

test('waits for first-start Keychain creation, requests one kickstart, and gates until catch-up', async () => {
  const service = new Fixture();
  const title = 'Private startup title';
  const marker = 'private-startup-checkpoint';
  service.readView = () => json(snapshot([row('a', 1, title)], marker));
  service.info.mockResolvedValueOnce({ baseUrl: origin, secret: null });
  service.readHealth = vi
    .fn()
    .mockImplementationOnce(() => health('starting', 'unavailable'))
    .mockImplementation(() => health());
  const { phase, log } = setup(service);
  expect(phase()).toBe('connecting');
  await tick();
  expect(phase()).toBe('starting');
  expect(service.start).toHaveBeenCalledTimes(1);
  expect(service.calls).toHaveLength(0);
  await tick(100);
  expect(phase()).toBe('starting');
  await tick(200);
  expect(phase()).toBe('reconnecting');
  service.streams[0]!.send(caught(1));
  await tick();
  expect(phase()).toBe('ready');
  expect(service.start).toHaveBeenCalledTimes(1);
  expect(log.mock.calls).toEqual([
    [{ code: 'start-requested' }],
    [{ code: 'ready', elapsedMs: expect.any(Number) }],
  ]);
  const elapsed = log.mock.calls[1]?.[0].elapsedMs;
  expect(elapsed).toBeGreaterThanOrEqual(0);
  expect(elapsed).toBeLessThanOrEqual(attemptMs);
  const output = JSON.stringify(log.mock.calls);
  for (const privateValue of [secret, title, marker])
    expect(output).not.toContain(privateValue);
});

test('an answering service can be starting or ready with unavailable storage without requesting launchctl', async () => {
  const service = new Fixture();
  service.readHealth = vi
    .fn()
    .mockImplementationOnce(() => health('starting', 'unavailable'))
    .mockImplementationOnce(() => health('ready', 'unavailable'))
    .mockImplementation(() => health());
  const { phase } = setup(service);
  await tick(100);
  expect(phase()).toBe('starting');
  expect(service.streams).toHaveLength(0);
  await tick(200);
  expect(service.streams).toHaveLength(1);
  expect(service.start).not.toHaveBeenCalled();
});

test('confirmed absence offers a fresh attempt, while a denied Keychain read never starts launchctl', async () => {
  const service = new Fixture();
  service.info
    .mockResolvedValueOnce({ baseUrl: origin, secret: null })
    .mockRejectedValueOnce('keychain-unavailable');
  service.start.mockRejectedValueOnce('not-installed');
  const { controller, phase, log } = setup(service);
  await tick();
  expect(phase()).toBe('not-installed');
  controller.retry();
  await tick();
  expect(phase()).toBe('unavailable');
  expect(controller.state.get().guidance).toContain('Keychain');
  expect(service.start).toHaveBeenCalledTimes(1);
  expect(log.mock.calls).toEqual([
    [{ code: 'start-requested' }],
    [{ code: 'agent-absent' }],
  ]);
});

test.each([true, false])(
  '401 only recovers when the Keychain bearer changed (%s)',
  async (changed) => {
    const service = new Fixture();
    service.info
      .mockResolvedValueOnce({ baseUrl: origin, secret })
      .mockResolvedValueOnce({
        baseUrl: origin,
        secret: changed ? changedSecret : secret,
      });
    service.readHealth = vi
      .fn()
      .mockImplementationOnce(() => failure(401, 'unauthorized'))
      .mockImplementation(() => health());
    const { phase } = setup(service);
    await tick();
    expect(service.info).toHaveBeenCalledTimes(2);
    expect(service.start).not.toHaveBeenCalled();
    if (changed) {
      expect(
        new Headers(service.calls[1]?.init.headers).get('authorization'),
      ).toBe('Bearer ' + changedSecret);
      service.streams[0]!.send(caught(1));
      await tick();
      expect(phase()).toBe('ready');
    } else expect(phase()).toBe('unavailable');
  },
);

test('403 and malformed replies are terminal, not missing-registration probes', async () => {
  const service = new Fixture();
  service.readHealth = vi
    .fn()
    .mockImplementationOnce(() => failure(403, 'forbidden'))
    .mockImplementation(() => health('bad'));
  const { controller, phase } = setup(service);
  await tick(attemptMs);
  expect(phase()).toBe('unavailable');
  expect(service.info).toHaveBeenCalledTimes(1);
  expect(service.calls).toHaveLength(1);
  controller.retry();
  await tick();
  expect(phase()).toBe('unavailable');
  expect(service.start).not.toHaveBeenCalled();
});

test('catch-up is part of the attempt deadline and Retry aborts stale subscriptions', async () => {
  const service = new Fixture();
  const { controller, phase, log } = setup(service);
  await tick();
  const previous = service.streams[0]!;
  await tick(attemptMs);
  expect(phase()).toBe('unavailable');
  expect(previous.signal.aborted).toBe(true);
  expect(log.mock.calls).toEqual([[{ code: 'deadline-exceeded' }]]);
  controller.retry();
  await tick();
  service.streams[1]!.send(caught(2));
  await tick();
  expect(phase()).toBe('ready');
  controller.close();
  expect(service.streams[1]!.signal.aborted).toBe(true);
});

test('logs one recovery and only the approved reason when a ready view must resnapshot', async () => {
  const service = new Fixture();
  const { phase, log } = setup(service);
  await tick();
  const marker = 'private-acknowledged-checkpoint';
  service.streams[0]!.send(caught(1, marker));
  await tick();
  expect(phase()).toBe('ready');
  log.mockClear();

  const title = 'Private replacement title';
  const nextMarker = 'private-replacement-checkpoint';
  service.readView = () =>
    json(snapshot([row('replacement', 1, title)], nextMarker));
  service.streams[0]!.send({
    type: 'snapshot-required',
    position: 2,
    reason: 'too-old',
  });
  await tick(100);
  expect(phase()).toBe('reconnecting');
  service.streams[1]!.send(caught(3));
  await tick();
  expect(phase()).toBe('ready');
  expect(log.mock.calls).toEqual([
    [{ code: 'reconnect' }],
    [{ code: 'resnapshot', reason: 'too-old' }],
    [{ code: 'ready', elapsedMs: expect.any(Number) }],
  ]);
  const output = JSON.stringify(log.mock.calls);
  for (const privateValue of [secret, 'First', title, marker, nextMarker])
    expect(output).not.toContain(privateValue);
});

test('stopped service while open gates immediately and kickstarts once within recovery', async () => {
  const service = new Fixture();
  const { phase } = setup(service);
  await tick();
  service.streams[0]!.send(caught(1));
  await tick();
  service.readHealth = async () => {
    throw new TypeError();
  };
  service.streams[0]!.end();
  await tick();
  expect(phase()).toBe('reconnecting');
  await tick(1_000);
  expect(phase()).toBe('reconnecting');
  expect(service.start).toHaveBeenCalledTimes(1);
  service.readHealth = () => health();
  await tick(2_000);
  service.streams.at(-1)!.send(caught(2));
  await tick();
  expect(phase()).toBe('ready');
});

test('fixture-off opens no stream and periodically detects loss', async () => {
  const service = new Fixture();
  service.readView = () => failure(404, 'not_found');
  const { phase, view } = setup(service);
  await tick();
  expect(phase()).toBe('ready');
  expect(view.presentation.get().status).toBe('absent');
  expect(service.streams).toHaveLength(0);
  service.readHealth = async () => {
    throw new TypeError();
  };
  await tick(2_300);
  expect(phase()).toBe('reconnecting');
  expect(service.start).toHaveBeenCalledTimes(1);
});

test('a late snapshot or credential lookup cannot repopulate a superseded session', async () => {
  const service = new Fixture();
  let previous: (response: Response) => void = () => {};
  service.readView = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          previous = resolve;
        }),
    )
    .mockImplementation(() =>
      json(snapshot([row('new', 1, 'Current credential')], 'current')),
    );
  service.info
    .mockResolvedValueOnce({ baseUrl: origin, secret })
    .mockResolvedValueOnce({ baseUrl: origin, secret: changedSecret });
  const { controller, view } = setup(service);
  await tick();
  expect(service.streams).toHaveLength(0);
  controller.retry();
  await tick();
  previous(json(snapshot([row('old', 1, 'Late credential')], 'stale')));
  await tick();
  expect(service.streams).toHaveLength(1);
  expect(
    service.calls
      .find(({ url }) => url.pathname === '/v1/stream')
      ?.url.searchParams.get('after'),
  ).toBe('current');
  service.streams[0]!.send(caught(1));
  await tick();
  expect(view.presentation.get()).toMatchObject({
    status: 'live',
  });
  expect(view.getCommitted()).toMatchObject({
    items: [row('new', 1, 'Current credential')],
  });
});

test.each(['/v1/views/scratch/snapshot', '/v1/stream'])(
  'a denied %s halts without probing or restarting',
  async (path) => {
    const service = new Fixture();
    if (path.endsWith('snapshot'))
      service.readView = () => failure(403, 'forbidden');
    else service.openStream = () => failure(403, 'forbidden');
    const { phase } = setup(service);
    await tick(500);
    expect(phase()).toBe('unavailable');
    expect(
      service.calls.filter(({ url }) => url.pathname === '/health'),
    ).toHaveLength(1);
    expect(service.info).toHaveBeenCalledTimes(1);
    expect(service.start).not.toHaveBeenCalled();
  },
);

test('a caught-up without a healthy service is still withheld until health recovers', async () => {
  const service = new Fixture();
  const { phase } = setup(service);
  await tick();
  service.streams[0]!.send(caught(1));
  await tick();
  service.readHealth = () => health('ready', 'unavailable');
  service.streams[0]!.end();
  await tick(110);
  service.streams[1]!.send(caught(3));
  await tick(150);
  expect(phase()).toBe('reconnecting');
  service.readHealth = () => health();
  await tick(500);
  expect(phase()).toBe('ready');
});
