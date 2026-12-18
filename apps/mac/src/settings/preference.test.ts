import {
  appearanceKeys,
  appearanceSchemas,
  conversationPreferenceDefaults,
  conversationPreferenceKeys,
  type ConversationPreferences,
} from '@accomplice/contract';
import { createClient } from '@accomplice/sdk';
import { accentNames } from '@accomplice/ui';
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
import { MotionPreference } from '../motion/preference.js';
import { AppearancePreference } from './preference.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const reply = (...records: unknown[]) => json({ namespace: 'ui', records });
const record = (key: string, value: string | boolean, revision = 1) => ({
  namespace: 'ui',
  key,
  value,
  revision,
  updatedAtMs: 0,
});
const session = (service: Fixture, id = 1) => ({
  id,
  client: createClient({ baseUrl: origin, secret, fetch: service.fetch }),
});
const writes = (service: Fixture) =>
  service.calls.filter(({ init }) => init.method === 'PUT');
const reads = (service: Fixture) =>
  service.calls.filter(({ url }) => url.pathname === '/v1/config/ui');
async function mount(service: Fixture) {
  const controller = new AppearancePreference();
  const current = session(service);
  controller.connect(current, true);
  const load = () => controller.read(current, new AbortController().signal);
  await load();
  return { controller, current, load };
}

test('the service accent enum names exactly the shipped palettes', () => {
  expect(appearanceSchemas.accent.options).toEqual(accentNames);
});

test('one motion read distributes valid fields and isolates malformed present values', async () => {
  const service = new Fixture();
  const appearance = new AppearancePreference();
  const motion = new MotionPreference(
    createClientCache(),
    undefined,
    appearance.read,
  );
  const current = session(service);
  service.readMotion = () =>
    reply(
      record('themeMode', 'dark'),
      record('accent', 'violet'),
      motionRecord(motionValue('lift')),
    );
  appearance.connect(current, true);
  motion.connect(current, true);
  await tick();
  expect(reads(service)).toHaveLength(1);
  expect(appearance.state.get()).toMatchObject({
    themeMode: { value: 'dark', available: true, revision: 1 },
    accent: { value: 'mauve', available: false, revision: 0 },
    density: { value: 'compact', available: true, revision: 0 },
  });
  expect(motion.state.get().value.style).toBe('lift');
  service.readMotion = () =>
    reply(record('themeMode', 'invalid', 2), record('accent', 'teal'));
  motion.refresh();
  await tick();
  expect(appearance.state.get()).toMatchObject({
    themeMode: { value: 'dark', available: false, revision: 1 },
    accent: { value: 'teal', available: true, revision: 1 },
  });
  appearance.choose('themeMode', 'light');
  expect(writes(service)).toHaveLength(0);
});

test('writes independently, ignores no-ops and stale reads, and applies only confirmed fields', async () => {
  const service = new Fixture();
  const { controller, load } = await mount(service);
  const state = controller.state.get;
  expect(
    appearanceKeys.every(
      (key) => state()[key].available && !state()[key].saved,
    ),
  ).toBe(true);
  const old = deferred<Response>();
  service.readMotion = () => old.promise;
  const stale = load();
  const dark = deferred<Response>();
  const font = deferred<Response>();
  service.saveAppearance = (key) =>
    key === 'themeMode' ? dark.promise : font.promise;
  controller.choose('themeMode', 'system');
  controller.choose('themeMode', 'dark');
  controller.choose('themeMode', 'light');
  controller.choose('typeface', 'system');
  expect(
    writes(service).map(({ url }) => url.pathname.split('/').at(-1)),
  ).toEqual(['themeMode', 'typeface']);
  expect(state().themeMode).toMatchObject({
    value: 'system',
    intent: { stage: 'writing' },
  });
  font.resolve(json(record('typeface', 'system')));
  await tick();
  expect(state().typeface.value).toBe('system');
  expect(state().themeMode.value).toBe('system');
  dark.resolve(json(record('themeMode', 'dark', 2)));
  await tick();
  old.resolve(
    reply(record('themeMode', 'light', 3), record('typeface', 'inter')),
  );
  await stale;
  expect(state().themeMode).toMatchObject({
    value: 'dark',
    revision: 2,
    saved: expect.any(Number),
  });
  expect(state().typeface).toMatchObject({ value: 'system', revision: 1 });
  service.readMotion = () => reply(record('themeMode', 'light', 1));
  await load();
  expect(state().themeMode.value).toBe('dark');
});

test('uncertain writes use one recovery read and retry the original body and identity until confirmed', async () => {
  const service = new Fixture();
  service.readMotion = () => reply(record('density', 'regular', 1));
  const { controller } = await mount(service);
  service.saveAppearance = () => json(record('accent', 'compact', 1));
  controller.choose('density', 'compact');
  await tick();
  expect(reads(service)).toHaveLength(2);
  expect(controller.state.get().density).toMatchObject({
    value: 'regular',
    intent: { stage: 'uncertain' },
  });
  controller.choose('density', 'regular');
  controller.choose('density', 'compact');
  expect(writes(service)).toHaveLength(1);
  service.saveAppearance = () => {
    throw new Error('lost reply');
  };
  service.readMotion = () => reply(record('density', 'compact', 2));
  controller.retry('density');
  await tick();
  expect(reads(service)).toHaveLength(3);
  expect(writes(service)).toHaveLength(2);
  expect(writes(service)[0]!.init.body).toBe(writes(service)[1]!.init.body);
  expect(
    new Headers(writes(service)[0]!.init.headers).get('idempotency-key'),
  ).toBe(new Headers(writes(service)[1]!.init.headers).get('idempotency-key'));
  expect(controller.state.get().density).toEqual({
    value: 'compact',
    revision: 2,
    available: true,
    saved: expect.any(Number),
  });
});

test('reuses an eligible in-flight read and fences timeouts, disconnects, and replaced sessions', async () => {
  const service = new Fixture();
  const { controller, current, load } = await mount(service);
  const pending = deferred<Response>();
  const scheduled = deferred<Response>();
  service.saveAppearance = () => pending.promise;
  controller.choose('accent', 'teal');
  service.readMotion = () => scheduled.promise;
  await tick(3000);
  const read = load();
  await tick(2000);
  expect(controller.state.get().accent.intent?.stage).toBe('checking');
  scheduled.resolve(reply(record('accent', 'teal')));
  await read;
  await tick();
  expect(reads(service)).toHaveLength(2);
  expect(controller.state.get().accent.value).toBe('teal');

  controller.choose('density', 'regular');
  controller.connect(current, false);
  expect(controller.state.get().density.intent?.stage).toBe('uncertain');
  controller.connect(current, true);
  service.readMotion = () =>
    reply(record('accent', 'teal'), record('density', 'regular'));
  await load();
  expect(controller.state.get().density.value).toBe('regular');
  const late = deferred<Response>();
  service.saveAppearance = () => late.promise;
  controller.choose('accent', 'rosewater');
  controller.connect(session(service, 2), true);
  late.resolve(json(record('accent', 'rosewater', 2)));
  pending.resolve(json(record('accent', 'teal')));
  await tick();
  expect(controller.state.get().accent).toEqual({
    value: 'mauve',
    revision: 0,
    available: false,
  });
  expect(controller.state.get().density.value).toBe('compact');
});

test('a definite error keeps the confirmed value and does not add a read', async () => {
  const service = new Fixture();
  const { controller } = await mount(service);
  service.saveAppearance = () => failure(400, 'invalid_config');
  controller.choose('typeface', 'system');
  await tick();
  expect(controller.state.get().typeface).toMatchObject({
    value: 'inter',
    intent: { stage: 'failed' },
  });
  expect(reads(service)).toHaveLength(1);
  service.saveAppearance = () => json(record('typeface', 'system'));
  controller.retry('typeface');
  await tick();
  expect(controller.state.get().typeface).toMatchObject({
    value: 'system',
    saved: expect.any(Number),
  });
});

test('conversation preferences follow the service on its next read, not the client', async () => {
  const service = new Fixture();
  const saved = new Map<string, ReturnType<typeof record>>();
  service.readMotion = () => reply(...saved.values());
  service.saveAppearance = (key, init) => {
    const committed = record(key, JSON.parse(String(init.body)).value);
    saved.set(key, committed);
    return json(committed);
  };
  const first = await mount(service);
  const second = await mount(service);
  const otherService = new Fixture();
  const other = await mount(otherService);

  const choices: ConversationPreferences = {
    conversationAvatars: false,
    conversationDates: 'calendar',
    conversationTimeFormat: '24-hour',
    conversationPlaceDividerAlignment: 'center',
    conversationFollowUpTimes: 'always',
  };
  expect(first.controller.getConversationPreferences()).toEqual(
    conversationPreferenceDefaults,
  );
  for (const key of conversationPreferenceKeys) {
    expect(first.controller.state.get()[key]).toEqual({
      value: conversationPreferenceDefaults[key],
      available: true,
      revision: 0,
    });
    first.controller.choose(key, conversationPreferenceDefaults[key]);
  }
  first.controller.choose('conversationAvatars', 'false');
  expect(writes(service)).toHaveLength(0);
  for (const key of conversationPreferenceKeys)
    first.controller.choose(key, choices[key]);
  expect(first.controller.getConversationPreferences()).toEqual(
    conversationPreferenceDefaults,
  );
  await tick();
  expect(first.controller.getConversationPreferences()).toEqual(choices);
  expect(writes(service)).toHaveLength(5);
  expect(reads(service)).toHaveLength(2);
  expect(second.controller.getConversationPreferences()).toEqual(
    conversationPreferenceDefaults,
  );
  await second.load();
  expect(second.controller.getConversationPreferences()).toEqual(choices);
  await other.load();
  expect(other.controller.getConversationPreferences()).toEqual(
    conversationPreferenceDefaults,
  );
  first.controller.connect(other.current, true);
  expect(first.controller.getConversationPreferences()).toEqual(
    conversationPreferenceDefaults,
  );
  await first.controller.read(other.current, new AbortController().signal);
  expect(first.controller.getConversationPreferences()).toEqual(
    conversationPreferenceDefaults,
  );
  expect(writes(otherService)).toHaveLength(0);
});

test('malformed and duplicate conversation records disable only their own fields', async () => {
  const service = new Fixture();
  service.readMotion = () => reply(record('conversationAvatars', false));
  const { controller, load } = await mount(service);
  service.readMotion = () =>
    reply(
      record('conversationAvatars', 'true', 2),
      record('conversationDates', 'both'),
      record('conversationDates', 'relative', 2),
      record('conversationTimeFormat', '24-hour'),
      record('accent', 'teal'),
    );
  await load();
  const state = controller.state.get();
  expect(state.conversationAvatars).toMatchObject({
    available: false,
    value: false,
    revision: 1,
  });
  expect(state.conversationDates).toMatchObject({
    available: false,
    value: 'both',
    revision: 0,
  });
  expect(state.conversationTimeFormat).toMatchObject({
    available: true,
    value: '24-hour',
  });
  expect(state.accent.available).toBe(true);
  controller.choose('conversationAvatars', true);
  controller.choose('conversationDates', 'calendar');
  expect(writes(service)).toHaveLength(0);
});

test.each([
  ['conversationAvatars', false, true, true],
  ['conversationDates', 'relative', 'both', 'calendar'],
] as const)(
  'reconciles a lost %s reply only with an advancing matching revision or exact replay',
  async (key, choice, initial, newer) => {
    const service = new Fixture();
    service.readMotion = () => reply(record(key, initial));
    const { controller, load } = await mount(service);
    service.saveAppearance = () => {
      throw new Error('lost reply');
    };
    // A matching value at the baseline cannot confirm a change.
    service.readMotion = () => reply(record(key, choice, 1));
    controller.choose(key, choice);
    await tick();
    expect(reads(service)).toHaveLength(2);
    expect(controller.state.get()[key]).toMatchObject({
      value: initial,
      intent: { stage: 'uncertain' },
    });
    expect(controller.state.get()[key].saved).toBeUndefined();
    service.readMotion = () => reply(record(key, newer, 2));
    await load();
    expect(controller.getConversationPreferences()[key]).toBe(newer);
    expect(controller.state.get()[key].saved).toBeUndefined();
    controller.choose(key, choice);
    expect(writes(service)).toHaveLength(1);
    service.readMotion = () => reply(record(key, choice, 3));
    controller.retry(key);
    await tick();
    const [first, replay] = writes(service);
    expect(writes(service)).toHaveLength(2);
    expect(replay!.init.body).toBe(first!.init.body);
    expect(new Headers(replay!.init.headers).get('idempotency-key')).toBe(
      new Headers(first!.init.headers).get('idempotency-key'),
    );
    expect(reads(service)).toHaveLength(4);
    expect(controller.state.get()[key]).toEqual({
      available: true,
      value: choice,
      revision: 3,
      saved: expect.any(Number),
    });
  },
);

test('a failed conversation save and late replies do not replace the confirmed snapshot', async () => {
  const service = new Fixture();
  const { controller, current, load } = await mount(service);
  service.saveAppearance = () => failure(400, 'invalid_config');
  controller.choose('conversationAvatars', false);
  await tick();
  expect(controller.state.get().conversationAvatars.intent?.stage).toBe(
    'failed',
  );
  expect(controller.getConversationPreferences().conversationAvatars).toBe(
    true,
  );
  expect(reads(service)).toHaveLength(1);

  const stale = deferred<Response>();
  service.readMotion = () => stale.promise;
  const read = load();
  service.saveAppearance = () => json(record('conversationAvatars', false, 2));
  controller.retry('conversationAvatars');
  await tick();
  stale.resolve(reply(record('conversationAvatars', true, 3)));
  await read;
  expect(controller.getConversationPreferences().conversationAvatars).toBe(
    false,
  );

  const pending = deferred<Response>();
  service.saveAppearance = () => pending.promise;
  controller.choose('conversationDates', 'calendar');
  controller.connect(session(new Fixture(), current.id + 1), true);
  pending.resolve(json(record('conversationDates', 'calendar')));
  await tick();
  expect(controller.getConversationPreferences()).toEqual(
    conversationPreferenceDefaults,
  );
});
