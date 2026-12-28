import { afterEach, beforeEach, expect, test } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { ApplicationDatabase } from '@accomplice/store';
import {
  applyEdit,
  planEdit,
  readConfiguration,
  readinessChange,
  rejectModel,
  type Edit,
  type ReadinessKey,
  activateBinding,
  connectionById,
  connectionForEndpoint,
  connectionModels,
  createConnection,
  saveCatalog,
  type AccountEvidence,
  ConfigError,
  type ProfileInput,
  checkProvider,
  checkConfigured,
  historicalIdentity,
  resolveCheck,
  resultIdentity,
  aiSubscriptionBindings,
  recipes,
  type Recipe,
} from '@accomplice/ai';

let db: ApplicationDatabase;
let nonce: number;
let woken: ReadinessKey[];
/** What the fake provider lists, or the HTTP status it answers with. */
let provider: { models: string[] } | { status: number };
beforeEach(() => {
  db = new ApplicationDatabase(':memory:');
  db.migrate();
  db.changeLog.registerKind('ai.readiness.changed', readinessChange);
  nonce = 0;
  woken = [];
  provider = { models: ['small', 'large'] };
});
afterEach(() => db.close());

/** An owner's edit, as the service runs it: plan, ask the provider, commit. */
async function edit(value: Edit) {
  const id = 'edit-' + ++nonce;
  const plan = db.readCommitted((r) => planEdit(r, value, id, nonce));
  const results = await Promise.all(
    plan.checks.map((check) =>
      checkProvider(check, 'secret', async () =>
        'status' in provider
          ? Response.json({}, { status: provider.status })
          : Response.json({ data: provider.models.map((id) => ({ id })) }),
      ),
    ),
  );
  return db.transaction((tx) =>
    applyEdit(tx, plan, results, id, nonce, (key) => woken.push(key)),
  );
}
const read = <T>(fn: Parameters<typeof db.readCommitted<T>>[0]) =>
  db.readCommitted(fn);
const resolve = (recipe: Recipe) => read((r) => resolveCheck(r, recipe));
const settings = () =>
  read((r) => readConfiguration(r, { kind: 'configuration' })) as {
    version: number;
    enabled: boolean;
    mainProfileId: string | null;
  };
const configure = (
  change: Omit<
    Extract<Edit, { kind: 'configuration' }>,
    'kind' | 'expectedVersion'
  >,
) =>
  edit({
    kind: 'configuration',
    expectedVersion: settings().version,
    ...change,
  });
const profile = (
  id: string,
  connectionId: string,
  model = 'small',
  options: ProfileInput['settings'] = {},
  expectedRevisionId?: string,
) =>
  edit({
    kind: 'profile',
    id,
    value: {
      name: id,
      kind: 'language',
      model,
      target: { kind: 'remote', connectionId },
      settings: options,
    },
    ...(expectedRevisionId && { expectedRevisionId }),
  });

async function apiKey(id: string, baseAddress = 'https://gateway.test/v1') {
  await edit({ kind: 'credential', id: id + '-key', name: id, stage: true });
  await edit({
    kind: 'endpoint',
    id,
    value: {
      name: id,
      protocol: 'openai-compatible',
      baseAddress,
      credentialId: id + '-key',
    },
  });
  return read((r) => connectionForEndpoint(r, id))!.id;
}
const account = (identity: string, login: string): AccountEvidence => ({
  kind: 'account',
  identity,
  label: 'Fixture',
  login,
});
function seat(id: string, identity: string, models = ['small', 'large']) {
  db.transaction(({ db: tx }) => {
    createConnection(tx, {
      id,
      kind: 'claude-subscription',
      label: id,
      endpointId: null,
      billing: 'subscription',
    });
    const binding = activateBinding(tx, id, account(identity, id + ':1'));
    list(tx, id, binding.id, models);
  });
  return id;
}
const list = (
  tx: Parameters<typeof saveCatalog>[0],
  id: string,
  binding: number,
  models: string[],
) =>
  saveCatalog(
    tx,
    id,
    binding,
    models.map((model) => ({ id: model, type: 'language', capabilities: {} })),
    1,
  );

test('nothing runs until a provider, a main model and the switch are all set', async () => {
  for (const recipe of recipes)
    expect(resolve(recipe)).toMatchObject({
      status: 'needs-setup',
      selected: undefined,
      blocked: 'needs-setup:check:' + recipe,
    });
  await expect(configure({ enabled: true })).rejects.toThrow(ConfigError);

  const connection = await apiKey('gateway');
  await profile('main', connection);
  // A model that exists but was not chosen is never picked up.
  expect(resolve('properties').selected).toBeUndefined();
  expect(read((r) => checkConfigured(r, 'properties'))).toBe(false);

  await configure({ main: 'main' });
  expect(resolve('properties')).toMatchObject({
    status: 'off',
    selected: { revision: { profileId: 'main' } },
  });
  expect(read((r) => checkConfigured(r, 'properties'))).toBe(true);
  expect(woken).toEqual([]);

  await configure({ enabled: true });
  expect(resolve('properties').status).toBe('ready');
  expect([...woken].sort()).toEqual([...recipes].sort());

  // Clearing the main model turns AI off with it.
  await configure({ main: null });
  expect(settings()).toMatchObject({ enabled: false, mainProfileId: null });
  expect(resolve('properties')).toMatchObject({
    status: 'needs-setup',
    selected: undefined,
  });
});

test('an exception stays put while other steps follow the main model', async () => {
  const connection = await apiKey('gateway');
  await profile('main', connection);
  await profile('other', connection, 'large');
  await configure({
    main: 'main',
    enabled: true,
    checks: { properties: 'main', 'grouping-split': 'other' },
  });
  const chosen = () => ({
    summary: resolve('properties').profileId,
    split: resolve('grouping-split').profileId,
    pair: resolve('grouping-pair').profileId,
  });
  expect(chosen()).toEqual({ summary: 'main', split: 'other', pair: 'main' });

  // Naming the main model for a step is still that step's own choice.
  await configure({ main: 'other' });
  expect(chosen()).toEqual({ summary: 'main', split: 'other', pair: 'other' });
  expect(resolve('properties').followsMain).toBe(false);

  await configure({ checks: { properties: null } });
  expect(chosen().summary).toBe('other');
  expect(resolve('properties').followsMain).toBe(true);
});

test('a stale or invalid choice changes nothing', async () => {
  const connection = await apiKey('gateway');
  await profile('main', connection);
  await configure({ main: 'main' });
  const before = settings();
  await expect(
    edit({ kind: 'configuration', expectedVersion: 1, enabled: true }),
  ).rejects.toThrow('ai_edit_conflict');
  for (const change of [
    { main: 'missing' },
    { main: 'fast' }, // A profile from before connections existed.
    { main: 'local' }, // The Search model.
    { checks: { properties: 'missing' } },
    { main: null, enabled: true },
  ])
    await expect(configure(change)).rejects.toThrow('invalid_config');
  expect(settings()).toEqual(before);
});

test('confirming the same account again leaves every choice and model working', async () => {
  const id = seat('claude', 'person');
  await profile('main', id);
  await configure({ main: 'main', enabled: true });
  const before = resolve('properties');

  db.transaction((tx) => {
    activateBinding(tx.db, id, account('person', 'claude:2'));
  });
  const after = resolve('properties');
  expect(after).toMatchObject({ status: 'ready', profileId: 'main' });
  expect(after.selected!.identity).toBe(before.selected!.identity);
  // Anything prepared under the earlier sign-in is out of date.
  expect(after.selected!.connection.generation).toBeGreaterThan(
    before.selected!.connection.generation,
  );

  // A different account keeps the choice but must prove it offers the model.
  const binding = db.transaction((tx) =>
    activateBinding(tx.db, id, account('someone else', 'claude:3')),
  );
  expect(resolve('properties')).toMatchObject({
    status: 'needs-setup',
    reason: 'unchecked',
    profileId: 'main',
  });
  db.transaction((tx) => list(tx.db, id, binding.id, ['small']));
  expect(resolve('properties').status).toBe('ready');
  expect(
    read((r) => r.select().from(aiSubscriptionBindings).all()).map(
      ({ id, ordinal }) => [id, ordinal],
    ),
  ).toEqual([
    [1, 1],
    [2, 2],
    [3, 3],
  ]);
});

test('disconnecting one provider leaves the others and their choices alone', async () => {
  const first = seat('first', 'person');
  const second = seat('second', 'another person');
  const api = await apiKey('gateway');
  await profile('on-first', first);
  await profile('on-second', second);
  await profile('on-api', api);
  await configure({
    main: 'on-first',
    enabled: true,
    checks: { 'outcome-evidence': 'on-second', properties: 'on-api' },
  });
  const disconnect = (id: string) =>
    edit({
      kind: 'disconnect',
      id,
      expectedVersion: read((r) => connectionById(r, id))!.version,
    });

  await disconnect(second);
  expect(resolve('outcome-evidence')).toMatchObject({
    status: 'ready',
    profileId: 'on-first',
    followsMain: true,
  });
  expect(resolve('properties').profileId).toBe('on-api');

  // Losing the main model turns AI off. It never moves to another provider.
  await disconnect(first);
  expect(settings()).toMatchObject({ enabled: false, mainProfileId: null });
  expect(resolve('outcome-evidence').selected).toBeUndefined();
  expect(resolve('properties')).toMatchObject({
    status: 'off',
    profileId: 'on-api',
  });

  // A new connection gets fresh numbers, not the retired ones.
  seat('third', 'person');
  expect(
    read((r) =>
      r
        .select()
        .from(aiSubscriptionBindings)
        .where(eq(aiSubscriptionBindings.connectionId, 'third'))
        .get(),
    ),
  ).toMatchObject({ id: 4, ordinal: 1 });
});

test('a failed or late refresh keeps the earlier model list', async () => {
  const connection = await apiKey('gateway');
  await profile('main', connection);
  await configure({ main: 'main', enabled: true });
  const models = () =>
    read((r) => connectionModels(r, connection)).map(({ modelId }) => modelId);
  expect(models()).toEqual(['large', 'small']);

  provider = { status: 503 };
  await edit({ kind: 'test', id: 'gateway' });
  expect(models()).toEqual(['large', 'small']);
  expect(resolve('properties')).toMatchObject({
    status: 'invalid',
    reason: 'unreachable',
  });

  provider = { models: ['large'] };
  await edit({ kind: 'test', id: 'gateway' });
  expect(models()).toEqual(['large']);
  expect(resolve('properties')).toMatchObject({
    status: 'invalid',
    reason: 'model-unavailable',
  });

  const old = read((r) => connectionById(r, connection))!.activeBinding!;
  const { version } = read((r) =>
    r.get<{ version: number }>(sql`SELECT version FROM ai_credentials`),
  )!;
  await edit({
    kind: 'credential',
    id: 'gateway-key',
    name: 'New key',
    expectedVersion: version,
    stage: true,
  });
  expect(db.transaction((tx) => list(tx.db, connection, old, ['stale']))).toBe(
    false,
  );
  expect(models()).toEqual(['large']);
});

test('a provider without a model list uses the names the owner typed', async () => {
  provider = { status: 404 };
  const connection = await apiKey('gateway');
  await profile('main', connection, 'typed');
  await configure({ main: 'main' });
  await expect(configure({ enabled: true })).rejects.toThrow('invalid_config');
  const typed = (models: string[]) =>
    edit({
      kind: 'typed-models',
      id: connection,
      models,
      expectedVersion: read((r) => connectionById(r, connection))!.version,
    });
  await typed(['typed', 'typed', 'other']);
  await configure({ enabled: true });
  expect(resolve('properties').status).toBe('ready');
  expect(
    read((r) => connectionModels(r, connection)).map(({ modelId, source }) => [
      modelId,
      source,
    ]),
  ).toEqual([
    ['other', 'typed'],
    ['typed', 'typed'],
  ]);

  // The second of two edits made from one version is refused.
  const { version } = read((r) => connectionById(r, connection))!;
  const late = (models: string[]) =>
    edit({
      kind: 'typed-models',
      id: connection,
      models,
      expectedVersion: version,
    });
  await late(['typed', 'first']);
  await expect(late(['typed', 'second'])).rejects.toThrow('ai_edit_conflict');
  expect(
    read((r) => connectionModels(r, connection)).map(({ modelId }) => modelId),
  ).toEqual(['first', 'typed']);

  // A refresh keeps the names and does not get in the way of an edit.
  const saved = read((r) => connectionById(r, connection))!.version;
  await edit({ kind: 'test', id: 'gateway' });
  expect(read((r) => connectionById(r, connection))!.version).toBe(saved);
  expect(resolve('properties').status).toBe('ready');
  for (const names of [
    Array.from({ length: 101 }, (_, i) => 'model-' + i),
    ['é'.repeat(129)],
    [' '],
  ])
    await expect(typed(names)).rejects.toThrow('invalid_config');

  provider = { models: ['small'] };
  await edit({ kind: 'test', id: 'gateway' });
  await expect(typed(['typed'])).rejects.toThrow('ai_action_unsupported');
});

test('renaming a key changes nothing, and replacing it needs a fresh check', async () => {
  const connection = await apiKey('gateway');
  await profile('main', connection);
  await configure({ main: 'main', enabled: true });
  const before = resolve('properties').selected!;
  const change = (stage: boolean) =>
    edit({
      kind: 'credential',
      id: 'gateway-key',
      name: 'Renamed',
      stage,
      expectedVersion: resolve('properties').selected!.credential!.version,
    });
  await change(false);
  expect(resolve('properties')).toMatchObject({
    status: 'ready',
    selected: {
      connection: { activeBinding: before.connection.activeBinding },
    },
  });

  provider = { status: 401 };
  await change(true);
  expect(resolve('properties')).toMatchObject({
    status: 'invalid',
    reason: 'unauthorized',
  });
  provider = { models: ['small'] };
  await change(true);
  const after = resolve('properties');
  expect(after.status).toBe('ready');
  expect(after.selected!.connection.activeBinding).not.toBe(
    before.connection.activeBinding,
  );
  expect(after.selected!.identity).toBe(before.identity);
});

test('a model the provider refuses stops only the steps that use it', async () => {
  const connection = await apiKey('gateway');
  await profile('main', connection);
  await profile('other', connection, 'large');
  await configure({
    main: 'main',
    enabled: true,
    checks: { properties: 'other' },
  });
  const { revision, connection: row } = resolve('properties').selected!;
  const reject = (binding: number) =>
    db.transaction((tx) =>
      rejectModel(
        tx,
        revision.id,
        binding,
        { status: 'invalid', reason: 'model-unavailable', checkedAt: 1 },
        () => undefined,
      ),
    );
  reject(row.activeBinding! + 1);
  expect(resolve('properties').status).toBe('ready');
  reject(row.activeBinding!);
  expect(resolve('properties')).toMatchObject({
    status: 'invalid',
    reason: 'model-unavailable',
    profileId: 'other',
  });
  expect(resolve('outcome-evidence').status).toBe('ready');
});

test('options are checked against the provider, not only the model', async () => {
  const api = await apiKey('gateway');
  const claude = seat('claude', 'person');
  await expect(
    profile('a', api, 'small', { thinking: 'adaptive' }),
  ).rejects.toThrow('invalid_config');
  await expect(
    profile('b', claude, 'small', { effort: 'low' }),
  ).rejects.toThrow('invalid_config');
  await expect(profile('c', 'missing')).rejects.toThrow('invalid_config');
});

test('results are matched by provider and model, never by account, key or profile', () => {
  const api = {
    protocol: 'openai-compatible',
    baseAddress: 'https://gateway.test/v1',
  } as const;
  const same = resultIdentity(api, 'small');
  expect(same).toMatch(/^[a-f0-9]{64}$/);
  const others = [
    resultIdentity(api, 'large'),
    resultIdentity({ ...api, baseAddress: 'https://gateway.test/v2' }, 'small'),
    resultIdentity({ ...api, protocol: 'anthropic-messages' }, 'small'),
    resultIdentity('claude-subscription', 'small'),
  ];
  expect(new Set([same, ...others]).size).toBe(5);

  db.transaction(({ db: tx }) => {
    tx.run(sql`PRAGMA defer_foreign_keys = ON`);
    tx.run(sql`INSERT INTO ai_profiles VALUES ('old','language','old:2')`);
    tx.run(sql`INSERT INTO ai_endpoints (id,name,protocol,base_address)
      VALUES ('edited','Edited','openai-compatible','https://moved.test')`);
    tx.run(sql`INSERT INTO ai_profile_revisions VALUES
      ('old:1','old',1,'Old',1,'small','{}',${JSON.stringify({
        kind: 'remote',
        endpointId: 'edited',
        credentialId: 'any',
        allowInsecureLoopback: false,
        ...api,
      })},'edited'),
      ('old:2','old',2,'Old',1,'small','{}',${JSON.stringify({
        kind: 'subscription',
        connectionId: 'claude-team',
        bindingRevision: 7,
      })},NULL)`);
  });
  const old = (id: string, revision: number) =>
    read((r) => historicalIdentity(r, id, revision));
  expect(old('old', 1)).toBe(same);
  expect(old('old', 2)).toBe(resultIdentity('claude-subscription', 'small'));
  expect(old('old', 3)).toBeUndefined();
  expect(old('local', 2)).toBeUndefined();
});
