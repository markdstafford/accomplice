import { randomUUID } from 'node:crypto';
import { Jobs } from '@accomplice/jobs';
import { Properties, readMaterialEvidence } from '@accomplice/properties';
import { ApplicationDatabase, executeAction } from '@accomplice/store';
import { and, eq, sql } from 'drizzle-orm';
import {
  CommonRecords,
  ensureSourceIdentity,
  initialHealth,
  registerSourceChanges,
  sourceAccounts,
  sourceMessages,
  writeSlackConnection,
  writeSourceHealth,
  type RecordIdentity,
} from '@accomplice/sources';
import { expect, test, vi } from 'vitest';
import { Participants } from './projector.js';
import {
  participantChoiceAccounts,
  participantAssignments,
  participantChoices,
  participantJoinAccounts,
  participantJoinEvidence,
  participantJoinParticipants,
  participantJoins,
  participantAccounts,
} from './schema.js';
import { behaviorMaterial } from './topology.js';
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
  const setAccess = (
    visible: boolean,
    sequence: number,
    target = place,
    viewer = 'USELF',
  ) =>
    db.transaction((tx) =>
      records.access(
        tx,
        { place: target, visible, viewer, sourceVersion: version(sequence) },
        now,
      ),
    );
  const proof = (
    state: 'asserted' | 'withdrawn',
    sequence: number,
    factKey = 'trusted-1',
    other = 'URIGHT',
    viewer = 'USELF',
  ) =>
    db.transaction((tx) =>
      records.evidence(tx, {
        sourceId,
        subject: { sourceId, identifier: 'ULEFT' },
        subjectKind: 'account',
        factKey,
        visibility: { viewer, place },
        sourceVersion: version(sequence),
        assertion:
          state === 'withdrawn'
            ? { state }
            : {
                state,
                value: {
                  kind: 'source-account-link',
                  account: { sourceId, identifier: other },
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

function seedAnchoredMessages(
  f: ReturnType<typeof make>,
  ...authors: (RecordIdentity & { id: string })[]
) {
  const place = { sourceId: f.sourceId, identifier: 'DACTIVITY' };
  f.setAccess(true, 1, place);
  const destinations = authors.map(({ id }) => `accomplice://accounts/${id}`);
  const body = destinations.map((url) => `<${url}>`).join(' ');
  f.db.transaction((tx) => {
    for (const [i, { sourceId, identifier }] of authors.entries()) {
      const sourceTime = now - (i + 1) * 1000;
      f.records.message(
        tx,
        {
          sourceId,
          identifier: `message-${i}`,
          place,
          author: { sourceId, identifier },
          timestamp: timestamp(sourceTime),
          sourceTime,
          link: null,
          sourceVersion: { kind: 'original' },
          markup: { text: body, mentions: [], links: [], references: [] },
        },
        now,
        'USELF',
      );
    }
  });
  const snapshot = () =>
    f.db.read((db) =>
      db
        .select({
          id: sourceMessages.id,
          author: sourceMessages.author,
          accountId: sourceAccounts.id,
          body: sourceMessages.text,
        })
        .from(sourceMessages)
        .leftJoin(
          sourceAccounts,
          and(
            eq(
              sourceAccounts.sourceId,
              sql`json_extract(author, '$.sourceId')`,
            ),
            eq(
              sourceAccounts.identifier,
              sql`json_extract(author, '$.identifier')`,
            ),
          ),
        )
        .orderBy(sourceMessages.identifier)
        .all()
        .map((row) => ({
          ...row,
          destinations: [
            ...(row.body ?? '').matchAll(/<(accomplice:\/\/accounts\/[^>]+)>/g),
          ].map(([, destination]) => destination),
        })),
    );
  const before = snapshot();
  expect(before).toEqual(
    authors.map(({ id, sourceId, identifier }) => ({
      id: expect.any(String),
      author: { sourceId, identifier },
      accountId: id,
      body,
      destinations,
    })),
  );
  // Reject even same-value rewrites; row equality alone cannot detect them.
  f.db.transaction((tx) => {
    for (const op of ['INSERT', 'UPDATE', 'DELETE'])
      tx.db.run(
        raw(`
        CREATE TRIGGER guard_message_${op} BEFORE ${op} ON source_messages
        BEGIN SELECT RAISE(ABORT, 'participant transition wrote a message'); END
      `),
      );
  });
  const messageChange = vi.fn();
  f.db.changeLog.onRecord((_tx, change) => {
    if (change.kind.startsWith('source-message.')) messageChange(change);
  });
  return () => {
    expect(snapshot()).toEqual(before);
    expect(messageChange).not.toHaveBeenCalled();
  };
}

function sharedAudit(f: ReturnType<typeof make>) {
  return f.db.read((db) =>
    db
      .select()
      .from(participantJoins)
      .orderBy(sql`rowid`)
      .all(),
  );
}

test('withdraws the last trusted proof without rewriting authors or selected accounts', () => {
  const f = make(true, false);
  try {
    const left = f.account('ULEFT', 'Left');
    const right = f.account('URIGHT', 'Right');
    const assertAnchors = seedAnchoredMessages(f, left, right);
    f.setAccess(true, 1);
    const sharedIds = () =>
      f.db.read((db) =>
        db
          .select({ id: participantAccounts.participantId })
          .from(participantAccounts)
          .all()
          .map(({ id }) => id)
          .sort(),
      );
    const separate = sharedIds();
    f.proof('asserted', 1);
    const [join] = sharedAudit(f);
    expect(join).toMatchObject({ operation: 'join', before: separate });
    const evidence = join!.proofs.flatMap((proof) => proof.evidence);
    expect(evidence).toHaveLength(1);
    expect(f.byAccount(left.id).id).toBe(f.byAccount(right.id).id);

    f.proof('withdrawn', 2);
    assertAnchors();
    expect(f.byAccount(left.id).id).not.toBe(f.byAccount(right.id).id);
    for (const account of [left, right]) {
      const projected = f.db.read((db) =>
        f.projector.visibleAuthor(
          db,
          { sourceId: account.sourceId, identifier: account.identifier },
          'USELF',
        ),
      );
      expect(projected?.id).toBe(f.byAccount(account.id).id);
    }
    const audit = sharedAudit(f);
    expect(audit).toHaveLength(2);
    const split = audit[1]!;
    expect(split).toMatchObject({
      operation: 'split',
      before: join!.after,
      after: separate,
      proofs: [],
    });
    expect(sharedIds()).toEqual(separate);
    expect(f.list().map(({ id }) => id)).not.toContain(split.id);
    expect(f.projector.detail(split.id)).toBeUndefined();
    f.db.read((db) => {
      expect(
        db
          .select({ id: participantJoinAccounts.accountId })
          .from(participantJoinAccounts)
          .where(eq(participantJoinAccounts.joinId, split.id))
          .all()
          .map(({ id }) => id)
          .sort(),
      ).toEqual([left.id, right.id].sort());
      expect(
        db
          .select({ id: participantJoinParticipants.participantId })
          .from(participantJoinParticipants)
          .where(eq(participantJoinParticipants.joinId, split.id))
          .all()
          .map(({ id }) => id)
          .sort(),
      ).toEqual(separate);
      expect(
        db
          .select({ id: participantJoinEvidence.evidenceId })
          .from(participantJoinEvidence)
          .where(eq(participantJoinEvidence.joinId, split.id))
          .all()
          .map(({ id }) => id),
      ).toEqual(evidence);
    });
    f.proof('withdrawn', 2);
    expect(sharedAudit(f)).toEqual(audit);
    assertAnchors();
  } finally {
    f.db.close();
  }
});

test('splits on proof access loss and rejoins on a newer grant with the same choices', () => {
  const f = make(true, false);
  try {
    const left = f.account('ULEFT', 'Left'),
      right = f.account('URIGHT', 'Right');
    const assertAnchors = seedAnchoredMessages(f, left, right);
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
    const audit = sharedAudit(f);
    expect(audit.map(({ operation }) => operation)).toEqual(['join']);
    expect(
      f
        .list()
        .map((row) => row.id)
        .sort(),
    ).toEqual([a.id, b.id].sort());
    expect(f.byAccount(left.id).membershipRevision).toBe(a.membershipRevision);
    expect(f.byAccount(right.id).membershipRevision).toBe(b.membershipRevision);
    f.setAccess(true, 1);
    const joined = f.byAccount(left.id);
    expect(joined.id).toBe(b.id);
    expect(joined.accounts).toHaveLength(2);
    const joins = f.get(joined.id).joins;
    expect(joins).toHaveLength(1);
    const joinedImportance = {
      state: 'set',
      value: 'low',
      why: {
        winner: { accounts: [right.id] },
        competing: [{ value: 'high', accounts: [left.id] }],
      },
    };
    expect(joined.judgments!.importance.effective).toMatchObject(
      joinedImportance,
    );
    expect(
      f.choose(joined.id, b.membershipRevision, {
        operation: 'importance-clear',
      }),
    ).toBe('participant_view_changed');
    const action = {
      identity: randomUUID(),
      route: 'setParticipantLabel',
      requestHash: 'original',
    };
    let writes = 0;
    const joinedChoice = { operation: 'label-add', label: 'team' } as const;
    const chooseOnce = () =>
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
            joinedChoice,
            now,
          );
          if (error) throw new Error(error);
          return { status: 204 };
        },
        (reply) => reply.body,
      );
    expect(chooseOnce()).toMatchObject({ status: 204 });
    const choices = () =>
      f.db.read((db) => ({
        choices: db.select().from(participantChoices).all(),
        anchors: db.select().from(participantChoiceAccounts).all(),
        assignments: db.select().from(participantAssignments).all(),
      }));
    const ledger = choices();
    const labels = (id: string) =>
      f
        .get(id)
        .judgments!.labels.map(({ label }) => label)
        .sort();
    expect(labels(joined.id)).toEqual(['team', 'vip']);
    f.setAccess(false, 2);
    expect(chooseOnce()).toMatchObject({ status: 204 });
    expect(writes).toBe(1);
    assertAnchors();
    expect(sharedAudit(f)).toEqual(audit);
    const splitA = f.get(a.id);
    const splitB = f.get(b.id);
    expect(joined.membershipRevision).not.toBe(b.membershipRevision);
    expect(splitA.membershipRevision).not.toBe(a.membershipRevision);
    expect(splitB.membershipRevision).not.toBe(joined.membershipRevision);
    expect(f.list()).toHaveLength(2);
    expect(f.get(a.id).joins).toEqual([]);
    expect(f.get(b.id).joins).toEqual([]);
    expect(labels(a.id)).toEqual(['vip']);
    expect(labels(b.id)).toEqual([]);
    expect(f.get(a.id).judgments!.importance.effective).toMatchObject({
      state: 'set',
      value: 'high',
    });
    expect(f.get(b.id).judgments!.importance.effective).toMatchObject({
      state: 'set',
      value: 'low',
    });
    const pending = f.get(b.id).judgments!.needsAssignment[0]!;
    expect(pending.choice).toEqual(joinedChoice);
    expect([...pending.destinations].sort()).toEqual([a.id, b.id].sort());
    f.setAccess(true, 1); // Older evidence cannot reopen access.
    expect(f.get(a.id)).toEqual(splitA);
    expect(f.get(b.id)).toEqual(splitB);

    f.setAccess(true, 3);
    const rejoined = f.get(joined.id);
    expect(f.list()).toHaveLength(1);
    expect(rejoined.accounts).toEqual(joined.accounts);
    expect(rejoined.membershipRevision).not.toBe(splitB.membershipRevision);
    expect(rejoined.joins).toEqual(joins);
    expect(rejoined.judgments!.needsAssignment).toEqual([]);
    expect(rejoined.judgments!.importance.effective).toMatchObject(
      joinedImportance,
    );
    expect(labels(rejoined.id)).toEqual(['team', 'vip']);
    expect(choices()).toEqual(ledger);
    expect(sharedAudit(f)).toEqual(audit);
    assertAnchors();

    // With one anchor hidden, the choice is neither applied nor shown for assignment.
    f.db.transaction((tx) =>
      f.records.accountAccess(tx, right.id, 'local', false, version(1)),
    );
    const only = f.byAccount(left.id);
    expect(only.accounts.map(({ id }) => id)).toEqual([left.id]);
    expect(only.judgments!.needsAssignment).toEqual([]);
    expect(labels(only.id)).toEqual(['vip']);
    expect(choices()).toEqual(ledger);

    f.setAccess(false, 4);
    f.db.transaction((tx) =>
      f.records.accountAccess(tx, right.id, 'local', true, version(2)),
    );
    const restored = f.byAccount(right.id);
    expect(
      f.choose(restored.id, restored.membershipRevision, {
        choiceId: pending.id,
      }),
    ).toBeNull();
    expect(labels(restored.id)).toEqual(['team']);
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
    const changed = vi.fn();
    f.projector.onVisibleAuthorsChanged(changed);
    f.proof('asserted', 3);
    f.proof('withdrawn', 2);
    expect(f.byAccount(a.id).membershipRevision).toBe(
      joined.membershipRevision,
    );
    f.proof('asserted', 5, 'alternate');
    f.proof('withdrawn', 4);
    expect(f.byAccount(a.id).accounts).toHaveLength(2);
    expect(changed).not.toHaveBeenCalled();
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

test('does not invalidate an author reached only through a hidden edge', () => {
  const f = make(true, false);
  try {
    const left = f.account('ULEFT', 'Left');
    const right = f.account('URIGHT', 'Right');
    const self = f.account('USELF', 'Self');
    f.setAccess(true, 1);
    const entry = f.byAccount(self.id);
    expect(
      f.choose(entry.id, entry.membershipRevision, {
        operation: 'importance-set',
        value: 'high',
      }),
    ).toBeNull();
    const before = f.get(entry.id);
    const behaviorEpoch = () =>
      f.db.read((db) => readMaterialEvidence(db, behaviorMaterial).accessEpoch);
    const epoch = behaviorEpoch();
    const changed = vi.fn();
    f.projector.onVisibleAuthorsChanged((_tx, refs) =>
      changed(refs.map(({ identifier }) => identifier).sort()),
    );
    f.proof('asserted', 1, 'hidden', self.identifier, 'UOTHER');
    expect(sharedAudit(f).map(({ operation }) => operation)).toEqual(['join']);
    expect(changed).not.toHaveBeenCalled();
    expect(f.byAccount(left.id).accounts).toHaveLength(1);

    f.proof('asserted', 1);
    expect(changed).toHaveBeenCalledExactlyOnceWith(['ULEFT', 'URIGHT']);
    expect(f.byAccount(left.id)).toEqual(f.byAccount(right.id));
    expect(f.get(entry.id)).toEqual(before);
    expect(behaviorEpoch()).toBe(epoch);

    // A fully revoked view contributes its predecessor even without a successor.
    changed.mockClear();
    f.db.transaction((tx) =>
      f.records.accountAccess(tx, self.id, 'local', false, version(1)),
    );
    expect(changed).toHaveBeenCalledExactlyOnceWith(['USELF']);
    expect(f.projector.detail(entry.id)).toBeUndefined();
    expect(behaviorEpoch()).not.toBe(epoch);
  } finally {
    f.db.close();
  }
});

test.each(['other reader', 'unreadable scope', 'readable scope'] as const)(
  'does not rank a public ID by hidden activity in a readable place: %s',
  (scope) => {
    const f = make(true, false);
    try {
      const left = f.account('ULEFT', 'Left');
      const right = f.account('URIGHT', 'Right');
      const affected = { sourceId: f.sourceId, identifier: 'CREADABLE' };
      const restricted = { sourceId: f.sourceId, identifier: 'CSCOPE' };
      f.setAccess(true, 1, affected);
      // The bound Slack viewer's access does not authorize a local-scoped row.
      f.setAccess(true, 1, restricted);
      if (scope === 'readable scope') f.setAccess(true, 1, restricted, 'local');
      f.setAccess(true, 1);
      f.db.transaction((tx) => {
        for (const [i, { sourceId, identifier }] of [right, left].entries())
          f.records.activity(
            tx,
            {
              sourceId,
              identifier: `event-${i}`,
              affected,
              affectedKind: 'place',
              actor: { sourceId, identifier },
              sourceTime: now - (2 - i) * 1000,
              sourceVersion: version(1),
              link: null,
              type: 'notice',
              result: { kind: 'notice', text: 'Synthetic activity' },
              ...(i === 0 && {
                visibility:
                  scope === 'other reader'
                    ? { viewer: 'UOTHER' }
                    : { viewer: 'local', place: restricted },
              }),
            },
            now,
            'USELF',
          );
      });
      const survivor = f.byAccount(
        scope === 'readable scope' ? right.id : left.id,
      );
      f.proof('asserted', 1);
      const joined = f.byAccount(left.id);
      expect(joined.id).toBe(survivor.id);
      expect(joined.accounts).toHaveLength(2);
      expect(joined.membershipRevision).not.toBe(survivor.membershipRevision);
    } finally {
      f.db.close();
    }
  },
);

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

test('model identity has a display-independent proof and a different epoch after account restoration', () => {
  const f = make(true, false);
  try {
    const account = f.account('UACTOR', 'Initial display');
    seedAnchoredMessages(f, account);
    const ref = 'participant-account-access:' + account.id;
    const identity = { sourceId: f.sourceId, identifier: account.identifier };
    const capture = () =>
      f.db.readCommitted((db) => ({
        author: f.projector.visibleIdentityAuthor(db, identity, 'USELF'),
        evidence: readMaterialEvidence(db, ref, false, true),
      }));
    const original = capture();
    expect(original.author).toMatchObject({
      kind: 'person',
      accounts: [account.id],
    });
    expect(original.author?.material).toContain(ref);
    const authorsChanged = vi.fn();
    f.projector.onVisibleAuthorsChanged(authorsChanged);
    const rename = () =>
      f.db.transaction((tx) => {
        f.projector.setAccountReferenceLabel(
          tx,
          f.sourceId,
          'USELF',
          account.id,
          'My personal label',
        );
        f.records.account(
          tx,
          {
            ...identity,
            kind: 'person',
            name: 'New source display',
            sourceVersion: version(2),
          },
          now,
        );
      });
    rename();
    expect(capture()).toEqual(original);
    expect(authorsChanged).not.toHaveBeenCalled();
    f.db.transaction((tx) =>
      f.records.accountAccess(tx, account.id, 'USELF', false, version(1)),
    );
    expect(capture).toThrow();
    f.db.transaction((tx) =>
      f.records.accountAccess(tx, account.id, 'USELF', true, version(2)),
    );
    expect(capture().evidence.accessEpoch).toBeGreaterThan(
      original.evidence.accessEpoch,
    );
  } finally {
    f.db.close();
  }
});

test('batched profile pages match the per-item reducer across joins, choices and hidden anchors', () => {
  const f = make(true, false);
  try {
    f.account('USELF', 'Self');
    const l = f.account('ULEFT', 'Left');
    const r = f.account('URIGHT', 'Right');
    f.account('UTHIRD', 'Left alternate', 'person', 'TEXTERNAL');
    f.account('UBOT', 'Left bot', 'bot');
    const left = f.byAccount(l.id);
    f.choose(left.id, left.membershipRevision, {
      operation: 'importance-set',
      value: 'high',
    });
    const compare = (after: string, search: string, limit = 1) =>
      f.db.readCommitted((db) => {
        const expected = f.projector.listVisible(db, after, limit, { search });
        expect(f.projector.listProfilePeople(db, after, limit, search)).toEqual(
          expected,
        );
        return expected.next;
      });
    const anchor = compare('', 'left');
    expect(anchor).not.toBeNull();
    compare(anchor!, 'left');
    compare('', 'no match');
    f.setAccess(true, 1);
    f.proof('asserted', 1);
    compare('', '', 50);
    expect(f.byAccount(l.id).accounts.map(({ id }) => id)).toEqual(
      expect.arrayContaining([l.id, r.id]),
    );
    f.setAccess(false, 2);
    compare(anchor!, '', 50);
    compare('', 'right');
  } finally {
    f.db.close();
  }
});
