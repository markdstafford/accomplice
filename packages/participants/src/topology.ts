import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  canReadPlace,
  placeAccessEvidence,
  compareTime,
  readSlackSource,
  slackAccessAt,
  slackLiveState,
  lastKnownPlaceAccess,
  sourceAccountAccess,
  sourceAccounts,
  sourceEvidence,
  sourceMessages,
  sourceActivities,
  sourcePlaceAccess,
  type RecordIdentity,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { resolveIdentity, type IdentityFact, type Proof } from './joins.js';
import {
  participantBindingAccess,
  participantAccounts,
  participantJoins,
  participantJoinAccounts,
  participantJoinEvidence,
  participantJoinParticipants,
  participantKindOverrides,
  participants,
  participantViewAccounts,
  participantViewProofs,
  participantViews,
} from './schema.js';
import type { Trust } from './trust.js';

export type Account = typeof sourceAccounts.$inferSelect;
export type Fact = typeof sourceEvidence.$inferSelect;
export type View = typeof participantViews.$inferSelect;
export type Binding = ReturnType<typeof readSlackSource>;
export const localViewer = 'local';
export const viewMaterial = (id: string) => 'participant-view:' + id;
export const bindingMaterial = 'participant-slack-binding:local';
export const behaviorMaterial = 'participant-behavior:local';
export const nativeKey = (account: RecordIdentity) =>
  JSON.stringify([account.sourceId, account.identifier]);
export const accountSet = (accounts: readonly string[]) =>
  JSON.stringify([...accounts].sort());
const ids = (set: string): string[] => JSON.parse(set) as string[];
const byId = <T extends { id: string }>(rows: readonly T[]) =>
  new Map(rows.map((row) => [row.id, row]));
export function bindingAllowed(db: ReadDatabase, binding: Binding): boolean {
  return (
    !!binding &&
    !binding.health.accessIssue &&
    db
      .select()
      .from(participantBindingAccess)
      .where(eq(participantBindingAccess.sourceId, binding.id))
      .get()?.visible !== false
  );
}
/** Exact-account grant, shared by the single-label and batched reader. */
export function referenceAccounts(
  db: ReadDatabase,
  sourceId: string,
  viewer: string,
  keys: readonly string[],
  key: 'opaque' | 'native' = 'opaque',
) {
  if (!keys.length) return [];
  return db
    .select({
      id: sourceAccounts.id,
      sourceId: sourceAccounts.sourceId,
      identifier: sourceAccounts.identifier,
      name: sourceAccounts.name,
    })
    .from(sourceAccounts)
    .where(
      and(
        eq(sourceAccounts.sourceId, sourceId),
        inArray(
          key === 'opaque' ? sourceAccounts.id : sourceAccounts.identifier,
          keys,
        ),
        sql`EXISTS (
          SELECT 1 FROM (
            SELECT source.id, source.status, connection.slack_user_id
            FROM sources AS source JOIN slack_connections AS connection ON connection.source_id = source.id
            LIMIT 1
          ) AS source
          JOIN source_health AS health ON health.source_id = source.id
          WHERE source.id = ${sourceId} AND source.status = 'connected'
            AND source.slack_user_id = ${viewer} AND health.access_issue IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM ${participantBindingAccess}
              WHERE ${participantBindingAccess.sourceId} = source.id
                AND ${participantBindingAccess.visible} = 0
            )
        )`,
        sql`NOT EXISTS (
      SELECT 1 FROM ${sourceAccountAccess}
      WHERE ${sourceAccountAccess.accountId} = ${sourceAccounts.id}
        AND ${sourceAccountAccess.viewer} IN (${localViewer}, ${viewer})
        AND ${sourceAccountAccess.visible} = 0
    )`,
      ),
    )
    .all();
}

export function canReadAccount(
  db: ReadDatabase,
  account: Pick<Account, 'id' | 'sourceId'>,
  binding = readSlackSource(db),
) {
  const override = db
    .select()
    .from(sourceAccountAccess)
    .where(
      and(
        eq(sourceAccountAccess.accountId, account.id),
        eq(sourceAccountAccess.viewer, localViewer),
      ),
    )
    .get();
  return binding?.id === account.sourceId
    ? override?.visible !== false && bindingAllowed(db, binding)
    : override?.visible === true;
}
/** Batch current join proof links. The fact reducer remains the ordinary view graph. */
export function viewFacts(db: ReadDatabase, ids: readonly string[]) {
  const byView = new Map<string, Fact[]>();
  for (let i = 0; i < ids.length; i += 512) {
    for (const { id, fact } of db
      .select({
        id: participantViewProofs.viewId,
        fact: sourceEvidence,
      })
      .from(participantViewProofs)
      .innerJoin(
        sourceEvidence,
        eq(sourceEvidence.id, participantViewProofs.evidenceId),
      )
      .where(
        and(
          inArray(participantViewProofs.viewId, ids.slice(i, i + 512)),
          eq(sourceEvidence.current, true),
        ),
      )
      .orderBy(sourceEvidence.id)
      .all()) {
      const facts = byView.get(id) ?? [];
      facts.push(fact);
      byView.set(id, facts);
    }
  }
  return byView;
}

export function factAccess(
  db: ReadDatabase,
  binding: Binding,
  facts: Iterable<Fact>,
  lastKnown = false,
) {
  const refs = [...facts].flatMap(({ visibility }) =>
    visibility.place
      ? [{ place: visibility.place, viewer: visibility.viewer }]
      : [],
  );
  const allowed = lastKnownPlaceAccess(db, refs);
  const gates = new Map<string, typeof slackLiveState.$inferSelect>();
  if (!lastKnown) {
    const sources = [...new Set(refs.map(({ place }) => place.sourceId))];
    for (let i = 0; i < sources.length; i += 512)
      for (const row of db
        .select()
        .from(slackLiveState)
        .where(inArray(slackLiveState.sourceId, sources.slice(i, i + 512)))
        .all())
        gates.set(row.sourceId, row);
  }
  const bound = bindingAllowed(db, binding);
  const wall = Date.now();
  const mono = Number(process.hrtime.bigint() / 1_000_000n);
  return (fact: Fact) =>
    (fact.visibility.viewer === localViewer ||
      fact.visibility.viewer === binding?.identity.slackUserId) &&
    (fact.sourceId !== binding?.id || bound) &&
    (!fact.visibility.place ||
      ((lastKnown ||
        slackAccessAt(gates.get(fact.visibility.place.sourceId), wall, mono)) &&
        allowed(fact.visibility.place, fact.visibility.viewer)));
}

export function graphFromFacts(
  accounts: Account[],
  facts: Fact[],
  trust: Trust,
) {
  return { ...graph(accounts, facts, trust), facts };
}

export function canReadFact(
  db: ReadDatabase,
  fact: Fact,
  binding: Binding,
  lastKnown = false,
) {
  if (
    fact.visibility.viewer !== localViewer &&
    fact.visibility.viewer !== binding?.identity.slackUserId
  )
    return false;
  if (fact.sourceId === binding?.id && !bindingAllowed(db, binding))
    return false;
  const { place, viewer } = fact.visibility;
  return (
    !place ||
    (lastKnown
      ? placeAccessEvidence(db, place, viewer)?.visible === true
      : canReadPlace(db, place, viewer))
  );
}

function graph(accounts: Account[], facts: Fact[], trust: Trust) {
  const keys = new Map(
    accounts.map((account) => [nativeKey(account), account.id]),
  );
  const typed: IdentityFact[] = [];
  for (const fact of facts) {
    if (fact.subjectKind !== 'account' || fact.assertion.state !== 'asserted')
      continue;
    const subject = keys.get(
      nativeKey({
        sourceId: fact.subjectSourceId,
        identifier: fact.subjectIdentifier,
      }),
    );
    if (!subject) continue;
    const { value } = fact.assertion;
    const basis = { id: fact.id, sourceId: fact.sourceId, subject };
    switch (value.kind) {
      case 'source-account-link':
      case 'different-actor':
      case 'relay': {
        const account = keys.get(nativeKey(value.account));
        if (account) typed.push({ ...basis, kind: value.kind, account });
        break;
      }
      case 'agent-kind':
      case 'actor-key':
      case 'email-verified':
      case 'email-exclusive':
        typed.push({ ...basis, ...value });
    }
  }
  return resolveIdentity(
    accounts.map(({ id, kind }) => ({
      id,
      kind: kind === 'app' ? 'bot' : kind,
    })),
    typed,
    trust,
  );
}

type Prior = {
  id: string;
  accountSet: string;
  retiredAt: number | null;
  nameAccount: string | null;
};
export function allocateComponents(
  groups: readonly string[][],
  predecessors: readonly Prior[],
  rank: (a: string, b: string) => number,
  mint = randomUUID as () => string,
) {
  const active = predecessors.filter((row) => row.retiredAt === null);
  const current = new Map(active.map((row) => [row.accountSet, row]));
  const nextSets = new Set(groups.map(accountSet));
  const byAccount = new Map(
    groups.flatMap((group) =>
      group.map((account) => [account, group] as const),
    ),
  );
  const used = new Set<string>();
  const claims = new Map<string[], { row: Prior; account: string }>();
  for (const row of active) {
    if (nextSets.has(row.accountSet)) {
      used.add(row.id);
      continue;
    }
    const oldest = ids(row.accountSet)
      .filter((account) => byAccount.has(account))
      .sort(rank)[0];
    if (oldest === undefined) continue;
    const group = byAccount.get(oldest)!;
    const claim = claims.get(group);
    if (!claim || rank(oldest, claim.account) < 0)
      claims.set(group, { row, account: oldest });
  }
  const retired = predecessors
    .filter((row) => row.retiredAt !== null)
    .sort((a, b) => b.retiredAt! - a.retiredAt! || a.id.localeCompare(b.id));
  return groups.map((group) => {
    const set = accountSet(group);
    const old =
      current.get(set) ??
      claims.get(group)?.row ??
      retired.find((row) => row.accountSet === set && !used.has(row.id));
    if (old) used.add(old.id);
    return { id: old?.id ?? mint(), set, group, old };
  });
}

function rankings(
  db: ReadDatabase,
  binding: Binding,
  publicAccounts?: readonly Account[],
) {
  const authorized = publicAccounts !== undefined;
  const slackViewer = binding?.identity.slackUserId;
  const placeViewer = slackViewer ?? localViewer;
  const earliest = new Map<string, string>();
  const track = (actor: RecordIdentity | null, time: string) => {
    if (!actor) return;
    const key = nativeKey(actor);
    const prior = earliest.get(key);
    if (!prior || compareTime(time, prior) < 0) earliest.set(key, time);
  };
  const messages = db
    .select({ author: sourceMessages.author, time: sourceMessages.timestamp })
    .from(sourceMessages);
  const activities = publicAccounts
    ? publicAccounts.flatMap(({ sourceId, identifier }) =>
        db
          .select()
          .from(sourceActivities)
          .where(
            sql`json_extract(actor, '$.sourceId') = ${sourceId}
              AND json_extract(actor, '$.identifier') = ${identifier}`,
          )
          .all(),
      )
    : db.select().from(sourceActivities).all();
  const use = authorized
    ? messages.innerJoin(
        sourcePlaceAccess,
        and(
          eq(sourcePlaceAccess.sourceId, sourceMessages.sourceId),
          eq(sourcePlaceAccess.place, sourceMessages.placeId),
          eq(sourcePlaceAccess.viewer, placeViewer),
          eq(sourcePlaceAccess.visible, true),
        ),
      )
    : messages;
  for (const row of use.where(eq(sourceMessages.deleted, false)).all())
    track(row.author, row.time);
  for (const activity of activities) {
    const scope = activity.visibility;
    if (
      authorized &&
      (activity.affectedKind !== 'place' ||
        !canReadPlace(
          db,
          {
            sourceId: activity.affectedSourceId,
            identifier: activity.affectedIdentifier,
          },
          placeViewer,
        ) ||
        (scope &&
          ((scope.viewer !== localViewer && scope.viewer !== slackViewer) ||
            (scope.place && !canReadPlace(db, scope.place, scope.viewer)))))
    )
      continue;
    const timestamp = (BigInt(activity.sourceTime) * 1_000_000_000n)
      .toString()
      .padStart(13, '0');
    track(activity.actor, timestamp.slice(0, -12) + '.' + timestamp.slice(-12));
  }
  const order = new Map(
    db
      .all<{ id: string; ordinal: number }>(
        sql`SELECT id, rowid AS ordinal FROM source_accounts`,
      )
      .map((row) => [row.id, row.ordinal]),
  );
  return (a: Account, b: Account) => {
    const at = earliest.get(nativeKey(a)),
      bt = earliest.get(nativeKey(b));
    return (
      (at !== undefined && bt !== undefined
        ? compareTime(at, bt)
        : Number(at === undefined) - Number(bt === undefined)) ||
      order.get(a.id)! - order.get(b.id)! ||
      a.id.localeCompare(b.id)
    );
  };
}
export function selectName(
  accounts: readonly Account[],
  established: string | null | undefined,
) {
  const prior = accounts.find(
    (account) => account.id === established && !!account.name?.trim(),
  );
  return (
    prior ??
    accounts.find((account) => !!account.name?.trim()) ??
    accounts.find((account) => !!account.handle?.trim())
  );
}
export function nameOf(account: Account | undefined, kind: string) {
  return (
    account?.name?.trim() ||
    account?.handle?.trim() ||
    (kind === 'person'
      ? 'Person'
      : kind === 'bot'
        ? 'Bot'
        : kind === 'agent'
          ? 'Agent'
          : 'Unknown participant')
  );
}

export function sharedHistory(
  tx: DatabaseTransaction,
  operation: 'join' | 'split' | 'unresolved',
  now: number,
  before: string[],
  after: string[],
  accounts: string[],
  proofs: Proof[],
  extraEvidence: string[] = [],
) {
  const signature = JSON.stringify([
    operation,
    [...accounts].sort(),
    proofs,
    extraEvidence,
  ]);
  if (operation === 'unresolved') {
    const last = tx.db
      .select({ signature: participantJoins.signature })
      .from(participantJoins)
      .innerJoin(
        participantJoinAccounts,
        eq(participantJoinAccounts.joinId, participantJoins.id),
      )
      .where(eq(participantJoinAccounts.accountId, accounts[0]!))
      .orderBy(sql`participant_joins.rowid DESC`)
      .limit(1)
      .get();
    if (last?.signature === signature) return;
  }
  const id = randomUUID();
  tx.db
    .insert(participantJoins)
    .values({ id, operation, at: now, signature, before, after, proofs })
    .run();
  const evidence = [
    ...new Set([
      ...proofs.flatMap((proof) => proof.evidence),
      ...extraEvidence,
    ]),
  ];
  const affected = [...new Set([...before, ...after])];
  for (const accountId of accounts)
    tx.db
      .insert(participantJoinAccounts)
      .values({ joinId: id, accountId })
      .run();
  for (const evidenceId of evidence)
    tx.db
      .insert(participantJoinEvidence)
      .values({ joinId: id, evidenceId })
      .run();
  for (const participantId of affected)
    tx.db
      .insert(participantJoinParticipants)
      .values({ joinId: id, participantId })
      .run();
}

// Discover the affected component using current trusted candidates and the indexed
// previous memberships. Candidate buckets deliberately overapproximate positive proof
// bundles (including insufficient ones); resolveIdentity still decides what is trusted.
function topologyScope(
  db: ReadDatabase,
  seeds: readonly string[],
  facts: readonly Fact[],
) {
  const references = new Map<string, RecordIdentity>();
  const neighbors = new Map<string, Set<string>>();
  const groups = new Map<string, string[]>();
  const attach = (a: string, b: string) => {
    const peers = neighbors.get(a) ?? new Set<string>();
    peers.add(b);
    neighbors.set(a, peers);
  };
  const remember = (account: RecordIdentity) => {
    const key = nativeKey(account);
    references.set(key, account);
    return key;
  };
  for (const fact of facts) {
    if (fact.assertion.state !== 'asserted') continue;
    const subject = remember({
      sourceId: fact.subjectSourceId,
      identifier: fact.subjectIdentifier,
    });
    const value = fact.assertion.value;
    if (
      value.kind === 'source-account-link' ||
      value.kind === 'different-actor' ||
      value.kind === 'relay'
    ) {
      const other = remember(value.account);
      attach(subject, other);
      attach(other, subject);
    } else if (
      value.kind === 'actor-key' ||
      value.kind === 'email-verified' ||
      value.kind === 'email-exclusive'
    ) {
      const group =
        value.kind === 'actor-key'
          ? JSON.stringify(['actor', fact.sourceId, value.key])
          : JSON.stringify([
              'email',
              value.email.toLowerCase(),
              value.assignment,
            ]);
      const members = groups.get(group) ?? [];
      if (members.length) {
        attach(subject, members[0]!);
        attach(members[0]!, subject);
      }
      members.push(subject);
      groups.set(group, members);
    }
  }
  const queue = [...seeds],
    keyQueue: string[] = [];
  const accountIds = new Set<string>(),
    keys = new Set<string>(),
    shared = new Set<string>(),
    views = new Set<string>();
  while (queue.length || keyQueue.length) {
    if (!queue.length) {
      const key = keyQueue.pop()!;
      if (keys.has(key)) continue;
      keys.add(key);
      for (const other of neighbors.get(key) ?? []) keyQueue.push(other);
      const ref = references.get(key);
      if (ref) {
        const row = db
          .select({ id: sourceAccounts.id })
          .from(sourceAccounts)
          .where(
            and(
              eq(sourceAccounts.sourceId, ref.sourceId),
              eq(sourceAccounts.identifier, ref.identifier),
            ),
          )
          .get();
        if (row) queue.push(row.id);
      }
      continue;
    }
    const accountId = queue.pop()!;
    if (accountIds.has(accountId)) continue;
    accountIds.add(accountId);
    const account = db
      .select()
      .from(sourceAccounts)
      .where(eq(sourceAccounts.id, accountId))
      .get();
    if (account) keyQueue.push(nativeKey(account));
    const previous = db
      .select()
      .from(participantAccounts)
      .where(eq(participantAccounts.accountId, accountId))
      .get();
    if (previous && !shared.has(previous.participantId)) {
      shared.add(previous.participantId);
      for (const row of db
        .select()
        .from(participantAccounts)
        .where(eq(participantAccounts.participantId, previous.participantId))
        .all())
        queue.push(row.accountId);
    }
    const visible = db
      .select()
      .from(participantViewAccounts)
      .where(
        and(
          eq(participantViewAccounts.viewer, localViewer),
          eq(participantViewAccounts.accountId, accountId),
        ),
      )
      .get();
    if (visible && !views.has(visible.viewId)) {
      views.add(visible.viewId);
      for (const row of db
        .select()
        .from(participantViewAccounts)
        .where(eq(participantViewAccounts.viewId, visible.viewId))
        .all())
        queue.push(row.accountId);
    }
  }
  return {
    accountIds: [...accountIds],
    shared: [...shared],
    views: [...views],
  };
}

export function reconcileTopology(
  tx: DatabaseTransaction,
  trust: Trust,
  now: number,
  accountIds?: readonly string[],
) {
  const { db } = tx;
  const empty = {
    retired: [] as string[],
    changed: [] as string[],
    touched: [] as string[],
    accounts: [] as Account[],
    membershipAccounts: [] as Account[],
  };
  if (accountIds?.length === 0) return empty;
  const binding = readSlackSource(db);
  const facts = trust.active
    ? db
        .select()
        .from(sourceEvidence)
        .where(
          and(
            inArray(sourceEvidence.sourceId, trust.sourceIds),
            eq(sourceEvidence.current, true),
            eq(sourceEvidence.subjectKind, 'account'),
          ),
        )
        .all()
    : [];
  const scope = accountIds ? topologyScope(db, accountIds, facts) : undefined;
  // Only projected accounts participate; the seed and new-account writer insert these.
  const all = db
    .select({ account: sourceAccounts })
    .from(sourceAccounts)
    .innerJoin(
      participantAccounts,
      eq(participantAccounts.accountId, sourceAccounts.id),
    )
    .where(scope ? inArray(sourceAccounts.id, scope.accountIds) : undefined)
    .orderBy(sql`source_accounts.rowid`)
    .all()
    .map((row) => row.account);
  const sharedGraph = graph(all, facts, trust);
  const visibleAccounts = all.filter((account) =>
    canReadAccount(db, account, binding),
  );
  const privateGraph = graph(
    visibleAccounts,
    facts.filter((fact) => canReadFact(db, fact, binding)),
    trust,
  );
  const accounts = byId(all);
  const order = new Map(all.map(({ id }, i) => [id, i]));
  const exactShared = sharedGraph.components.map(accountSet);
  const exactVisible = privateGraph.components.map(accountSet);
  const rows = db
    .select()
    .from(participants)
    .where(
      scope
        ? sql`
    ${inArray(participants.id, scope.shared)} OR
    (${participants.retiredAt} IS NOT NULL AND ${inArray(participants.accountSet, exactShared)})
  `
        : undefined,
    )
    .all();
  const views = db
    .select()
    .from(participantViews)
    .where(
      and(
        eq(participantViews.viewer, localViewer),
        scope
          ? sql`
    (${inArray(participantViews.id, scope.views)} OR
    (${participantViews.retiredAt} IS NOT NULL AND ${inArray(participantViews.accountSet, exactVisible)}))
  `
          : undefined,
      ),
    )
    .all();
  let rank: ReturnType<typeof rankings> | undefined;
  let publicRank: ReturnType<typeof rankings> | undefined;
  const shared = allocateComponents(sharedGraph.components, rows, (a, b) =>
    (rank ??= rankings(db, binding))(accounts.get(a)!, accounts.get(b)!),
  );
  const projected = allocateComponents(privateGraph.components, views, (a, b) =>
    (publicRank ??= rankings(db, binding, visibleAccounts))(
      accounts.get(a)!,
      accounts.get(b)!,
    ),
  );
  const retired: string[] = [],
    changed: string[] = [];
  const sharedMembership = new Map<string, string>();
  const oldMembership = new Map(
    rows
      .filter((row) => row.retiredAt === null)
      .flatMap((row) =>
        ids(row.accountSet).map((account) => [account, row.id] as const),
      ),
  );
  const sharedIds = new Set(shared.map((group) => group.id));
  for (const { id } of rows.filter(
    (row) => row.retiredAt === null && !sharedIds.has(row.id),
  ))
    db.update(participants)
      .set({ retiredAt: now })
      .where(eq(participants.id, id))
      .run();
  for (const { id, set, group, old } of shared) {
    const members = group.map((account) => accounts.get(account)!);
    const nameAccount =
      selectName(
        group
          .map((id) => accounts.get(id)!)
          .sort((a, b) => order.get(a.id)! - order.get(b.id)!),
        old?.nameAccount,
      )?.id ?? null;
    const kind = sharedGraph.kinds.get(group[0]!)!;
    const stored = {
      id,
      accountSet: set,
      retiredAt: null,
      kind: kind === 'unknown' ? ('bot' as const) : kind,
      kindUnknown: kind === 'unknown',
      inactive: members.every((account) => account.deactivated === true),
      nameAccount,
      createdAt: now,
    };
    db.insert(participants)
      .values(stored)
      .onConflictDoUpdate({
        target: participants.id,
        set: {
          ...stored,
          createdAt: rows.find((row) => row.id === id)?.createdAt ?? now,
        },
      })
      .run();
    for (const accountId of group) {
      sharedMembership.set(accountId, id);
      if (oldMembership.get(accountId) !== id)
        db.update(participantAccounts)
          .set({ participantId: id })
          .where(eq(participantAccounts.accountId, accountId))
          .run();
    }
  }
  if (trust.active)
    db.delete(participantKindOverrides)
      .where(
        scope
          ? inArray(participantKindOverrides.accountId, scope.accountIds)
          : undefined,
      )
      .run();
  for (const [accountId, evidenceId] of sharedGraph.overrides)
    db.insert(participantKindOverrides)
      .values({ accountId, evidenceId, kind: 'agent' })
      .run();
  for (const { id, group } of shared) {
    const before = [
      ...new Set(group.map((account) => oldMembership.get(account)!)),
    ].sort();
    if (before.length > 1)
      sharedHistory(
        tx,
        'join',
        now,
        before,
        [id],
        group,
        sharedGraph.proofs.filter((proof) => group.includes(proof.accounts[0])),
      );
  }
  for (const row of rows.filter((row) => row.retiredAt === null)) {
    const group = ids(row.accountSet);
    const after = [
      ...new Set(group.map((account) => sharedMembership.get(account)!)),
    ].sort();
    if (after.length > 1) {
      const evidence = db
        .select({ evidenceId: participantJoinEvidence.evidenceId })
        .from(participantJoinEvidence)
        .innerJoin(
          participantJoinParticipants,
          eq(
            participantJoinParticipants.joinId,
            participantJoinEvidence.joinId,
          ),
        )
        .where(eq(participantJoinParticipants.participantId, row.id))
        .all()
        .map((x) => x.evidenceId);
      sharedHistory(
        tx,
        'split',
        now,
        [row.id],
        after,
        group,
        sharedGraph.proofs.filter((proof) =>
          proof.accounts.some((account) => group.includes(account)),
        ),
        [...new Set(evidence)].sort(),
      );
    }
  }
  for (const group of sharedGraph.unresolved) {
    const affected = [
      ...new Set(
        group.accounts.map((account) => sharedMembership.get(account)!),
      ),
    ].sort();
    sharedHistory(
      tx,
      'unresolved',
      now,
      affected,
      affected,
      group.accounts,
      [],
      group.evidence,
    );
  }

  const remaining = new Set(projected.map((group) => group.id));
  const affected = views.filter(
    (row) =>
      row.retiredAt === null &&
      (!remaining.has(row.id) ||
        projected.find((group) => group.id === row.id)?.set !== row.accountSet),
  );
  const membershipAccounts = new Set<string>();
  for (const row of affected) {
    for (const id of ids(row.accountSet)) membershipAccounts.add(id);
    db.delete(participantViewAccounts)
      .where(eq(participantViewAccounts.viewId, row.id))
      .run();
    db.delete(participantViewProofs)
      .where(eq(participantViewProofs.viewId, row.id))
      .run();
    if (!remaining.has(row.id)) {
      retired.push(row.id);
      db.update(participantViews)
        .set({ retiredAt: now })
        .where(eq(participantViews.id, row.id))
        .run();
    }
  }
  for (const { id, set, group, old } of projected) {
    const nameAccount =
      selectName(
        group
          .map((id) => accounts.get(id)!)
          .sort((a, b) => order.get(a.id)! - order.get(b.id)!),
        old?.nameAccount,
      )?.id ?? null;
    if (old?.accountSet !== set || old.retiredAt !== null) {
      changed.push(id);
      const row = {
        id,
        viewer: localViewer,
        accountSet: set,
        revision: randomUUID(),
        retiredAt: null,
        nameAccount,
      };
      db.insert(participantViews)
        .values(row)
        .onConflictDoUpdate({ target: participantViews.id, set: row })
        .run();
      for (const accountId of group) {
        membershipAccounts.add(accountId);
        db.insert(participantViewAccounts)
          .values({ viewer: localViewer, accountId, viewId: id })
          .run();
      }
    } else if (nameAccount !== old.nameAccount) {
      db.update(participantViews)
        .set({ nameAccount })
        .where(eq(participantViews.id, id))
        .run();
    }
    const evidence = new Set(
      privateGraph.proofs
        .filter((proof) => group.includes(proof.accounts[0]))
        .flatMap((proof) => proof.evidence),
    );
    for (const account of group) {
      const override = privateGraph.overrides.get(account);
      if (override) evidence.add(override);
    }
    const prior = db
      .select()
      .from(participantViewProofs)
      .where(eq(participantViewProofs.viewId, id))
      .all();
    const priorIds = new Set(prior.map((row) => row.evidenceId));
    for (const { evidenceId } of prior)
      if (!evidence.has(evidenceId))
        db.delete(participantViewProofs)
          .where(
            and(
              eq(participantViewProofs.viewId, id),
              eq(participantViewProofs.evidenceId, evidenceId),
            ),
          )
          .run();
    for (const evidenceId of evidence)
      if (!priorIds.has(evidenceId))
        db.insert(participantViewProofs)
          .values({ viewId: id, evidenceId })
          .run();
  }
  return {
    retired,
    changed,
    touched: projected.map((group) => group.id),
    accounts: all,
    membershipAccounts: [...membershipAccounts].map((id) => accounts.get(id)!),
  };
}

export function visibleView(db: ReadDatabase, id: string) {
  return db
    .select()
    .from(participantViews)
    .where(
      and(
        eq(participantViews.id, id),
        eq(participantViews.viewer, localViewer),
        isNull(participantViews.retiredAt),
      ),
    )
    .get();
}
export function viewAccounts(db: ReadDatabase, view: View) {
  return db
    .select({ account: sourceAccounts })
    .from(participantViewAccounts)
    .innerJoin(
      sourceAccounts,
      eq(sourceAccounts.id, participantViewAccounts.accountId),
    )
    .where(eq(participantViewAccounts.viewId, view.id))
    .orderBy(sql`source_accounts.rowid`)
    .all()
    .map((row) => row.account);
}
export function viewGraph(
  db: ReadDatabase,
  view: View,
  accounts: Account[],
  binding: Binding,
  trust: Trust,
  lastKnown = false,
) {
  const support = db
    .select({ id: participantViewProofs.evidenceId })
    .from(participantViewProofs)
    .where(eq(participantViewProofs.viewId, view.id))
    .all();
  const facts = support.length
    ? db
        .select()
        .from(sourceEvidence)
        .where(
          and(
            eq(sourceEvidence.current, true),
            inArray(
              sourceEvidence.id,
              support.map((row) => row.id),
            ),
          ),
        )
        .all()
        .filter((fact) => canReadFact(db, fact, binding, lastKnown))
    : [];
  return graphFromFacts(accounts, facts, trust);
}
