import { openCommittedReader, type ConfigRecord } from '@accomplice/store';
import { defaultEmbeddingModel } from '@accomplice/ai';
import {
  appearanceKeys,
  conversationPreferenceKeys,
  servicePreferenceKeys,
  defaultMotionPreference,
  configRecordResponse,
  configListResponse,
  type ShortcutOverrides,
  routes,
} from '@accomplice/contract';
import { actionIdentity, type MutationRequest } from './actions.js';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { buildApp } from './app.js';
import { scratchProvider } from './dev/scratch/provider.js';
import { PublicationPermit } from './live/permit.js';
import { LiveProviders } from './live/providers.js';
import { LiveTransport } from './live/transport.js';
import {
  invalidMotionValues,
  motionValues,
} from './motion-config.test-support.js';
import { readSettings } from './settings.js';
import { waitFor } from './wait-for.test-support.js';

const entry = new URL('../dist/database-client.js', import.meta.url).href;
const { DatabaseWorker } = (await import(
  /* @vite-ignore */ entry
)) as typeof import('./database-client.js');

test('the job inventory names match the sealed emitted worker registrations', async () => {
  const inventory = readFileSync(
    new URL('../../../context-agent/wiki/jobs.md', import.meta.url),
    'utf8',
  );
  const [production, fixtures] = inventory
    .split('## Expected production registrations\n')[1]!
    .split('Fixture-only registration names:');
  const names = (text: string) =>
    [...text.matchAll(/`([a-z][a-z0-9.-]*)`/g)].map(([, name]) => name!);
  const productionTypes = production!
    .trim()
    .split('\n')
    .slice(2)
    .map((line) => {
      const match = /^\| `([a-z][a-z0-9.-]*)` \| .+ \|$/.exec(line);
      expect(match, line).not.toBeNull();
      return match![1]!;
    });
  const fixtureTypes = names(fixtures!.split('\n', 1)[0]!);
  const root = mkdtempSync(join(tmpdir(), 'accomplice-job-inventory-'));
  const actualFixtures: string[] = [];
  try {
    for (const [jobFixture, ownFixture] of [
      [undefined, undefined],
      ['resume', 'fixture.refresh'],
      ['resume-properties', 'property.fixture.number'],
      ['resume-ai', 'fixture.grouping-judge'],
    ] as const) {
      const actual: string[] = [];
      const history = vi.fn(async () => {
        throw new Error('An empty worker must not call Slack');
      });
      const worker = new DatabaseWorker(
        {
          filename: join(root, `${jobFixture ?? 'production'}.sqlite`),
          composition: 'development',
          slackLive: {},
          ...(jobFixture && { jobFixture }),
          jobInventoryFixture: true,
        },
        () => {},
        (event) => {
          if (event.event === 'worker' && event.outcome === 'registered')
            actual.push(event.type!);
        },
        undefined,
        history,
      );
      try {
        expect(await worker.ready).toBeUndefined();
        expect(actual.sort()).toEqual(
          [...productionTypes, ...(ownFixture ? [ownFixture] : [])].sort(),
        );
        if (ownFixture) actualFixtures.push(ownFixture);
        expect(history).not.toHaveBeenCalled();
      } finally {
        await worker.close();
      }
    }
    expect(actualFixtures.sort()).toEqual(fixtureTypes.sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the ready service reads committed views before embeddings start', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-worker-'));
  const filename = join(root, 'data.sqlite');
  const permit = new PublicationPermit();
  const worker = new DatabaseWorker(
    {
      filename,
      composition: 'development',
      scratch: true,
      publicationGate: permit.buffer,
    },
    () => {},
  );
  try {
    expect(await worker.ready).toBeUndefined();
    const reader = openCommittedReader(filename);
    const accessSecret = randomBytes(32);
    const app = buildApp({
      settings: readSettings({}),
      accessSecret,
      database: worker,
      lifecycle: { status: 'ready' },
      now: Date.now,
      version: '0.0.0',
      scratch: true,
      live: new LiveTransport(
        reader,
        permit,
        new LiveProviders([scratchProvider]),
        2,
        { warn() {}, debug() {} },
        undefined,
        () => 0, // This test controls startup, not the rendering deadline.
      ),
    });
    const headers = {
      host: 'localhost:43127',
      authorization: 'Bearer ' + accessSecret.toString('base64url'),
    };
    const command = (url: string) => app.inject({ url, headers });
    const snapshot = async () => {
      const response = await command('/v1/views/scratch/snapshot');
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        count: 1,
        items: [
          {
            itemRef: { kind: 'scratch', id: 'one' },
            fields: { title: 'fixture', rank: 0 },
          },
        ],
      });
    };
    const rebuildJob = () =>
      reader.readCommitted((db) =>
        db.get(sql`SELECT id FROM jobs WHERE type = 'embed.rebuild'`),
      );
    const pending = {
      status: 200,
      body: { rebuild: { phase: 'enumerating', throughPosition: null } },
    };
    try {
      expect((await command('/health')).json()).toMatchObject({
        status: 'ready',
        database: 'ok',
      });
      expect(rebuildJob()).toBeUndefined();
      expect(await worker.aiRead({ kind: 'embeddings-status' })).toMatchObject(
        pending,
      );
      expect(
        await worker.mutate({
          identity: {
            identity: 'scratch-one',
            requestHash: 'scratch-one',
            route: 'createScratchItem',
          },
          input: {
            route: 'createScratchItem',
            params: undefined,
            body: { id: 'one', title: 'fixture', rank: 0 },
          },
          updatedAtMs: Date.now(),
        }),
      ).toMatchObject({ status: 201 });
      await snapshot();

      // Rejection proves optional startup ran without making a model usable.
      const models = join(root, 'models');
      mkdirSync(models);
      writeFileSync(
        join(models, defaultEmbeddingModel.sha256 + '.gguf'),
        'invalid fixture',
      );
      worker.startEmbeddings();
      const status = await vi.waitFor(
        async () => {
          const reply = await worker.aiRead({ kind: 'embeddings-status' });
          expect(reply).toMatchObject({
            status: 200,
            body: {
              download: { state: 'retrying', reason: 'checksum-mismatch' },
            },
          });
          return reply;
        },
        { timeout: 3000 },
      );
      expect(status).toMatchObject(pending);
      expect(rebuildJob()).toBeUndefined();
      await snapshot();
    } finally {
      await app.close();
      reader.close();
    }
  } finally {
    await worker.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

test('the built worker waits for migration, validates writes, and preserves revisions on disk', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-worker-'));
  const filename = join(root, 'data.sqlite');
  const writer = new Sqlite(filename, { timeout: 0 });
  writer.pragma('journal_mode = WAL');
  writer.exec('BEGIN IMMEDIATE');
  let worker: InstanceType<typeof DatabaseWorker> | undefined;
  let crashed = false;
  const onExit = () => {
    crashed = true;
  };
  try {
    worker = new DatabaseWorker(
      { filename, composition: 'development' },
      onExit,
    );
    let reported = false;
    void worker.ready.then(() => {
      reported = true;
    });
    // The worker cannot commit until this connection ends its transaction.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reported).toBe(false);
    writer.close();

    expect(await worker.ready).toBeUndefined();
    expect(await worker.probe()).toBe(true);
    expect(await worker.list('missing')).toEqual({
      ok: false,
      code: 'unknown_namespace',
    });
    const value = { enabled: true, credential: { secretRef: 'test' } };
    const saved = {
      namespace: 'dev.test',
      key: 'one',
      value,
      revision: 1,
      updatedAtMs: 32,
    };
    const mutation = (
      value: ConfigRecord['value'],
      identity: string,
      at: number,
    ): MutationRequest => ({
      identity: { identity, requestHash: identity, route: 'putConfig' },
      input: {
        route: 'putConfig',
        params: { namespace: 'dev.test', key: 'one' },
        body: { value },
      },
      updatedAtMs: at,
    });
    const original = mutation(value, 'first-request', 32);
    expect(await worker.mutate(original)).toEqual({ status: 200, body: saved });
    expect(
      await worker.mutate(
        mutation(
          { enabled: true, credential: 'synthetic-private-value' },
          'invalid',
          33,
        ),
      ),
    ).toMatchObject({
      status: 400,
      body: { error: { code: 'invalid_config' } },
    });
    await worker.close();

    worker = new DatabaseWorker(
      { filename, composition: 'development' },
      onExit,
    );
    expect(await worker.ready).toBeUndefined();
    expect(await worker.mutate({ ...original, updatedAtMs: 500 })).toEqual({
      status: 200,
      body: saved,
    });
    expect(await worker.list('dev.test')).toEqual({
      ok: true,
      value: [saved],
    });
    expect(crashed).toBe(false);
  } finally {
    if (writer.open) writer.close();
    await worker?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the worker distinguishes migration failures from database open failures', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-worker-'));
  const fail = async (filename: string) => {
    const worker = new DatabaseWorker(
      { filename, composition: 'standard' },
      () => {
        throw new Error(
          'Startup failure should have a stable stage, not a crash',
        );
      },
    );
    const stage = await worker.ready;
    await worker.close();
    return stage;
  };
  try {
    const filename = join(root, 'data.sqlite');
    const db = new Sqlite(filename);
    db.exec('CREATE TABLE config_records (obstruction text)');
    db.close();
    expect(await fail(filename)).toBe('migration');

    const directory = join(root, 'obstruction');
    mkdirSync(directory);
    expect(await fail(directory)).toBe('database');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the emitted writer validates ui.motion in standard and keeps it on development restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-motion-'));
  const filename = join(root, 'data.sqlite');
  const mutation = (
    key: string,
    value: ConfigRecord['value'],
  ): MutationRequest => {
    const params = { namespace: 'ui', key };
    const body = { value };
    return {
      identity: actionIdentity(
        randomUUID(),
        routes.putConfig.operationId,
        params,
        body,
      ),
      input: { route: 'putConfig', params, body },
      updatedAtMs: 32,
    };
  };

  let worker = new DatabaseWorker(
    { filename, composition: 'standard' },
    () => {},
  );
  try {
    expect(await worker.ready).toBeUndefined();
    expect(await worker.list('ui')).toEqual({ ok: true, value: [] });
    expect(defaultMotionPreference.style).toBe('slide');

    for (const invalid of [
      mutation('other', motionValues[0]!),
      ...invalidMotionValues.map((value) => mutation('motion', value)),
    ]) {
      expect(await worker.mutate(invalid)).toMatchObject({
        status: 400,
        body: { error: { code: 'invalid_config' } },
      });
    }
    expect(await worker.list('ui')).toEqual({ ok: true, value: [] });
    const calmValue = motionValues.at(-1)!;
    const calm = mutation('motion', calmValue);
    for (const [index, value] of motionValues.entries()) {
      const write = value.style === 'calm' ? calm : mutation('motion', value);
      expect(await worker.mutate(write)).toMatchObject({
        status: 200,
        body: { value, revision: index + 1 },
      });
    }
    await worker.close();

    worker = new DatabaseWorker(
      { filename, composition: 'development' },
      () => {},
    );
    expect(await worker.ready).toBeUndefined();
    const saved = {
      namespace: 'ui',
      key: 'motion',
      value: calmValue,
      revision: motionValues.length,
      updatedAtMs: 32,
    };
    expect(await worker.mutate({ ...calm, updatedAtMs: 50 })).toEqual({
      status: 200,
      body: saved,
    });
    for (const value of invalidMotionValues)
      expect(await worker.mutate(mutation('motion', value))).toMatchObject({
        status: 400,
        body: { error: { code: 'invalid_config' } },
      });
    expect(await worker.list('ui')).toEqual({ ok: true, value: [saved] });
    expect(
      await worker.mutate(mutation('motion', motionValues[0]!)),
    ).toMatchObject({
      status: 200,
      body: { value: motionValues[0], revision: saved.revision + 1 },
    });
  } finally {
    await worker.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the emitted worker quarantines incompatible work before ready and runs healthy work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-upgrade-'));
  const filename = join(root, 'data.sqlite');
  let worker: InstanceType<typeof DatabaseWorker> | undefined;
  try {
    worker = new DatabaseWorker(
      { filename, composition: 'standard', jobFixture: 'seed-pending' },
      () => {},
    );
    expect(await worker.ready).toBeUndefined();
    await worker.close();

    const writer = new Sqlite(filename);
    try {
      writer.exec(`
        INSERT INTO jobs(type, key, payload, state, priority_class, base_priority, run_after,
          first_triggered_at, max_wait_until, last_trigger_seq, not_before, created_at, updated_at, execution_mode)
        VALUES ('fixture.old', 'fixture.old:one', '{"unsafe":"private-payload"}', 'pending', 'normal',
          0, 0, 0, 0, 100, 0, 0, 0, 'handler');
        INSERT INTO jobs(type, key, payload, state, priority_class, base_priority, run_after,
          first_triggered_at, max_wait_until, last_trigger_seq, not_before, created_at, updated_at,
          execution_mode, current_attempt_id, lease_expires_at)
        VALUES ('fixture.refresh', 'fixture.refresh:invalid', '{"unsafe":"private-payload"}', 'running',
          'normal', 0, 0, 0, 0, 101, 0, 0, 0, 'handler', 'interrupted', 999999);
        INSERT INTO job_attempts(id, job_id, started) VALUES ('interrupted', last_insert_rowid(), 0);
      `);
    } finally {
      writer.close();
    }

    const diagnostics: unknown[] = [];
    worker = new DatabaseWorker(
      { filename, composition: 'standard', jobFixture: 'resume' },
      () => {},
      (event) => diagnostics.push(event),
    );
    expect(await worker.ready).toBeUndefined();
    expect(await worker.probe()).toBe(true);
    const reader = new Sqlite(filename, { readonly: true });
    try {
      const effect = reader.prepare('SELECT id FROM fixture_effects');
      await waitFor(() => effect.get(), {
        deadlineMs: 10_000,
        intervalMs: 50,
        description: 'the valid recovery job effect',
      });
      expect(effect.all()).toEqual([{ id: 'one' }]);
      expect(
        reader
          .prepare("SELECT last_error FROM jobs WHERE state='dead' ORDER BY id")
          .all(),
      ).toEqual([
        { last_error: 'unknown-job-type' },
        { last_error: 'invalid-job-payload' },
      ]);
      expect(
        reader
          .prepare("SELECT outcome FROM job_attempts WHERE id='interrupted'")
          .get(),
      ).toEqual({
        outcome: 'quarantined',
      });
      expect(JSON.stringify(diagnostics)).not.toMatch(
        /private-payload|fixture\.old/,
      );
    } finally {
      reader.close();
    }
  } finally {
    await worker?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('appearance writes and receipts survive a restart of the emitted writer', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-appearance-'));
  const filename = join(root, 'data.sqlite');
  const path = '/v1/config/ui';
  const accessSecret = randomBytes(32);
  const headers = {
    host: 'localhost:43127',
    authorization: 'Bearer ' + accessSecret.toString('base64url'),
  };
  const keys = [
    ...appearanceKeys,
    ...conversationPreferenceKeys,
    ...servicePreferenceKeys,
  ];
  const identities = keys.map(() => randomUUID());
  const values = {
    themeMode: 'dark',
    accent: 'teal',
    appIcon: 'stack',
    typeface: 'system',
    density: 'regular',
    conversationAvatars: false,
    conversationDates: 'relative',
    conversationTimeFormat: '24-hour',
    conversationPlaceDividerAlignment: 'center',
    conversationFollowUpTimes: 'always',
    logRejectedEvents: true,
  };
  async function useWriter(
    composition: 'standard' | 'development',
    check: (app: ReturnType<typeof buildApp>) => Promise<void>,
  ) {
    const worker = new DatabaseWorker({ filename, composition }, () => {});
    try {
      await worker.ready;
      const app = buildApp({
        settings: readSettings({}),
        accessSecret,
        database: worker,
        lifecycle: { status: 'ready' },
        now: () => (composition === 'standard' ? 10 : 20),
        version: 'test',
      });
      try {
        await check(app);
      } finally {
        await app.close();
      }
    } finally {
      await worker.close();
    }
  }
  async function put(app: ReturnType<typeof buildApp>, i: number) {
    const key = keys[i]!;
    const response = await app.inject({
      url: path + '/' + key,
      method: 'PUT',
      headers: { ...headers, 'idempotency-key': identities[i]! },
      payload: { value: values[key] },
    });
    expect(response.statusCode).toBe(200);
    return response.json();
  }
  const committed: unknown[] = [];
  try {
    await useWriter('standard', async (app) => {
      const initial = await app.inject({ url: path, headers });
      expect(initial.statusCode).toBe(200);
      expect(initial.json()).toEqual({ namespace: 'ui', records: [] });
      for (const [i, key] of keys.entries()) {
        const saved = await put(app, i);
        expect(saved).toMatchObject({
          namespace: 'ui',
          key,
          value: values[key],
          revision: 1,
          updatedAtMs: 10,
        });
        committed.push(saved);
      }
    });
    await useWriter('development', async (app) => {
      const stored = await app.inject({ url: path, headers });
      expect(stored.statusCode).toBe(200);
      expect(stored.json()).toMatchObject({
        namespace: 'ui',
        records: expect.arrayContaining(committed),
      });
      expect(stored.json().records).toHaveLength(keys.length);
      for (const i of keys.keys())
        expect(await put(app, i)).toEqual(committed[i]);
      expect((await app.inject({ url: path, headers })).json()).toEqual(
        stored.json(),
      );
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

test('the shortcuts map commits atomically, replays once, and survives a writer restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'accomplice-shortcuts-'));
  const filename = join(root, 'data.sqlite');
  const accessSecret = randomBytes(32);
  const headers = {
    host: 'localhost:43127',
    authorization: 'Bearer ' + accessSecret.toString('base64url'),
  };
  const path = '/v1/config/ui';
  const identity = randomUUID();
  const value: ShortcutOverrides = {
    nextItem: [],
    done: [[{ key: 'j', modifiers: [] }]],
    undo: [
      [{ key: 'z', modifiers: ['Meta'] }],
      [{ key: 'u', modifiers: ['Meta'] }],
    ],
  };
  async function useWriter(
    composition: 'standard' | 'development',
    check: (app: ReturnType<typeof buildApp>) => Promise<void>,
  ) {
    const worker = new DatabaseWorker({ filename, composition }, () => {});
    try {
      await worker.ready;
      const app = buildApp({
        settings: readSettings({}),
        accessSecret,
        database: worker,
        lifecycle: { status: 'ready' },
        now: () => 10,
        version: 'test',
      });
      try {
        await check(app);
      } finally {
        await app.close();
      }
    } finally {
      await worker.close();
    }
  }
  const write = (
    app: ReturnType<typeof buildApp>,
    key: string,
    value: unknown,
    id = randomUUID(),
  ) =>
    app.inject({
      url: path + '/' + key,
      method: 'PUT',
      headers: { ...headers, 'idempotency-key': id },
      payload: { value },
    });
  async function list(app: ReturnType<typeof buildApp>) {
    const response = await app.inject({ url: path, headers });
    expect(response.statusCode).toBe(200);
    return configListResponse.parse(response.json()).records;
  }

  try {
    await useWriter('standard', async (app) => {
      expect((await write(app, 'density', 'regular')).statusCode).toBe(200);
      const response = await write(app, 'shortcuts', value, identity);
      expect(response.statusCode).toBe(200);
      const saved = configRecordResponse.parse(response.json());
      expect(saved).toMatchObject({
        key: 'shortcuts',
        namespace: 'ui',
        revision: 1,
        value,
      });
      for (const invalid of [
        { done: [[{ key: 'z', modifiers: ['Meta'] }]], undo: [] },
        { nextItem: [[{ key: 'j', modifiers: ['Alt'] }]] },
        { done: [[{ key: 'j', modifiers: [] }]] },
      ]) {
        const rejected = await write(app, 'shortcuts', invalid);
        expect(rejected.statusCode).toBe(400);
        expect(rejected.json()).toMatchObject({
          error: { code: 'invalid_config' },
        });
      }
      expect((await write(app, 'shortcuts', value, identity)).json()).toEqual(
        saved,
      );
      expect(
        (await list(app)).find((record) => record.key === 'shortcuts'),
      ).toEqual(saved);
    });
    await useWriter('development', async (app) => {
      expect(
        (await list(app)).find((record) => record.key === 'shortcuts'),
      ).toMatchObject({ value, revision: 1 });
      const response = await write(app, 'shortcuts', {});
      expect(response.statusCode).toBe(200);
      expect(configRecordResponse.parse(response.json())).toMatchObject({
        value: {},
        revision: 2,
      });
      expect(await list(app)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            key: 'density',
            value: 'regular',
            revision: 1,
          }),
          expect.objectContaining({ key: 'shortcuts', value: {}, revision: 2 }),
        ]),
      );
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
