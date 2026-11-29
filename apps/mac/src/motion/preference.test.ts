import { motionStyle } from '@accomplice/contract';
import { createClient } from '@accomplice/sdk';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { failure, Fixture, json, origin, secret } from '../app.test-support.js';
import { createClientCache } from '../live/cache.js';
import { MotionPreference } from './preference.js';
import { effectiveMotion } from './reduced-motion.js';
import { motionTracks } from './row-motion.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const record = (value: string) => ({
  namespace: 'ui',
  key: 'motion',
  value,
  revision: 1,
  updatedAtMs: 0,
});
const key = ({ init }: Fixture['calls'][number]) =>
  new Headers(init.headers).get('idempotency-key');
const writes = (service: Fixture) =>
  service.calls.filter(({ init }) => init.method === 'PUT');
const session = (service: Fixture, id = 1) => ({
  id,
  client: createClient({ baseUrl: origin, secret, fetch: service.fetch }),
});

test.each(
  motionStyle.options.flatMap((choice) =>
    [false, true].map((reduced) => [choice, reduced] as const),
  ),
)('%s with Reduce Motion %s', (choice, reduced) => {
  const mode = effectiveMotion(choice, reduced);
  expect(mode).toBe(reduced ? 'calm' : choice);
  for (const change of ['enter', 'leave', 'move'] as const) {
    const tracks = motionTracks(mode, change, 0, 30);
    if (change === 'leave')
      expect(tracks.every((track) => track.target !== 'row')).toBe(true);
    if (reduced || mode === 'calm') {
      expect(tracks).toHaveLength(1);
      expect(tracks[0]?.target).toBe(change === 'leave' ? 'before' : 'after');
      expect(tracks[0]?.frames).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    } else if (mode === 'crossfade') {
      expect(
        tracks
          .flatMap((track) => track.frames)
          .every((frame) => !frame.transform),
      ).toBe(true);
      if (change === 'move')
        expect(tracks.map((track) => track.target)).toEqual(['before', 'row']);
    } else {
      const frames = tracks.flatMap((track) => track.frames);
      if (mode === 'spring' || mode === 'highlight-then-move')
        expect(frames.some((frame) => frame.offset)).toBe(true);
      if (change === 'move')
        expect(
          frames.some((frame) => frame.transform === 'translate(0px, 30px)'),
        ).toBe(true);
    }
  }
});

test('a lost write reply is reconciled by reading the service instead of claiming success or writing again', async () => {
  const service = new Fixture();
  let value: string | undefined;
  service.saveMotion = () => {
    value = 'calm';
    throw new TypeError('synthetic lost reply');
  };
  service.readMotion = () =>
    json({ namespace: 'ui', records: value ? [record(value)] : [] });
  const preference = new MotionPreference(createClientCache());
  preference.connect(session(service), true);
  await tick();
  preference.choose('calm');
  preference.choose('spring');
  expect(preference.state.get()).toEqual({ choice: 'calm', status: 'saving' });
  await tick(360);
  expect(preference.state.get()).toEqual({ choice: 'calm', status: 'ready' });
  expect(writes(service)).toHaveLength(4);
  expect(new Set(writes(service).map(key)).size).toBe(1);
  preference.dispose();

  const relaunched = new MotionPreference(createClientCache());
  relaunched.connect(session(service, 2), true);
  await tick();
  expect(relaunched.state.get()).toEqual({ choice: 'calm', status: 'ready' });
  relaunched.dispose();
});

test('an uncertain write still needing Retry preserves its identity', async () => {
  const service = new Fixture();
  service.saveMotion = () => {
    throw new TypeError('synthetic network failure');
  };
  const preference = new MotionPreference(createClientCache());
  preference.connect(session(service), true);
  await tick();
  preference.choose('spring');
  await tick(360);
  expect(preference.state.get()).toEqual({
    choice: 'slide',
    status: 'ready',
    issue: 'unconfirmed',
  });
  preference.discardFailedSave();
  preference.choose('slide');
  expect(preference.state.get().issue).toBe('unconfirmed');
  service.saveMotion = () => json(record('spring'));
  preference.retry();
  await tick();
  expect(preference.state.get()).toEqual({ choice: 'spring', status: 'ready' });
  expect(new Set(writes(service).map(key)).size).toBe(1);
  preference.dispose();
});

test('an unsupported namespace disables writes independently of the live view', async () => {
  const service = new Fixture();
  service.readMotion = () => failure(404, 'unknown_namespace');
  const preference = new MotionPreference(createClientCache());
  preference.connect(session(service), true);
  await tick();
  expect(preference.state.get().status).toBe('unavailable');
  preference.choose('spring');
  preference.retry();
  expect(writes(service)).toHaveLength(0);
  preference.dispose();
});
