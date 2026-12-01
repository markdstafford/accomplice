import { motionSpeed, motionStyle } from '@accomplice/contract';
import { createClient } from '@accomplice/sdk';
import { motionSpeeds, motionStyles } from '@accomplice/ui';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  deferred,
  failure,
  Fixture,
  json,
  motionRecord,
  motionValue,
  origin,
  secret,
} from '../app.test-support.js';
import { createClientCache } from '../live/cache.js';
import { MotionPreference } from './preference.js';
import { effectiveMotion } from './reduced-motion.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const read = (...records: ReturnType<typeof motionRecord>[]) =>
  json({ namespace: 'ui', records });
const key = ({ init }: Fixture['calls'][number]) =>
  new Headers(init.headers).get('idempotency-key');
const writes = (service: Fixture) =>
  service.calls.filter(({ init }) => init.method === 'PUT');
const reads = (service: Fixture) =>
  service.calls.filter(({ url }) => url.pathname === '/v1/config/ui');
const session = (service: Fixture, id = 1) => ({
  id,
  client: createClient({ baseUrl: origin, secret, fetch: service.fetch }),
});

test('the shared controls and contract have the same options in the same order', () => {
  expect(motionStyles.map(({ value }) => value)).toEqual(motionStyle.options);
  expect(motionSpeeds.map(({ value }) => value)).toEqual(motionSpeed.options);
});

test.each(
  motionStyle.options.flatMap((style) =>
    [false, true].map((reduced) => [style, reduced] as const),
  ),
)('%s with Reduce Motion %s', (style, reduced) => {
  const value = motionValue(style, {
    slide: 'brisk',
    lift: 'relaxed',
    crossfade: 'fast',
  });
  expect(effectiveMotion(value, reduced)).toEqual(
    reduced || style === 'calm'
      ? { style: 'calm' }
      : { style, speed: value.speeds[style] },
  );
});

test.each([
  ['slide', 'slide'],
  ['crossfade', 'crossfade'],
  ['calm', 'calm'],
  ['spring', 'slide'],
  ['highlight-then-move', 'slide'],
] as const)(
  'legacy %s resolves to %s and only an explicit choice replaces it',
  async (stored, style) => {
    const service = new Fixture();
    const value = motionValue(style);
    service.readMotion = () => read(motionRecord(stored));
    service.saveMotion = () => json(motionRecord(value));
    const preference = new MotionPreference(createClientCache());
    preference.connect(session(service), true);
    await tick();
    preference.refresh();
    await tick();
    expect(preference.state.get()).toEqual({ value, status: 'ready' });
    expect(writes(service)).toHaveLength(0);
    preference.choose(style);
    await tick();
    expect(writes(service)).toHaveLength(1);
    expect(JSON.parse(String(writes(service)[0]?.init.body))).toEqual({
      value,
    });
    preference.choose(style);
    await tick();
    expect(writes(service)).toHaveLength(1);
    preference.dispose();
  },
);

test.each(['lift', 'unknown', { style: 'slide', speeds: {} }])(
  'an unsupported stored value %j is unavailable',
  async (value) => {
    const service = new Fixture();
    service.readMotion = () => read(motionRecord(value));
    const preference = new MotionPreference(createClientCache());
    preference.connect(session(service), true);
    await tick();
    expect(preference.state.get().status).toBe('unavailable');
    expect(writes(service)).toHaveLength(0);
    preference.dispose();
  },
);

test('styles retain independent speeds across switches, Calm, and relaunch', async () => {
  const service = new Fixture();
  let stored: ReturnType<typeof motionRecord> | undefined;
  service.readMotion = () => (stored ? read(stored) : read());
  service.saveMotion = ({ body }) => {
    stored = motionRecord(
      (JSON.parse(String(body)) as { value: unknown }).value,
    );
    return json(stored);
  };
  const preference = new MotionPreference(createClientCache());
  preference.connect(session(service), true);
  await tick();
  preference.chooseSpeed('brisk');
  await tick();
  expect(preference.state.get().value).toEqual(
    motionValue('slide', { slide: 'brisk' }),
  );
  preference.choose('lift');
  expect(effectiveMotion(preference.state.get().value, false)).toEqual({
    style: 'lift',
    speed: 'normal',
  });
  await tick();
  preference.chooseSpeed('relaxed');
  await tick();
  preference.choose('calm');
  await tick();
  preference.chooseSpeed('fast');
  expect(writes(service)).toHaveLength(4);
  expect(new Set(writes(service).map(key)).size).toBe(4);
  preference.dispose();

  const relaunched = new MotionPreference(createClientCache());
  relaunched.connect(session(service, 2), true);
  await tick();
  expect(effectiveMotion(relaunched.state.get().value, false)).toEqual({
    style: 'calm',
  });
  relaunched.choose('slide');
  expect(effectiveMotion(relaunched.state.get().value, false)).toEqual({
    style: 'slide',
    speed: 'brisk',
  });
  await tick();
  relaunched.choose('lift');
  expect(effectiveMotion(relaunched.state.get().value, false)).toEqual({
    style: 'lift',
    speed: 'relaxed',
  });
  await tick();
  expect(relaunched.state.get().value).toEqual(
    motionValue('lift', { slide: 'brisk', lift: 'relaxed' }),
  );
  relaunched.dispose();
});

test('a lost write reply is reconciled by reading the service instead of claiming success or writing again', async () => {
  const service = new Fixture();
  const value = motionValue('calm');
  let stored = false;
  service.saveMotion = () => {
    stored = true;
    throw new TypeError('synthetic lost reply');
  };
  service.readMotion = () => (stored ? read(motionRecord(value)) : read());
  const preference = new MotionPreference(createClientCache());
  preference.connect(session(service), true);
  await tick();
  preference.choose('calm');
  preference.choose('lift');
  expect(preference.state.get()).toEqual({ value, status: 'saving' });
  await tick(360);
  expect(preference.state.get()).toEqual({ value, status: 'ready' });
  expect(writes(service)).toHaveLength(4);
  expect(new Set(writes(service).map(key)).size).toBe(1);
  expect(reads(service)).toHaveLength(2);
  preference.dispose();
});

test('an uncertain write still needing Retry preserves its body and identity', async () => {
  const service = new Fixture();
  service.saveMotion = () => {
    throw new TypeError('synthetic network failure');
  };
  const preference = new MotionPreference(createClientCache());
  preference.connect(session(service), true);
  await tick();
  preference.choose('lift');
  await tick(360);
  expect(preference.state.get()).toEqual({
    value: motionValue('slide'),
    status: 'ready',
    issue: 'unconfirmed',
  });
  preference.discardFailedSave();
  preference.choose('slide');
  expect(preference.state.get().issue).toBe('unconfirmed');
  service.saveMotion = () => json(motionRecord(motionValue('lift')));
  preference.retry();
  await tick();
  expect(preference.state.get()).toEqual({
    value: motionValue('lift'),
    status: 'ready',
  });
  expect(new Set(writes(service).map(key)).size).toBe(1);
  expect(new Set(writes(service).map(({ init }) => init.body)).size).toBe(1);
  preference.dispose();
});

const intended = motionValue('lift');
test.each([
  ['namespace', { ...motionRecord(intended), namespace: 'slack' }],
  ['key', { ...motionRecord(intended), key: 'different' }],
  ['style', motionRecord(motionValue('crossfade'))],
  ['speed', motionRecord(motionValue('lift', { slide: 'fast' }))],
  ['invalid value', motionRecord('lift')],
])(
  'a 2xx %s mismatch does not confirm; only the matching readback does',
  async (_label, mismatch) => {
    const service = new Fixture();
    service.saveMotion = () => json(mismatch);
    const cache = createClientCache();
    const preference = new MotionPreference(cache);
    preference.connect(session(service), true);
    await tick();
    const readback = deferred<Response>();
    service.readMotion = () => readback.promise;
    preference.choose('lift');
    await tick();
    expect(reads(service)).toHaveLength(2);
    expect(preference.state.get()).toEqual({
      value: motionValue('slide'),
      status: 'loading',
    });
    expect(cache.getQueryData(['motion', 1])).toMatchObject({
      format: 'absent',
    });
    readback.resolve(read(motionRecord(intended)));
    await tick();
    expect(preference.state.get()).toEqual({
      value: intended,
      status: 'ready',
    });
    preference.retry();
    expect(writes(service)).toHaveLength(1);
    preference.dispose();
  },
);

test.each([
  [
    'a different object',
    () => read(motionRecord(motionValue('slide', { crossfade: 'slow' }))),
    motionValue('slide', { crossfade: 'slow' }),
  ],
  ['a missing record', () => read(), motionValue('slide')],
  [
    'an equivalent legacy fallback',
    () => read(motionRecord('slide')),
    motionValue('slide'),
  ],
] as const)(
  'readback with %s leaves Retry available',
  async (_label, readback, resolved) => {
    const service = new Fixture();
    service.readMotion = () => read(motionRecord('spring'));
    const preference = new MotionPreference(createClientCache());
    preference.connect(session(service), true);
    await tick();
    service.readMotion = readback;
    service.saveMotion = () => json(motionRecord('slide'));
    preference.choose('slide');
    await tick();
    expect(preference.state.get()).toEqual({
      value: resolved,
      status: 'ready',
      issue: 'unconfirmed',
    });
    service.saveMotion = () => json(motionRecord(motionValue('slide')));
    preference.retry();
    await tick();
    expect(writes(service)).toHaveLength(2);
    expect(key(writes(service)[0]!)).toBe(key(writes(service)[1]!));
    expect(writes(service)[0]?.init.body).toBe(writes(service)[1]?.init.body);
    expect(preference.state.get()).toEqual({
      value: motionValue('slide'),
      status: 'ready',
    });
    preference.dispose();
  },
);

test.each([
  () => failure(404, 'unknown_namespace'),
  () => read(motionRecord({ style: 'lift', speeds: {} })),
])(
  'failed or invalid reconciliation leaves the setting unavailable',
  async (readback) => {
    const service = new Fixture();
    const preference = new MotionPreference(createClientCache());
    preference.connect(session(service), true);
    await tick();
    service.readMotion = readback;
    service.saveMotion = () => json(motionRecord(motionValue('crossfade')));
    preference.choose('lift');
    await tick();
    expect(reads(service)).toHaveLength(2);
    expect(preference.state.get().status).toBe('unavailable');
    preference.retry();
    expect(writes(service)).toHaveLength(1);
    preference.dispose();
  },
);

test('a late save from an old session cannot change the new preference', async () => {
  const service = new Fixture();
  const late = deferred<Response>();
  service.saveMotion = () => late.promise;
  const cache = createClientCache();
  const preference = new MotionPreference(cache);
  preference.connect(session(service), true);
  await tick();
  preference.choose('lift');
  await tick();
  const next = new Fixture();
  next.readMotion = () => read(motionRecord(motionValue('calm')));
  preference.connect(session(next, 2), true);
  late.resolve(json(motionRecord(intended)));
  await tick();
  expect(preference.state.get()).toEqual({
    value: motionValue('calm'),
    status: 'ready',
  });
  expect(cache.getQueryData(['motion', 1])).toBeUndefined();
  preference.dispose();
});

test('an unsupported namespace disables writes independently of the live view', async () => {
  const service = new Fixture();
  service.readMotion = () => failure(404, 'unknown_namespace');
  const preference = new MotionPreference(createClientCache());
  preference.connect(session(service), true);
  await tick();
  expect(preference.state.get().status).toBe('unavailable');
  preference.choose('lift');
  preference.retry();
  expect(writes(service)).toHaveLength(0);
  preference.dispose();
});
