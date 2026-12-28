import { afterEach, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { snapshot, type Edit } from '@accomplice/ai';
import {
  aiService,
  haiku,
  sendBarrier,
  sonnet,
  type AiService,
} from './ai-service.test-support.js';

let service: AiService | undefined;
afterEach(async () => {
  await service?.close();
  service = undefined;
});
const day = 86_400_000;
const list = (...ids: string[]) =>
  Response.json({ object: 'list', data: ids.map((id) => ({ id })) });
type Models = {
  items: { connectionId: string; id: string }[];
  next: string | null;
  lists: { connectionId: string; checkedAtMs: number | null }[];
};
const read = async (s: AiService, page = {}) =>
  (await s.http.read({ kind: 'models', ...page })).body as Models;
const names = async (s: AiService, connection: string) =>
  (await read(s, { connection })).items.map(({ id }) => id);
const address = {
  protocol: 'openai-compatible',
  baseAddress: 'https://provider.example.test/v1',
} as const;
/** An API provider with its own key, added in one step. */
async function provider(s: AiService, name: string, secret: string) {
  const { id } = await s.change<{ id: string }>(
    {
      kind: 'api',
      id: randomUUID(),
      credentialId: randomUUID(),
      stage: true,
      value: { ...address, name, credentialId: null },
    },
    secret,
  );
  return id;
}
const replace = (s: AiService, id: string): Extract<Edit, { stage: true }> => ({
  kind: 'replace-key',
  id,
  expectedVersion: s.connection(id).version,
  credentialId: randomUUID(),
  stage: true,
});

test('models are read a page at a time across connections', async () => {
  const s = (service = aiService());
  const a = await s.signIn('a', [haiku!, sonnet!]);
  const key = await s.addKey();
  const all = (await read(s)).items;
  expect(all.filter((m) => m.connectionId === a).map((m) => m.id)).toEqual([
    haiku,
    sonnet,
  ]);
  expect(await names(s, key)).toEqual(['api-model', 'other-model']);
  const paged = [];
  let after: string | undefined;
  do {
    const page = await read(s, { limit: 1, ...(after && { after }) });
    paged.push(...page.items);
    after = page.next ?? undefined;
  } while (after);
  expect(paged).toEqual(all);
  expect(await s.http.read({ kind: 'models', after: 'bm90' })).toMatchObject({
    status: 400,
  });
});

test('a list more than a day old is read again when someone looks', async () => {
  const s = (service = aiService());
  const a = await s.signIn('a', [haiku!]);
  const key = await s.addKey();
  const { version } = s.connection(key);
  let asked = 0;
  s.answers.models = () => (asked++, list('api-model', 'new-model'));
  s.matches(a, 'a', [haiku!, sonnet!]);
  await s.turn(day - 60_000);
  await read(s);
  await s.turn(0);
  expect(asked).toBe(0);

  await s.turn(60_000);
  // What was saved shows at once, and the new list replaces it.
  expect(await names(s, key)).toEqual(['api-model', 'other-model']);
  await read(s);
  await s.turn(0);
  expect(asked).toBe(1);
  expect(await names(s, key)).toEqual(['api-model', 'new-model']);
  expect(await names(s, a)).toEqual([haiku, sonnet]);
  // An edit that was under way can still be saved.
  expect(s.connection(key).version).toBe(version);
});

test('a list that cannot be read again leaves the earlier one', async () => {
  const s = (service = aiService());
  const key = await s.addKey();
  const [before] = (await read(s)).lists;
  let asked = 0;
  s.answers.models = () => (asked++, new Response(null, { status: 503 }));
  await s.turn(day);
  await read(s);
  await s.turn(0);
  await read(s);
  await s.turn(0);
  expect(asked).toBe(1);
  expect(await names(s, key)).toEqual(['api-model', 'other-model']);
  expect((await read(s)).lists).toEqual([before]);
});

test('replacing a key changes only that provider', async () => {
  const s = (service = aiService());
  s.answers.models = (key) =>
    key === 'Bearer second' ? list('second-model') : list('first-model');
  const one = await provider(s, 'One', 'first');
  const { credentialId } = s.endpoint(one);
  const two = (
    await s.change<{ id: string }>({
      kind: 'api',
      id: randomUUID(),
      credentialId: randomUUID(),
      stage: false,
      value: { ...address, name: 'Two', credentialId },
    })
  ).id;
  expect(await names(s, two)).toEqual(['first-model']);

  await s.change(replace(s, two), 'second');
  expect(await names(s, one)).toEqual(['first-model']);
  expect(await names(s, two)).toEqual(['second-model']);
  expect(s.endpoint(one).credentialId).toBe(credentialId);
  const own = s.endpoint(two).credentialId;
  expect(own).not.toBe(credentialId);

  // Its own key is replaced in place, so no old key is left behind.
  await s.change(replace(s, two), 'first');
  expect(s.endpoint(two).credentialId).toBe(own);
  expect(await names(s, two)).toEqual(['first-model']);
});

test('a key cannot be replaced from an old copy or on a subscription', async () => {
  const s = (service = aiService());
  const a = await s.signIn('a');
  const key = await provider(s, 'One', 'first');
  expect(await s.edit(replace(s, a), 'second')).toMatchObject({ status: 422 });
  const stale = { ...replace(s, key), expectedVersion: 99 };
  expect(await s.edit(stale, 'second')).toMatchObject({ status: 409 });
  expect(await names(s, key)).toEqual(['api-model', 'other-model']);
});

const unauthorized = () => new Response('{}', { status: 401 });
const down = () => new Response('{}', { status: 503 });
test.each([
  ['refuses', unauthorized, 'ai_key_rejected'],
  ['cannot check', down, 'ai_provider_unanswered'],
] as const)(
  'a new key that the provider %s leaves the old one in use',
  async (_, answer, code) => {
    const barrier = sendBarrier();
    const s = (service = aiService({ adapters: barrier.hold }));
    const id = await provider(s, 'One', 'working-key-with-an-ending-4f2a');
    await s.configure({
      main: await s.profile(id, 'api-model'),
      enabled: true,
    });
    const { models } = s.answers;
    s.jobs.start();
    barrier.close();
    s.ask('properties', 'one');
    await s.turn();
    await barrier.arrived();
    const state = () => ({
      connection: s.connection(id),
      saved: s.db.read((db) => {
        const { endpoints, credentials } = snapshot(db);
        return { endpoints, credentials };
      }),
    });
    const before = state();
    s.answers.models = (key) =>
      key === 'Bearer another-key-with-an-ending-9b1c' ? answer() : models(key);
    const edit = replace(s, id);
    const request = randomUUID();
    const again = () =>
      s.edit(edit, 'another-key-with-an-ending-9b1c', request);
    // Nothing was saved, so asking again checks the key again.
    for (const reply of [await again(), await again()])
      expect(reply).toMatchObject({ status: 422, body: { error: { code } } });
    expect(state()).toEqual(before);
    expect(s.writer.metadata.garbage('slot', '')).not.toBeNull();

    // What was already allowed to leave still does, and so does the next one.
    barrier.open();
    await s.turn();
    s.ask('properties', 'two');
    await s.turn();
    expect(s.published).toEqual(['one', 'two']);
    expect(s.sentWith).toEqual(
      Array(2).fill('Bearer working-key-with-an-ending-4f2a'),
    );

    // The same request works once the provider takes the key.
    s.answers.models = models;
    expect(await again()).toMatchObject({ status: 200 });
    expect(await again()).toMatchObject({ status: 200 });
    expect(s.connection(id)).toMatchObject({
      version: before.connection.version + 1,
      keyEnding: '9b1c',
    });
    s.ask('properties', 'three');
    await s.turn();
    expect(s.sentWith.at(-1)).toBe('Bearer another-key-with-an-ending-9b1c');
  },
);

test.each([
  [unauthorized, 'ai_key_rejected'],
  [down, 'ai_provider_unanswered'],
] as const)(
  'an API provider that was never verified is not saved',
  async (answer, code) => {
    const s = (service = aiService());
    s.answers.models = answer;
    await expect(provider(s, 'One', 'first')).rejects.toThrow(code);
    expect(s.writer.read({ kind: 'connections' }).body).toMatchObject({
      items: [],
    });
  },
);

test('typed names are refused where the provider lists its models', async () => {
  const s = (service = aiService());
  const key = await s.addKey();
  expect(
    await s.edit({
      kind: 'typed-models',
      id: key,
      expectedVersion: s.connection(key).version,
      models: ['typed'],
    }),
  ).toMatchObject({ status: 422 });
});

test('checking the account clears how the last sign-in ended', async () => {
  const s = (service = aiService());
  const id = await s.signIn('a');
  s.browsers.get(await s.open(id))!(false);
  await s.turn(0);
  expect(s.connection(id).signIn).toMatchObject({ state: 'failed' });
  s.matches(id, 'a');
  expect(await s.act(id, 'recheck')).toMatchObject({ status: 200 });
  expect(s.connection(id).signIn).toBeNull();
});

test('a check that its model refused runs once the model works again', async () => {
  const s = (service = aiService());
  const key = await s.addKey();
  await s.configure({ main: await s.profile(key, 'api-model'), enabled: true });
  s.jobs.start();
  const { api, models } = s.answers;
  s.answers.api = () =>
    Response.json({ error: { code: 'model_not_found' } }, { status: 404 });
  s.ask('properties', 'refused');
  await s.turn();
  expect(s.sent).toHaveLength(1);
  const stopped = () =>
    s.retries().map(({ state, reason }) => ({ state, reason }));
  expect(stopped()).toEqual([{ state: 'stopped', reason: 'settings' }]);

  // The provider still does not have it.
  s.answers.models = () => list('other-model');
  await s.act(key, 'recheck');
  await s.turn(24 * 3_600_000);
  expect(s.sent).toHaveLength(1);

  // It has it again, and its next answer is too long for this question.
  s.answers.models = models;
  s.answers.api = () =>
    Response.json(
      { error: { code: 'context_length_exceeded' } },
      { status: 400 },
    );
  await s.act(key, 'recheck');
  await s.turn(5000);
  expect(s.sent).toHaveLength(2);
  expect(stopped()).toEqual([{ state: 'stopped', reason: 'input-too-long' }]);

  // A stop about the question itself outlives a check of the model.
  s.answers.api = api;
  s.answers.models = () => list('other-model');
  await s.act(key, 'recheck');
  s.answers.models = models;
  await s.act(key, 'recheck');
  await s.turn(24 * 3_600_000);
  expect(s.sent).toHaveLength(2);
  s.ask('properties', 'new');
  await s.turn();
  expect(s.published).toEqual(['new']);
});

test('a refused check waits for a model that comes back while AI is off and its provider is paused', async () => {
  const s = (service = aiService());
  const key = await s.addKey();
  await s.configure({ main: await s.profile(key, 'api-model'), enabled: true });
  s.jobs.start();
  const { api } = s.answers;
  const slow = Promise.withResolvers<Response>();
  s.answers.api = (check) =>
    check === 'slow'
      ? slow.promise
      : Response.json({ error: { code: 'model_not_found' } }, { status: 404 });
  s.ask('properties', 'refused');
  s.ask('properties', 'slow');
  await s.turn();
  expect(s.sent).toHaveLength(2);
  await s.configure({ enabled: false });
  await s.act(key, 'recheck');
  slow.resolve(new Response('{}', { status: 503 }));
  await s.turn();
  s.answers.api = api;
  await s.configure({ enabled: true });
  await s.turn();
  expect(s.connection(key)).toMatchObject({ reason: 'server-error' });
  expect(s.sent).toHaveLength(2);
  await s.turn(60_000);
  expect(s.published.sort()).toEqual(['refused', 'slow']);
});

test('a refused question that comes back tries the next model', async () => {
  const s = (service = aiService());
  const key = await s.addKey();
  await s.configure({ main: await s.profile(key, 'api-model'), enabled: true });
  s.jobs.start();
  const { api } = s.answers;
  s.answers.api = () => Response.json({}, { status: 400 });
  s.ask('properties', 'one');
  await s.turn();
  s.answers.api = api;
  s.ask('properties', 'one', 1);
  await s.turn();
  expect(s.published).toEqual(['one']);
  s.ask('properties', 'one');
  await s.turn(24 * 3_600_000);
  expect(s.sent).toHaveLength(2);
  // The owner can see why nothing happens.
  expect(s.retries()).toMatchObject([{ state: 'stopped', reason: 'rejected' }]);
  await s.configure({ main: await s.profile(key, 'other-model') });
  await s.turn();
  expect(s.sent).toHaveLength(3);
  expect(s.published).toEqual(['one', 'one']);
});

test('a refused question that comes back during an outage holds up no other', async () => {
  const s = (service = aiService());
  const key = await s.addKey();
  await s.configure({ main: await s.profile(key, 'api-model'), enabled: true });
  s.jobs.start();
  const { api } = s.answers;
  s.answers.api = () => Response.json({}, { status: 400 });
  s.ask('properties', 'one');
  await s.turn();
  s.answers.api = api;
  s.ask('properties', 'one', 1);
  await s.turn();
  s.answers.api = () => new Response('{}', { status: 503 });
  s.ask('properties', 'down');
  await s.turn();
  expect(s.connection(key)).toMatchObject({ reason: 'server-error' });
  s.ask('properties', 'one');
  await s.turn(0);
  const others = ['two', 'three', 'four', 'five'];
  for (const check of others) s.ask('properties', check);
  s.answers.api = api;
  await s.turn(3_600_000);
  expect(s.published.sort()).toEqual(['one', 'down', ...others].sort());
});

test('turning AI off keeps the reason a model refused a check', async () => {
  const s = (service = aiService());
  s.answers.models = () => list('api-model');
  const key = await provider(s, 'One', 'first');
  await s.configure({ main: await s.profile(key, 'api-model'), enabled: true });
  s.jobs.start();
  const { api, models } = s.answers;
  s.answers.api = () =>
    Response.json({ error: { code: 'model_not_found' } }, { status: 404 });
  s.ask('properties', 'one');
  await s.turn();
  const stop = { state: 'stopped', reason: 'settings' };
  expect(s.retries()).toMatchObject([stop]);
  await s.configure({ enabled: false });
  // A new key wakes the check, and the model is still missing.
  s.answers.models = () => list('other-model');
  await s.change(replace(s, key), 'second');
  await s.turn();
  expect(s.retries()).toMatchObject([stop]);
  Object.assign(s.answers, { api, models });
  await s.act(key, 'recheck');
  await s.configure({ enabled: true });
  await s.turn();
  expect(s.published).toEqual(['one']);
});
