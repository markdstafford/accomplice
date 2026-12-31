import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  caught,
  changedSecret,
  deferred,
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
import type { ConnectionInfo } from './native.js';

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

test('Keychain can wait past both deadlines and ignores Retry until it settles', async () => {
  const service = new Fixture();
  const access = deferred<ConnectionInfo>();
  service.info.mockReturnValueOnce(access.promise);
  const { controller, phase, log } = setup(service);
  const connecting = controller.state.get();
  await tick(249);
  controller.retry();
  expect(controller.state.get()).toBe(connecting);
  expect(phase()).toBe('connecting');
  await tick(1);
  expect(phase()).toBe('waiting-for-keychain');
  await tick(6_000);
  const waiting = controller.state.get();
  controller.retry();
  await tick(attemptMs);
  controller.retry();

  expect(phase()).toBe('waiting-for-keychain');
  expect(controller.state.get()).toBe(waiting);
  expect(service.info).toHaveBeenCalledTimes(1);
  expect(service.start).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
  expect(log).not.toHaveBeenCalled();

  access.resolve({ baseUrl: origin, secret });
  await tick();
  expect(phase()).toBe('ready');
  expect(service.calls[0]?.url.pathname).toBe('/health');
  expect(new Headers(service.calls[0]?.init.headers).get('authorization')).toBe(
    'Bearer ' + secret,
  );
  service.streams[0]!.send(caught(1));
  await tick();
  expect(phase()).toBe('ready');
  expect(service.info).toHaveBeenCalledTimes(1);
});

test.each(['close', 'sleep'])(
  'a lookup settling after %s cannot be applied',
  async (action) => {
    const service = new Fixture();
    const access = deferred<ConnectionInfo>();
    service.info.mockReturnValueOnce(access.promise);
    const { controller, view } = setup(service);
    if (action === 'close') controller.close();
    else controller.power('will-sleep');
    const state = controller.state.get();
    await tick(250);
    expect(controller.state.get()).toBe(state);
    access.resolve({ baseUrl: origin, secret });
    await tick();
    expect(controller.state.get()).toBe(state);
    expect(service.calls).toHaveLength(0);
    expect(service.start).not.toHaveBeenCalled();
    expect(view.getCommitted()).toBeUndefined();
  },
);

test.each(['reopen', 'wake'])(
  '%s reuses an unsettled lookup but does not cache its result',
  async (action) => {
    const service = new Fixture();
    const access = deferred<ConnectionInfo>();
    service.info.mockReturnValueOnce(access.promise);
    const { controller, phase } = setup(service);
    await tick(6_000);
    if (action === 'reopen') {
      controller.close();
      controller.open();
    } else {
      controller.power('will-sleep');
      controller.power('did-wake');
    }
    await tick(attemptMs);
    expect(phase()).toBe('waiting-for-keychain');
    expect(service.info).toHaveBeenCalledTimes(1);
    access.resolve({ baseUrl: origin, secret: changedSecret });
    await tick();
    expect(
      service.calls.filter(({ url }) => url.pathname === '/health'),
    ).toHaveLength(1);
    service.streams[0]!.send(caught(1));
    await tick();
    expect(phase()).toBe('ready');

    controller.retry();
    await tick();
    expect(service.info).toHaveBeenCalledTimes(2);
    expect(controller.state.get().session?.id).toBe(2);
  },
);

test('waits for first-start Keychain creation and requests one kickstart', async () => {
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
  expect(phase()).toBe('ready');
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

test('a numbered handoff does not fall back to WebView health or request a start', async () => {
  const service = new Fixture();
  service.info.mockResolvedValue({
    baseUrl: origin,
    secret,
    installedRelease: '1.2.3',
    replacementPending: true,
  });
  service.native.installedHealth = vi
    .fn()
    .mockRejectedValue('supervisor-unavailable');
  const { controller } = setup(service);
  await tick(500);
  expect(controller.state.get().replacement).toEqual({
    state: 'getting-ready',
    version: '1.2.3',
  });
  expect(service.start).not.toHaveBeenCalled();
  expect(service.calls).toHaveLength(0);
  expect(service.streams).toHaveLength(0);
});

test('fast missing-item polls keep the starting status and one deadline', async () => {
  const service = new Fixture();
  service.info.mockResolvedValue({ baseUrl: origin, secret: null });
  const { controller, phase, log } = setup(service);
  const phases = [phase()];
  const stop = controller.state.subscribe(() => {
    const next = phase();
    if (next !== phases.at(-1)) phases.push(next);
  });
  await tick(attemptMs - 1);
  stop();
  expect(phase()).toBe('starting');
  expect(phases).toEqual(['connecting', 'starting']);
  expect(service.info.mock.calls.length).toBeGreaterThan(1);
  expect(service.start).toHaveBeenCalledTimes(1);
  expect(service.calls).toHaveLength(0);
  await tick(1);
  expect(phase()).toBe('unavailable');
  expect(log.mock.calls).toEqual([
    [{ code: 'start-requested' }],
    [{ code: 'deadline-exceeded' }],
  ]);
});

test('unresponsive health and kickstart still have per-call deadlines', async () => {
  const service = new Fixture();
  service.readHealth = () => new Promise(() => {});
  service.start.mockReturnValue(new Promise(() => {}));
  const { phase, log } = setup(service);
  await tick(4_999);
  expect(service.start).not.toHaveBeenCalled();
  await tick(1);
  expect(service.calls[0]?.init.signal?.aborted).toBe(true);
  expect(service.start).toHaveBeenCalledTimes(1);
  expect(phase()).toBe('starting');
  await tick(5_000);
  expect(phase()).toBe('unavailable');
  expect(log.mock.calls).toEqual([
    [{ code: 'start-requested' }],
    [{ code: 'deadline-exceeded' }],
  ]);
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

test('a 401 reread pauses the startup deadline until authenticated health succeeds', async () => {
  const service = new Fixture();
  const denied = deferred<Response>();
  const access = deferred<ConnectionInfo>();
  service.readHealth = vi
    .fn()
    .mockReturnValueOnce(denied.promise)
    .mockImplementation(() => health());
  service.info
    .mockResolvedValueOnce({ baseUrl: origin, secret })
    .mockReturnValueOnce(access.promise);
  const { phase, log } = setup(service);

  const spent = 4_000;
  await tick(spent);
  denied.resolve(failure(401, 'unauthorized'));
  await tick(attemptMs + 1);
  expect(phase()).toBe('waiting-for-keychain');
  expect(log).not.toHaveBeenCalled();

  access.resolve({ baseUrl: origin, secret: changedSecret });
  await tick(attemptMs);
  expect(phase()).toBe('ready');
  expect(service.streams).toHaveLength(1);
  expect(service.streams[0]?.signal.aborted).toBe(false);
  expect(service.info).toHaveBeenCalledTimes(2);
  expect(service.start).not.toHaveBeenCalled();
  expect(log.mock.calls).toEqual([
    [{ code: 'ready', elapsedMs: expect.any(Number) }],
  ]);
});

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

test('a refused or timed-out first snapshot retries past the connection deadline while health stays ready', async () => {
  const service = new Fixture();
  const delayed = deferred<Response>();
  let ready = false;
  service.readView = vi
    .fn()
    .mockReturnValueOnce(delayed.promise)
    .mockImplementation(() =>
      ready
        ? json(snapshot([row('new', 1, 'Ready conversation')], 'replacement'))
        : failure(503, 'storage_unavailable'),
    );
  const { phase, view, log } = setup(service);
  await tick(4_999);
  expect(service.readView).toHaveBeenCalledTimes(1);
  await tick(attemptMs);
  expect(phase()).toBe('ready');
  expect(view.presentation.get().status).toBe('held');
  expect(service.streams).toHaveLength(0);
  expect(service.readView).toHaveBeenCalled();
  expect(log.mock.calls.map(([event]) => event.code)).toEqual(['ready']);
  ready = true;
  await tick(2_001);
  service.streams[0]!.send(caught(2));
  await tick();
  delayed.resolve(json(snapshot([row('old', 1, 'Old conversation')], 'stale')));
  expect(view.getCommitted()?.items).toEqual([
    row('new', 1, 'Ready conversation'),
  ]);
});

test('keeps healthy transport and logs only the approved reason when a view must resnapshot', async () => {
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
  expect(phase()).toBe('ready');
  service.streams[1]!.send(caught(3));
  await tick();
  expect(phase()).toBe('ready');
  expect(log.mock.calls).toEqual([[{ code: 'resnapshot', reason: 'too-old' }]]);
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

test('a late snapshot cannot repopulate a superseded session', async () => {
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
    const { controller, phase } = setup(service);
    await tick(500);
    expect(phase()).toBe('ready');
    expect(controller.state.get().failure).toBe('view');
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
  expect(service.streams).toHaveLength(1);
  expect(phase()).toBe('reconnecting');
  service.readHealth = () => health();
  await tick(500);
  expect(phase()).toBe('ready');
  service.streams[1]!.send(caught(3));
  await tick();
});

test.each([
  'maintenance-hold',
  'preparation-required',
  'approval-required',
  'removal-pending',
  'removed',
  'setup-pending',
] as const)(
  '%s does not read secrets, start the agent, or consume a readiness deadline',
  async (phaseName) => {
    const service = new Fixture();
    service.native.backgroundStatus = vi.fn(async () => phaseName);
    const { controller, phase } = setup(service);
    await tick();
    expect(phase()).toBe(phaseName);
    controller.focus();
    controller.retry();
    await tick(attemptMs * 2);
    expect(phase()).toBe(phaseName);
    expect(service.start).not.toHaveBeenCalled();
    expect(service.info).not.toHaveBeenCalled();
    expect(service.calls).toHaveLength(0);
  },
);

test('observing a hold cancels readiness and releasing it reconnects without relaunch', async () => {
  const service = new Fixture();
  let status: 'maintenance-hold' | 'enabled' = 'enabled';
  service.native.backgroundStatus = async () => status;
  const pending = deferred<ConnectionInfo>();
  service.info.mockReturnValueOnce(pending.promise);
  const { controller, phase } = setup(service);
  await tick(300);
  expect(phase()).toBe('waiting-for-keychain');
  status = 'maintenance-hold';
  controller.focus();
  await tick(attemptMs);
  expect(phase()).toBe('maintenance-hold');
  pending.resolve({ baseUrl: origin, secret });
  await tick();
  expect(service.calls).toHaveLength(0);
  expect(service.start).not.toHaveBeenCalled();
  status = 'enabled';
  await tick(2_000);
  service.streams[0]!.send(caught(1));
  await tick();
  expect(phase()).toBe('ready');
});

test('a reloaded window waits for the coordinator, then rechecks approval before resuming', async () => {
  const service = new Fixture();
  const handoff = deferred<void>();
  service.native.backgroundStatus = async () => 'enabled';
  let start: import('./native.js').ReplacementStart = {
    state: 'active',
    version: '1.2.3',
  };
  service.native.replacementDisplay = async () => ({
    backupVerified: true,
    start,
  });
  const resume = vi.fn(() => handoff.promise);
  service.native.resumeUpdate = resume;
  const { controller } = setup(service);
  await tick();
  expect(controller.state.get().replacement?.state).toBe('getting-ready');
  controller.resumeUpdate();
  expect(resume).not.toHaveBeenCalled();

  start = { state: 'pending', approval: true, resume: true, command: 'update' };
  controller.focus();
  await tick();
  expect(controller.state.get().phase).toBe('approval-required');
  controller.resumeUpdate();
  expect(resume).not.toHaveBeenCalled();

  start = { ...start, approval: false };
  controller.focus();
  await tick();
  expect(controller.state.get().replacement).toMatchObject({
    state: 'pending',
    approval: false,
  });
  controller.resumeUpdate();
  controller.resumeUpdate();
  expect(resume).toHaveBeenCalledOnce();
  start = { state: 'active', version: '1.2.3' };
  handoff.resolve();
  await tick();
  expect(controller.state.get().replacement?.state).toBe('getting-ready');
  expect(service.start).not.toHaveBeenCalled();
});
