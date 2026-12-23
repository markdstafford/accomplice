import Sqlite from 'better-sqlite3';
import { CoveredHttp } from './covered-http.js';
import { encodeCoveredReply } from './covered-reply.js';
import { conversationNow } from './conversation-reservation.js';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  Conversations,
  registerConversationTuning,
} from '@accomplice/conversations';
import { Jobs } from '@accomplice/jobs';
import { Participants, Trust } from '@accomplice/participants';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
  type ReadDatabase,
} from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, onTestFinished, test, vi } from 'vitest';
import { errorReply } from './actions.js';
import { buildApp, unavailableDuringBoot } from './app.js';
import { performParticipantAction } from './participant-http.js';
import { readSettings } from './settings.js';
import { ProfileHttp } from './profile-http.js';
import { ProfileWriter } from './profile-writer.js';
import { PublicationPermit } from './live/permit.js';

const now = () => 2_000_000_000_000;
const version = { kind: 'snapshot', sequence: 1 } as const;

function installation(viewer: string, canReadProof: boolean) {
  const db = new ApplicationDatabase(':memory:', now);
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs, { now });
  const records = new CommonRecords(db, properties, jobs);
  const sourceId = randomUUID();
  const identity = (identifier: string) => ({ sourceId, identifier });
  const trust = new Trust([
    { sourceId, kinds: ['source-account-link'], subjects: ['person'] },
  ]);
  const participants = new Participants(
    db,
    properties,
    jobs,
    records,
    trust,
    now,
  );
  const namespaces = new NamespaceRegistry();
  registerConversationTuning(namespaces);
  const config = new ConfigurationStore(db, namespaces);
  const conversations = new Conversations(
    db,
    jobs,
    records,
    properties,
    config,
    (snapshot, author, reader) =>
      participants.visibleAuthor(snapshot, author, reader),
    now,
  );
  const invalidate = vi.fn();
  participants.onVisibleAuthorsChanged((tx, refs) => {
    invalidate(refs);
    conversations.authorsChanged(tx, refs);
  });
  conversations.initialize();
  properties.seal();

  const settings = readSettings({});
  const accessSecret = randomBytes(32);
  const unrelated = () => {
    throw new Error('Account identity must not read profile settings');
  };
  const profile = new ProfileWriter(
    db,
    { record: 'installation', active: ['installation'] },
    participants,
    { profileTopics: unrelated },
    { importantPlaceChanged: unrelated },
    unrelated,
    unrelated,
    unrelated,
  );
  const directory = vi.spyOn(participants, 'listVisible');
  const detailRead = vi.spyOn(participants, 'detail');
  const readCommitted = db.readCommitted.bind(db);
  let identityRequests = 0;
  let workerSql = 0;
  let snapshots = 0;
  let countWorker = false;
  // Every builder in these two read paths is executed once.
  const countSql = (db: ReadDatabase, count: () => void): ReadDatabase =>
    new Proxy(db, {
      get(target, key, receiver) {
        if (key === 'get' || key === 'select' || key === 'all') {
          return (...args: unknown[]) => {
            count();
            return Reflect.apply(target[key], target, args);
          };
        }
        return Reflect.get(target, key, receiver);
      },
    });
  vi.spyOn(db, 'readCommitted').mockImplementation((read) =>
    readCommitted((db) => {
      if (!countWorker) return read(db);
      snapshots++;
      return read(countSql(db, () => workerSql++));
    }),
  );
  let afterSnapshot:
    | ((
        reservation: import('./conversation-reservation.js').ConversationReservation,
      ) => void)
    | undefined;
  const attempt = vi.fn();
  const permit = new PublicationPermit();
  const outcomes: boolean[] = [];
  const run = permit.run.bind(permit);
  vi.spyOn(permit, 'run').mockImplementation((enter, signal) =>
    run(() => {
      const result = enter();
      outcomes.push(result === 'submitted');
      return result;
    }, signal),
  );
  const app = buildApp({
    settings,
    accessSecret,
    now,
    lifecycle: { status: 'ready' },
    version: 'test',
    profile: new ProfileHttp(
      new CoveredHttp(
        permit,
        {
          covered(input, reservation, last) {
            if (input.family !== 'profile')
              throw new Error('Unexpected coverage fixture');
            const start = conversationNow();
            attempt(input.request.route);
            countWorker = true;
            let sealed: ReturnType<ProfileWriter['seal']>;
            try {
              const request = input.request;
              sealed = db.readCommitted((snapshot) =>
                profile.seal(snapshot, request),
              );
            } finally {
              countWorker = false;
            }
            const offer = encodeCoveredReply(input, sealed.reply, sealed.gate);
            const offered = reservation.offer(start, last)!;
            const after = afterSnapshot;
            afterSnapshot = undefined;
            after?.(reservation);
            return {
              offer: Promise.resolve(offer),
              released: Promise.resolve({
                timings: {
                  start,
                  settled: start,
                  sealed: offered,
                  encoded: offered,
                  offered,
                  released: offered,
                },
              }),
            };
          },
        },
        { debug() {}, warn() {} },
      ),
    ),
    database: {
      ...unavailableDuringBoot,
      // Only the worker transport is replaced; use the real request handlers,
      // choice action and projections.
      async participantRequest(operation) {
        switch (operation.op) {
          case 'participant_list':
            return {
              status: 200,
              body: participants.list(operation.after, operation.limit),
            };
          case 'participant_detail': {
            const body = participants.detail(operation.id);
            return body ? { status: 200, body } : errorReply('not_found');
          }
          case 'participant_mutate':
            return performParticipantAction(
              db,
              participants,
              operation.action,
              operation.input,
              operation.now,
              { record: 'installation', active: ['installation'] },
            );
        }
      },
    },
  });
  onTestFinished(async () => {
    try {
      await app.close();
    } finally {
      db.close();
    }
  });

  const proofPlace = identity('CPROOF');
  const messagePlace = identity('CTHREAD');
  const left = identity('ULEFT');
  const right = identity('URIGHT');
  const rootId = db.transaction((tx) => {
    writeSlackConnection(
      tx,
      sourceId,
      {
        workspaceId: 'TTEST',
        workspaceName: 'Synthetic',
        workspaceDomain: 'test',
        slackUserId: viewer,
        slackUserDisplayName: null,
        appId: 'ATEST',
        grantedScopes: [],
      },
      now(),
      false,
    );
    writeSourceHealth(tx, sourceId, initialHealth(now()), now());
    participants.bindingChanged(tx, true);
    for (const [account, name] of [
      [left, 'Left'],
      [right, 'Right'],
    ] as const)
      records.account(
        tx,
        {
          ...account,
          name,
          kind: 'person',
          sourceVersion: version,
          link: null,
        },
        now(),
      );
    records.access(
      tx,
      { place: messagePlace, viewer, visible: true, sourceVersion: version },
      now(),
    );
    records.place(
      tx,
      {
        ...messagePlace,
        name: 'Thread',
        type: 'channel',
        link: null,
        sourceVersion: version,
      },
      now(),
      viewer,
    );
    if (canReadProof)
      records.access(
        tx,
        {
          place: proofPlace,
          viewer: 'local',
          visible: true,
          sourceVersion: version,
        },
        now(),
      );
    const root = identity('root');
    const ids = [left, right].map((author, i) => {
      const sourceTime = now() - 2000 + i * 1000;
      return records.message(
        tx,
        {
          ...(i === 0 ? root : identity('reply')),
          ...(i === 0 ? {} : { parent: root }),
          author,
          place: messagePlace,
          timestamp: (sourceTime / 1000).toFixed(6),
          sourceTime,
          link: null,
          sourceVersion: { kind: 'original' },
          markup: {
            text: i === 0 ? 'Fixture question' : 'Fixture reply',
            links: [],
            mentions: [],
            references: [],
          },
        },
        now(),
        viewer,
      ).id;
    });
    return ids[0]!;
  });
  invalidate.mockClear();
  const request = async (url: string, payload?: object, noStore = false) => {
    if (url.startsWith('/v1/accounts/')) identityRequests++;
    const result = await app.inject({
      url,
      method: payload ? 'PUT' : 'GET',
      remoteAddress: '127.0.0.1',
      headers: {
        host: `127.0.0.1:${settings.port}`,
        authorization: `Bearer ${accessSecret.toString('base64url')}`,
        ...(payload && { 'idempotency-key': randomUUID() }),
      },
      ...(payload && { payload }),
    });
    if (noStore) expect(result.headers['cache-control']).toBe('no-store');
    return {
      status: result.statusCode,
      body: result.body ? (JSON.parse(result.body) as unknown) : undefined,
    };
  };
  const list = async (query = '') => {
    const response = await request('/v1/participants' + query);
    expect(response.status).toBe(200);
    return response.body as {
      participants: ReturnType<Participants['list']>['participants'];
      nextCursor: string | null;
    };
  };
  const address = conversations.addressOf(rootId, viewer);
  expect(address).toBeDefined();
  return {
    seedPeople(count: number) {
      db.transaction((tx) => {
        for (let i = 0; i < count; i++)
          records.account(
            tx,
            {
              ...identity('UPICK' + i),
              name: 'Fixture person ' + i,
              kind: 'person',
              link: null,
              sourceVersion: version,
            },
            now(),
          );
      });
    },
    absentPicker() {
      return db.readCommitted((snapshot) =>
        participants.listProfilePeople(snapshot, '', 50, 'no such fixture'),
      );
    },
    invalidate,
    list,
    detail: (id: string) => request(`/v1/participants/${id}`),
    account: (id: string) =>
      request(`/v1/accounts/${id}/participant`, undefined, true),
    measure: () => ({
      identityRequests,
      attempts: attempt.mock.calls.length,
      snapshots,
      workerSql,
      outcomes: [...outcomes],
      directory: directory.mock.calls.length,
      detail: detailRead.mock.calls.length,
    }),
    revokeBeforeIdentityPublication(id: string) {
      afterSnapshot = (reservation) => {
        reservation.cancel();
        const head = db.changeLog.head();
        db.transaction(({ db }) =>
          db.run(sql`INSERT INTO source_account_access
          (account_id, viewer, visible, source_version)
          VALUES (${id}, ${viewer}, 0, '{}')
          ON CONFLICT(account_id, viewer) DO UPDATE SET visible = 0`),
        );
        expect(db.changeLog.head()).toBe(head);
      };
    },
    moveStampBeforeEveryIdentityPublication() {
      afterSnapshot = function moveStamp() {
        db.transaction(({ db }) =>
          db.run(
            sql`UPDATE view_read_fence SET revision = revision + 1 WHERE id = 1`,
          ),
        );
        afterSnapshot = moveStamp;
      };
    },
    edit: (id: string, membershipRevision: string) =>
      request(`/v1/participants/${id}/importance`, {
        membershipRevision,
        value: 'high',
      }),
    hideAccount: (id: string) =>
      db.transaction((tx) =>
        records.accountAccess(tx, id, 'local', false, version),
      ),
    conversation: () =>
      db.transaction((tx) => conversations.readInstallation(tx, address!)),
    admitProof() {
      db.transaction((tx) =>
        records.evidence(tx, {
          sourceId,
          subject: left,
          subjectKind: 'account',
          factKey: 'trusted-link',
          visibility: { viewer: 'local', place: proofPlace },
          sourceVersion: version,
          assertion: {
            state: 'asserted',
            value: { kind: 'source-account-link', account: right },
          },
        }),
      );
      return db.read((reader) => ({
        audit: reader.get<{ id: string }>(
          sql`SELECT id FROM participant_joins WHERE operation = 'join'`,
        )!,
        proof: reader.get<{ id: string }>(
          sql`SELECT id FROM source_evidence WHERE fact_key = 'trusted-link'`,
        )!,
      }));
    },
  };
}

test('shows a join to the allowed reader and no trace to the denied reader', async () => {
  const allowed = installation('UALLOWED', true);
  const denied = installation('UDENIED', false);
  const allowedBefore = await allowed.list();
  expect(allowedBefore.participants).toHaveLength(2);
  const [first] = (await denied.list()).participants;
  expect(await denied.edit(first!.id, first!.membershipRevision)).toEqual({
    status: 204,
    body: undefined,
  });
  const readDenied = async () => {
    const firstPage = await denied.list('?limit=1');
    expect(firstPage.nextCursor).not.toBeNull();
    const secondPage = await denied.list(
      `?limit=1&after=${firstPage.nextCursor}`,
    );
    expect(secondPage.nextCursor).toBeNull();
    const entries = [...firstPage.participants, ...secondPage.participants];
    const details = await Promise.all(
      entries.map(({ id }) => denied.detail(id)),
    );
    return {
      firstPage,
      secondPage,
      details,
      conversation: denied.conversation(),
    };
  };
  const baseline = await readDenied();
  const deniedEntries = [
    ...baseline.firstPage.participants,
    ...baseline.secondPage.participants,
  ];
  expect(deniedEntries.map(({ accounts }) => accounts.length)).toEqual([1, 1]);
  expect(baseline.details.map(({ status }) => status)).toEqual([200, 200]);
  expect(baseline.details.map(({ body }) => body)).toEqual(
    deniedEntries.map((entry) => ({ ...entry, joins: [] })),
  );
  expect(deniedEntries[0]!.judgments!.importance.effective).toMatchObject({
    state: 'set',
    value: 'high',
    why: { reason: 'set by you' },
  });
  expect(baseline.conversation).toMatchObject({
    kind: 'row',
    row: {
      properties: {
        messageCount: { value: 2 },
        participants: {
          value: expect.arrayContaining(
            deniedEntries.map(({ id }) => ({
              itemKind: 'participant',
              itemId: id,
            })),
          ),
        },
      },
      mergeExplanations: [],
    },
  });
  if (baseline.conversation.kind !== 'row')
    throw new Error('Expected fixture thread');
  const conversationParticipants =
    baseline.conversation.row.properties.participants;
  expect(conversationParticipants.state).toBe('set');
  if (conversationParticipants.state === 'set')
    expect(conversationParticipants.value).toHaveLength(2);

  const allowedPrivate = allowed.admitProof();
  const { audit, proof } = denied.admitProof();
  const page = await allowed.list();
  expect(page.participants).toHaveLength(1);
  const [joined] = page.participants;
  expect(joined!.accounts).toHaveLength(2);
  const detail = await allowed.detail(joined!.id);
  expect(detail).toEqual({
    status: 200,
    body: {
      ...joined,
      joins: [
        {
          accounts: expect.arrayContaining(
            joined!.accounts.map(({ id }) => id),
          ),
          proof: 'mapping',
        },
      ],
    },
  });
  for (const id of [allowedPrivate.audit.id, allowedPrivate.proof.id])
    expect(JSON.stringify(detail.body)).not.toContain(id);
  expect(allowed.conversation()).toMatchObject({
    kind: 'row',
    row: {
      properties: {
        messageCount: { value: 2 },
        participants: {
          value: [{ itemKind: 'participant', itemId: joined!.id }],
        },
      },
    },
  });
  expect(allowed.invalidate).toHaveBeenCalledTimes(1);
  expect(denied.invalidate).not.toHaveBeenCalled();
  const deniedAfter = await readDenied();
  expect(deniedAfter).toEqual(baseline);
  for (const hidden of [audit.id, proof.id, joined!.id])
    expect(JSON.stringify(deniedAfter)).not.toContain(hidden);

  const unknown = randomUUID();
  const missingDetail = await denied.detail(unknown);
  const stale = randomUUID();
  const missingEdit = await denied.edit(unknown, stale);
  const notFound = {
    status: 404,
    body: { error: { code: 'not_found', message: 'Not found' } },
  };
  expect(missingDetail).toEqual(notFound);
  expect(missingEdit).toEqual(notFound);
  for (const id of [audit.id, proof.id, joined!.id]) {
    expect(await denied.detail(id)).toEqual(missingDetail);
    expect(await denied.edit(id, stale)).toEqual(missingEdit);
  }
  const retired = allowedBefore.participants.find(
    ({ id }) => id !== joined!.id,
  )!;
  expect(await allowed.detail(retired.id)).toEqual(missingDetail);
  expect(await allowed.edit(retired.id, retired.membershipRevision)).toEqual(
    missingEdit,
  );
  expect(await denied.edit(first!.id, stale)).toMatchObject({
    status: 409,
    body: { error: { code: 'participant_view_changed' } },
  });
  denied.hideAccount(first!.accounts[0]!.id);
  expect(await denied.detail(first!.id)).toEqual(missingDetail);
  expect(await denied.edit(first!.id, stale)).toEqual(missingEdit);
});

test('account identity follows current membership and refuses a same-head revoke before publication', async () => {
  const fixture = installation('UFIXTURE', true);
  const { participants: people } = await fixture.list();
  const [left, right] = people as [
    (typeof people)[number],
    (typeof people)[number],
  ];
  const account = left.accounts[0]!.id;
  const other = right.accounts[0]!.id;
  expect(await fixture.account(account)).toEqual({
    status: 200,
    body: { name: left.name, kind: left.kind, accounts: left.accounts },
  });
  const single = fixture.measure();
  expect(single).toMatchObject({
    identityRequests: 1,
    attempts: 1,
    snapshots: 1,
    outcomes: [true],
    detail: 0,
    directory: 1,
  });
  fixture.admitProof();
  const joined = await fixture.account(account);
  expect(joined).toMatchObject({
    status: 200,
    body: {
      accounts: expect.arrayContaining([...left.accounts, ...right.accounts]),
    },
  });
  expect(Object.keys(joined.body as object).sort()).toEqual([
    'accounts',
    'kind',
    'name',
  ]);
  const second = fixture.measure();
  expect(second).toMatchObject({
    identityRequests: 2,
    attempts: 2,
    snapshots: 2,
    outcomes: [true, true],
    detail: 0,
    directory: 1,
  });
  if (process.env['ACCOMPLICE_MEASURE_PREVIEW'])
    console.log({
      singletonWorkerSql: single.workerSql,
      joinedWorkerSql: second.workerSql - single.workerSql,
    });
  fixture.revokeBeforeIdentityPublication(account);
  const denied = await fixture.account(account);
  expect(denied).toEqual({
    status: 404,
    body: { error: { code: 'not_found', message: 'Not found' } },
  });
  expect(fixture.measure()).toMatchObject({
    identityRequests: 3,
    attempts: 4,
    snapshots: 4,
    outcomes: [true, true, false, true],
  });
  expect(await fixture.account(randomUUID())).toEqual(denied);
  expect(await fixture.account('native-user-id')).toMatchObject({
    status: 400,
  });

  const split = installation('USPLIT', true);
  const before = (await split.list()).participants;
  const lost = before[0]!.accounts[0]!.id;
  const retained = before[1]!.accounts[0]!.id;
  split.admitProof();
  expect((await split.account(retained)).status).toBe(200);
  split.hideAccount(lost);
  expect(await split.account(lost)).toEqual(denied);
  expect(await split.account(retained)).toMatchObject({
    status: 200,
    body: { accounts: before[1]!.accounts },
  });
  expect(other).not.toBe(account);

  split.moveStampBeforeEveryIdentityPublication();
  expect(await split.account(retained)).toMatchObject({ status: 200 });
  expect(split.measure().outcomes.at(-1)).toBe(true);
});

test('a no-match profile search does fixed SQL work, not a property read per candidate', () => {
  const measure = (people: number) => {
    const f = installation('UMATCH', false);
    f.seedPeople(people);
    const count = { prepares: 0, executions: 0, material: 0, visited: 0 };
    const prepare = Sqlite.prototype.prepare;
    const observe = vi
      .spyOn(Sqlite.prototype, 'prepare')
      .mockImplementation(function (this: Sqlite.Database, query) {
        count.prepares++;
        const statement = prepare.call(this, query);
        const all = statement.all.bind(statement);
        const get = statement.get.bind(statement);
        const material = query.includes('material_state');
        statement.get = (...args: unknown[]) => {
          count.executions++;
          count.material += +material;
          const row: unknown = Reflect.apply(get, statement, args);
          count.visited += +(row !== undefined);
          return row;
        };
        statement.all = (...args: unknown[]) => {
          count.executions++;
          count.material += +material;
          const rows = Reflect.apply(all, statement, args) as unknown[];
          count.visited += rows.length;
          return rows;
        };
        return statement;
      });
    try {
      expect(f.absentPicker()).toEqual({ participants: [], next: null });
      return count;
    } finally {
      observe.mockRestore();
    }
  };
  const smaller = measure(30);
  const larger = measure(90);
  expect(larger.prepares).toBe(smaller.prepares);
  expect(larger.executions).toBe(smaller.executions);
  expect([smaller.material, larger.material]).toEqual([0, 0]);
  expect(larger.visited - smaller.visited).toBe(120); // account and view rows
  if (process.env['ACCOMPLICE_MEASURE_PREVIEW'])
    console.log({ smaller, larger });
});
