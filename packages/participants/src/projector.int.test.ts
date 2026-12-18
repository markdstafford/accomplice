import { randomUUID } from 'node:crypto';
import { Jobs } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import { ApplicationDatabase, executeAction } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import {
  CommonRecords,
  ensureSourceIdentity,
  initialHealth,
  readMessage,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { expect, test, vi } from 'vitest';
import { Participants } from './projector.js';
import { Trust } from './trust.js';

const now = 2_000_000_000_000;
const version = (sequence: number) => ({ kind: 'snapshot', sequence }) as const;
const timestamp = (at: number) => (at / 1000).toFixed(6);
function make(trusted: boolean, startJobs: boolean) {
  const db = new ApplicationDatabase(':memory:', () => now);
  db.migrate();
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs, { now: () => now });
  const records = new CommonRecords(db, properties, jobs);
  const sourceId = randomUUID();
  const trust = new Trust(
    trusted
      ? [{ sourceId, kinds: ['source-account-link'], subjects: ['person'] }]
      : [],
  );
  const projector = new Participants(
    db,
    properties,
    jobs,
    records,
    trust,
    () => now,
  );
  properties.seal();
  db.transaction((tx) => {
    writeSlackConnection(
      tx,
      sourceId,
      {
        workspaceId: 'TTEST',
        workspaceName: 'Synthetic',
        workspaceDomain: 'test',
        slackUserId: 'USELF',
        slackUserDisplayName: null,
        appId: 'ATEST',
        grantedScopes: [],
      },
      now,
      false,
    );
    writeSourceHealth(tx, sourceId, initialHealth(now), now);
    projector.bindingChanged(tx, true);
  });
  if (startJobs) jobs.start();
  const account = (
    identifier: string,
    name: string,
    kind: 'person' | 'bot' = 'person',
    homeWorkspace: string | null = null,
  ) =>
    db.transaction((tx) =>
      records.account(
        tx,
        {
          sourceId,
          identifier,
          name,
          kind,
          homeWorkspace,
          sourceVersion: version(1),
          link: null,
        },
        now,
      ),
    );
  const place = { sourceId, identifier: 'CPROOF' };
  const setAccess = (visible: boolean, sequence: number) =>
    db.transaction((tx) =>
      records.access(
        tx,
        { place, visible, viewer: 'USELF', sourceVersion: version(sequence) },
        now,
      ),
    );
  const proof = (
    state: 'asserted' | 'withdrawn',
    sequence: number,
    factKey = 'trusted-1',
  ) =>
    db.transaction((tx) =>
      records.evidence(tx, {
        sourceId,
        subject: { sourceId, identifier: 'ULEFT' },
        subjectKind: 'account',
        factKey,
        visibility: { viewer: 'USELF', place },
        sourceVersion: version(sequence),
        assertion:
          state === 'withdrawn'
            ? { state }
            : {
                state,
                value: {
                  kind: 'source-account-link',
                  account: { sourceId, identifier: 'URIGHT' },
                },
              },
      }),
    );
  const get = (id: string) => projector.detail(id)!;
  const list = () => projector.list('', 200).participants;
  const byAccount = (id: string) =>
    list().find((entry) =>
      entry.accounts.some((account) => account.id === id),
    )!;
  const choose = (
    id: string,
    revision: string,
    change: Parameters<Participants['mutate']>[3],
  ) => db.transaction((tx) => projector.mutate(tx, id, revision, change, now));
  return {
    db,
    jobs,
    records,
    projector,
    sourceId,
    account,
    place,
    setAccess,
    proof,
    get,
    list,
    byAccount,
    choose,
  };
}

test('current proof loss splits a visible participant synchronously while retaining separate settings and authors', () => {
  const f = make(true, false);
  try {
    const left = f.account('ULEFT', 'Left'),
      right = f.account('URIGHT', 'Right');
    const place = { sourceId: f.sourceId, identifier: 'DACTIVITY' };
    const message = { sourceId: f.sourceId, identifier: 'early-message' };
    f.db.transaction((tx) => {
      f.records.access(
        tx,
        { place, visible: true, viewer: 'USELF', sourceVersion: version(1) },
        now,
      );
      f.records.message(
        tx,
        {
          ...message,
          place,
          author: { sourceId: right.sourceId, identifier: right.identifier },
          timestamp: timestamp(now - 1000),
          sourceTime: now - 1000,
          link: null,
          sourceVersion: { kind: 'original' },
        },
        now,
        'USELF',
      );
    });
    const a = f.byAccount(left.id),
      b = f.byAccount(right.id);
    expect(
      f.choose(a.id, a.membershipRevision, {
        operation: 'label-add',
        label: 'vip',
      }),
    ).toBeNull();
    expect(
      f.choose(a.id, a.membershipRevision, {
        operation: 'importance-set',
        value: 'high',
      }),
    ).toBeNull();
    expect(
      f.choose(b.id, b.membershipRevision, {
        operation: 'importance-set',
        value: 'low',
      }),
    ).toBeNull();
    // The proof is current in the shared graph, but unavailable to the viewer.
    f.proof('asserted', 1);
    expect(
      f
        .list()
        .map((row) => row.id)
        .sort(),
    ).toEqual([a.id, b.id].sort());
    f.setAccess(true, 1);
    const joined = f.byAccount(left.id);
    expect(joined.id).toBe(b.id);
    expect(joined.accounts).toHaveLength(2);
    expect(f.get(joined.id).joins).toHaveLength(1);
    expect(joined.judgments!.importance.effective).toMatchObject({
      state: 'set',
      value: 'low',
      why: {
        winner: { accounts: [right.id] },
        competing: [{ value: 'high', accounts: [left.id] }],
      },
    });
    expect(
      f.choose(
        joined.id,
        joined.id === a.id ? a.membershipRevision : b.membershipRevision,
        { operation: 'importance-clear' },
      ),
    ).toBe('participant_view_changed');
    const action = {
      identity: randomUUID(),
      route: 'setParticipantImportance',
      requestHash: 'original',
    };
    let writes = 0;
    const clearOnce = () =>
      executeAction(
        f.db,
        action,
        () => now,
        (tx) => {
          writes++;
          const error = f.projector.mutate(
            tx,
            joined.id,
            joined.membershipRevision,
            { operation: 'importance-clear' },
            now,
          );
          if (error) throw new Error(error);
          return { status: 204 };
        },
        (reply) => reply.body,
      );
    expect(clearOnce()).toMatchObject({ status: 204 });
    const clear = f.get(joined.id).judgments!.importance.effective;
    expect(clear).toEqual({ state: 'pending' });
    f.setAccess(false, 2);
    expect(clearOnce()).toMatchObject({ status: 204 });
    expect(writes).toBe(1);
    expect(f.db.read((db) => readMessage(db, message)?.author)).toEqual({
      sourceId: f.sourceId,
      identifier: 'URIGHT',
    });
    expect(f.get(a.id).joins).toEqual([]);
    expect(f.get(a.id).judgments!.labels.map((label) => label.label)).toEqual([
      'vip',
    ]);
    expect(f.get(a.id).judgments!.importance.effective).toMatchObject({
      state: 'set',
      value: 'high',
    });
    expect(f.get(b.id).judgments!.importance.effective).toMatchObject({
      state: 'set',
      value: 'low',
    });
    const pending = f.get(b.id).judgments!.needsAssignment[0]!;
    expect(pending.choice).toEqual({ operation: 'importance-clear' });
    expect(pending.destinations.sort()).toEqual([a.id, b.id].sort());
    expect(
      f.choose(b.id, f.get(b.id).membershipRevision, { choiceId: pending.id }),
    ).toBeNull();
    expect(f.get(b.id).judgments!.importance.effective).toEqual({
      state: 'pending',
    });
    f.setAccess(true, 1); // Older evidence cannot reopen access.
    expect(f.list()).toHaveLength(2);
    const audit = f.db.read((db) =>
      db.all<{ operation: string }>(
        raw('SELECT operation FROM participant_joins'),
      ),
    );
    expect(audit.map((entry) => entry.operation)).toEqual(['join']);
  } finally {
    f.db.close();
  }
});

function raw(query: string) {
  return sql.raw(query);
}

test('a newer identical proof advances the fence without replacing the proof or rotating membership', () => {
  const f = make(true, false);
  try {
    const a = f.account('ULEFT', 'Left');
    f.account('URIGHT', 'Right');
    f.setAccess(true, 1);
    f.proof('asserted', 1);
    const joined = f.byAccount(a.id);
    f.proof('asserted', 3);
    f.proof('withdrawn', 2);
    expect(f.byAccount(a.id).membershipRevision).toBe(
      joined.membershipRevision,
    );
    f.proof('asserted', 5, 'alternate');
    f.proof('withdrawn', 4);
    expect(f.byAccount(a.id).accounts).toHaveLength(2);
    f.proof('withdrawn', 6, 'alternate');
    expect(f.byAccount(a.id).accounts).toHaveLength(1);
    expect(
      f.db
        .read((db) =>
          db.all<{ operation: string }>(
            raw('SELECT operation FROM participant_joins'),
          ),
        )
        .map((row) => row.operation),
    ).toEqual(['join', 'split']);
  } finally {
    f.db.close();
  }
});

test('Slack account projection scores self, external contacts and bots; manual corrections use the same property shape', async () => {
  const f = make(false, true);
  try {
    const self = f.account('USELF', 'Self'),
      colleague = f.account('UOTHER', 'External', 'person', 'TEXTERNAL');
    const bot = f.account('BTEST', 'Fixture Bot', 'bot');
    await vi.waitFor(
      () => {
        expect(
          f.byAccount(self.id).judgments?.importance.computed,
        ).toMatchObject({
          state: 'set',
          value: 'low',
          why: { selfBehaviorExcluded: true, eligible: 0 },
        });
        expect(
          f.byAccount(bot.id).judgments?.importance.computed,
        ).toMatchObject({
          state: 'set',
          value: 'low',
        });
      },
      { timeout: 3000, interval: 50 },
    );
    expect(f.list().filter((entry) => entry.self)).toHaveLength(1);
    expect(f.byAccount(colleague.id).judgments?.labels).toEqual([
      {
        label: 'external',
        origin: 'source',
        support: [
          {
            kind: 'workspace',
            accountId: colleague.id,
            workspaceId: 'TEXTERNAL',
            viewerWorkspaceId: 'TTEST',
          },
        ],
      },
    ]);
    const me = f.byAccount(self.id);
    expect(
      f.choose(me.id, me.membershipRevision, {
        operation: 'label-add',
        label: 'manager',
      }),
    ).toBeNull();
    await vi.waitFor(
      () =>
        expect(f.get(me.id).judgments?.importance.computed).toMatchObject({
          value: 'high',
        }),
      { timeout: 3000, interval: 50 },
    );
    expect(
      f.choose(me.id, me.membershipRevision, {
        operation: 'importance-set',
        value: 'medium',
      }),
    ).toBeNull();
    expect(f.get(me.id).judgments?.importance.effective).toMatchObject({
      value: 'medium',
      why: { reason: 'set by you' },
    });
    expect(
      f.choose(me.id, me.membershipRevision, { operation: 'importance-clear' }),
    ).toBeNull();
    expect(f.get(me.id).judgments?.importance.effective).toMatchObject({
      value: 'high',
    });
  } finally {
    await f.jobs.stop();
    f.db.close();
  }
});

test('place withdrawal immediately hides the score evidence, not an eligible direct choice', async () => {
  const f = make(false, true);
  try {
    const me = f.account('USELF', 'Self'),
      peer = f.account('UOTHER', 'Peer');
    const place = { sourceId: f.sourceId, identifier: 'DDIRECT' };
    f.db.transaction((tx) => {
      f.records.access(
        tx,
        { place, visible: true, viewer: 'USELF', sourceVersion: version(1) },
        now,
      );
      f.records.place(
        tx,
        { ...place, type: 'dm', link: null, sourceVersion: version(1) },
        now,
        'USELF',
      );
      for (const [i, author] of [peer, me].entries()) {
        const at = now - (2 - i) * 1000;
        f.records.message(
          tx,
          {
            sourceId: f.sourceId,
            identifier: 'fixture-dm-' + i,
            place,
            author: {
              sourceId: author.sourceId,
              identifier: author.identifier,
            },
            timestamp: timestamp(at),
            sourceTime: at,
            link: null,
            sourceVersion: { kind: 'original' },
          },
          now,
          'USELF',
        );
      }
    });
    const entry = await vi.waitFor(
      () => {
        const row = f.byAccount(peer.id);
        expect(row.judgments!.importance.computed).toMatchObject({
          state: 'set',
          why: { eligible: 1, answered: 1, medianMs: 1000 },
        });
        return row;
      },
      { timeout: 3000, interval: 50 },
    );
    expect(
      f.choose(entry.id, entry.membershipRevision, {
        operation: 'importance-set',
        value: 'high',
      }),
    ).toBeNull();
    await f.jobs.stop();
    f.db.transaction((tx) =>
      f.records.access(
        tx,
        { place, visible: false, viewer: 'USELF', sourceVersion: version(2) },
        now,
      ),
    );
    expect(f.get(entry.id).judgments!.importance).toMatchObject({
      computed: { state: 'pending' },
      effective: { state: 'set', value: 'high', why: { kind: 'user' } },
    });
  } finally {
    await f.jobs.stop();
    f.db.close();
  }
});

test('one account page enqueues one durable participant projection', async () => {
  const f = make(false, false);
  try {
    const triggers = () =>
      f.db.read(
        (db) =>
          db.get<{ job_trigger_seq: number }>(
            sql`SELECT job_trigger_seq FROM meta WHERE id=1`,
          )!.job_trigger_seq,
      );
    const before = triggers();
    f.db.transaction((tx) => {
      for (let i = 0; i < 8; i++)
        f.records.account(
          tx,
          {
            sourceId: f.sourceId,
            identifier: 'UPAGE' + i,
            name: 'Page ' + i,
            kind: 'person',
            link: null,
            sourceVersion: version(1),
          },
          now,
        );
    });
    expect(triggers() - before).toBe(1);
    expect(f.list()).toHaveLength(0);
    f.jobs.start();
    await vi.waitFor(() => expect(f.list()).toHaveLength(8), { timeout: 3000 });
    expect(
      f.db.read((db) =>
        db.all(sql`SELECT account_id FROM participant_dirty_accounts`),
      ),
    ).toEqual([]);
  } finally {
    await f.jobs.stop();
    f.db.close();
  }
});

test('an identity proof change does not rewrite an unrelated component', () => {
  const f = make(true, false);
  try {
    const untouched = f.account('UUNRELATED', 'Unrelated');
    const left = f.account('ULEFT', 'Left');
    f.account('URIGHT', 'Right');
    f.setAccess(true, 1);
    const shared = f.db.read(
      (db) =>
        db.get<{ id: string }>(sql`
      SELECT participant_id AS id FROM participant_accounts WHERE account_id=${untouched.id}
    `)!.id,
    );
    f.db.transaction((tx) =>
      tx.db.run(
        sql.raw(`
      CREATE TRIGGER assert_scoped_projection BEFORE UPDATE ON participants
      WHEN OLD.id = '${shared}'
      BEGIN SELECT RAISE(ABORT,'unrelated component rewritten'); END
    `),
      ),
    );
    f.proof('asserted', 1);
    expect(f.byAccount(left.id).accounts).toHaveLength(2);
    f.proof('withdrawn', 2);
    expect(f.byAccount(left.id).accounts).toHaveLength(1);
  } finally {
    f.db.close();
  }
});

test('a changed DM updates the affected score without rewriting a different place', async () => {
  const f = make(false, true);
  try {
    f.account('USELF', 'Self');
    const left = f.account('ULEFT', 'Left'),
      right = f.account('URIGHT', 'Right');
    const write = (identifier: string, authors: string[], start: number) =>
      f.db.transaction((tx) => {
        const place = { sourceId: f.sourceId, identifier };
        f.records.access(
          tx,
          { place, visible: true, viewer: 'USELF', sourceVersion: version(1) },
          now,
        );
        f.records.place(
          tx,
          { ...place, type: 'dm', link: null, sourceVersion: version(1) },
          now,
          'USELF',
        );
        for (const [i, author] of authors.entries()) {
          const at = start + i * 1000;
          f.records.message(
            tx,
            {
              sourceId: f.sourceId,
              identifier: identifier + '/' + at,
              place,
              author: { sourceId: f.sourceId, identifier: author },
              timestamp: timestamp(at),
              sourceTime: at,
              sourceVersion: { kind: 'original' },
              link: null,
            },
            now,
            'USELF',
          );
        }
      });
    write('DLEFT', ['ULEFT', 'USELF'], now - 5000);
    write('DRIGHT', ['URIGHT', 'USELF'], now - 4000);
    const counts = (account: string, eligible: number) =>
      expect(f.byAccount(account).judgments!.importance.computed).toMatchObject(
        { state: 'set', why: { eligible, answered: eligible } },
      );
    await vi.waitFor(
      () => {
        counts(left.id, 1);
        counts(right.id, 1);
      },
      { timeout: 4000 },
    );
    const rightView = f.byAccount(right.id).id;
    const revision = () =>
      f.db.read((db) =>
        db.get<{ slot_revision: number }>(
          sql`SELECT slot_revision FROM participant_importance WHERE view_id=${rightView}`,
        ),
      );
    const before = revision();
    write('DLEFT', ['ULEFT', 'USELF'], now - 2000);
    await vi.waitFor(() => counts(left.id, 2), { timeout: 4000 });
    expect(revision()).toEqual(before);
    counts(right.id, 1);
  } finally {
    await f.jobs.stop();
    f.db.close();
  }
});

test('an unknown manager pointer cannot classify a participant or score them', async () => {
  const f = make(false, true);
  try {
    const own = f.account('USELF', 'Self');
    const target = { sourceId: f.sourceId, identifier: 'UMANAGER' };
    const id = f.db.transaction((tx) => {
      const id = ensureSourceIdentity(
        f.records,
        tx,
        'account',
        target,
        now,
        'USELF',
      );
      const observe = (
        factKey: string,
        value: Parameters<typeof f.records.evidence>[1]['assertion'],
      ) =>
        f.records.evidence(tx, {
          sourceId: f.sourceId,
          subjectKind: 'account',
          subject: { sourceId: f.sourceId, identifier: 'USELF' },
          factKey,
          assertion: value,
          visibility: { viewer: 'USELF' },
          sourceVersion: version(1),
        });
      observe('participant-manager-field', {
        state: 'asserted',
        value: { kind: 'slack-manager-field', field: 'XF1', at: now },
      });
      observe('participant-manager', {
        state: 'asserted',
        value: {
          kind: 'slack-manager',
          manager: target.identifier,
          field: 'XF1',
          at: now,
        },
      });
      return id;
    });
    const anchored = await vi.waitFor(() => {
      const entry = f.byAccount(id);
      expect(entry).toMatchObject({
        kind: 'unknown',
        name: 'Unknown participant',
      });
      expect(f.byAccount(own.id)?.kind).toBe('person');
      return entry;
    });
    const profile = () =>
      f.db.readCommitted((db) => ({
        ask: f.projector.askProfile(db, f.sourceId, 'USELF'),
        attention: f.projector.attentionProfile(db, f.sourceId, 'USELF'),
        picker: f.projector.profilePersonError(db, anchored.id),
      }));
    expect(profile()).toMatchObject({
      ask: { self: f.byAccount(own.id).id, manager: null },
      attention: { manager: null },
      picker: 'invalid_request',
    });
    expect(anchored.judgments).toMatchObject({
      labels: [],
      importance: { computed: { state: 'pending' } },
    });
    f.db.transaction((tx) => {
      const row = f.records.account(
        tx,
        {
          ...target,
          kind: 'person',
          name: 'Manager',
          sourceVersion: version(2),
        },
        now,
      );
      expect(row.id).toBe(id);
    });
    await vi.waitFor(() => {
      expect(f.byAccount(id)).toMatchObject({
        id: anchored.id,
        kind: 'person',
        name: 'Manager',
      });
      expect(profile()).toMatchObject({
        ask: { manager: anchored.id },
        attention: { manager: anchored.id },
        picker: undefined,
      });
    });
  } finally {
    await f.jobs.stop();
    f.db.close();
  }
});
