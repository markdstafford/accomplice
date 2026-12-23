import type { ParticipantRelationship } from '@accomplice/contract';
import { and, eq, inArray } from 'drizzle-orm';
import {
  accountMaterial,
  evidenceMaterial,
  placeMaterial,
  sourceEvidence,
} from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import {
  bindingMaterial,
  bindingAllowed,
  canReadFact,
  factAccess,
  nativeKey,
  type Account,
  type Binding,
  type Fact,
} from './topology.js';

export type Observation = {
  label: ParticipantRelationship['label'];
  origin: 'source' | 'inference';
  support: ParticipantRelationship['support'][number];
  refs: string[];
};
export interface Inferrer {
  readonly revision: string;
  infer(input: { version: 1; viewer: string; accounts: readonly string[] }): {
    version: 1;
    observations: readonly Observation[];
  };
}
export function factRefs(fact: Fact) {
  return [
    evidenceMaterial(fact.id),
    ...(fact.visibility.place ? [placeMaterial(fact.visibility.place)] : []),
  ];
}

export function selfManagerEvidence(
  db: ReadDatabase,
  binding: Binding,
  lastKnown = false,
) {
  if (!binding) return;
  const profile = db
    .select()
    .from(sourceEvidence)
    .where(
      and(
        eq(sourceEvidence.sourceId, binding.id),
        eq(sourceEvidence.subjectSourceId, binding.id),
        eq(sourceEvidence.current, true),
        eq(sourceEvidence.subjectKind, 'account'),
        eq(sourceEvidence.subjectIdentifier, binding.identity.slackUserId),
        eq(sourceEvidence.factKey, 'participant-manager'),
      ),
    )
    .get();
  return profile?.assertion.state === 'asserted' &&
    profile.assertion.value.kind === 'slack-manager' &&
    profile.visibility.viewer === binding.identity.slackUserId &&
    canReadFact(db, profile, binding, lastKnown)
    ? {
        identifier: profile.assertion.value.manager,
        material: factRefs(profile),
      }
    : undefined;
}

export function selfManager(db: ReadDatabase, binding: Binding) {
  return selfManagerEvidence(db, binding)?.identifier;
}

export function directoryObservations(
  db: ReadDatabase,
  binding: Binding,
  accounts: readonly Account[],
  targetIds?: ReadonlySet<string>,
) {
  const labels = new Map<string, Observation[]>();
  if (!binding || !bindingAllowed(db, binding)) return labels;
  const viewer = binding.identity.slackUserId;
  const bound = accounts.filter((account) => account.sourceId === binding.id);
  const byIdentifier = new Map(
    bound.map((account) => [account.identifier, account]),
  );
  const self = byIdentifier.get(viewer);
  const targets = targetIds
    ? bound.filter((account) => targetIds.has(account.id))
    : bound;
  const add = (id: string, observation: Observation) => {
    const list = labels.get(id) ?? [];
    list.push(observation);
    labels.set(id, list);
  };
  const loaded = db
    .select()
    .from(sourceEvidence)
    .where(
      and(
        eq(sourceEvidence.sourceId, binding.id),
        eq(sourceEvidence.subjectSourceId, binding.id),
        eq(sourceEvidence.current, true),
        eq(sourceEvidence.subjectKind, 'account'),
        inArray(sourceEvidence.factKey, [
          'participant-manager',
          'participant-manager-field',
          'participant-vip',
        ]),
        targetIds
          ? inArray(sourceEvidence.subjectIdentifier, [
              viewer,
              ...targets.map((account) => account.identifier),
            ])
          : undefined,
      ),
    )
    .all();
  const readable = factAccess(db, binding, loaded);
  const facts = loaded.filter(
    (fact) =>
      fact.assertion.state === 'asserted' &&
      fact.visibility.viewer === viewer &&
      readable(fact),
  );
  const selection = facts.find(
    (fact) =>
      fact.subjectIdentifier === viewer &&
      fact.factKey === 'participant-manager-field' &&
      fact.assertion.state === 'asserted' &&
      fact.assertion.value.kind === 'slack-manager-field',
  );
  const selected =
    selection?.assertion.state === 'asserted' &&
    selection.assertion.value.kind === 'slack-manager-field'
      ? selection.assertion.value.field
      : null;
  const profiles = new Map(
    facts.flatMap((fact) =>
      fact.factKey === 'participant-manager' &&
      fact.assertion.state === 'asserted' &&
      selected &&
      fact.assertion.value.kind === 'slack-manager' &&
      fact.assertion.value.field === selected
        ? [[fact.subjectIdentifier, { fact, ...fact.assertion.value }] as const]
        : [],
    ),
  );
  const ownProfile = profiles.get(viewer);
  const manager = ownProfile?.manager
    ? byIdentifier.get(ownProfile.manager)
    : undefined;
  const directory = (
    label: Observation['label'],
    target: Account,
    sources: Fact[],
    related: Account[],
    observedAt: number,
  ) => {
    const accountIds = [
      ...new Set(related.map((account) => account.id)),
    ].sort();
    add(target.id, {
      label,
      origin: 'source',
      support: { kind: 'directory', accounts: accountIds, observedAt },
      refs: [
        bindingMaterial,
        ...accountIds.map(accountMaterial),
        ...sources.flatMap(factRefs),
      ],
    });
  };
  for (const account of targets) {
    if (account.identifier === viewer) continue;
    if (
      account.homeWorkspace &&
      account.homeWorkspace !== binding.identity.workspaceId
    )
      add(account.id, {
        label: 'external',
        origin: 'source',
        support: {
          kind: 'workspace',
          accountId: account.id,
          workspaceId: account.homeWorkspace,
          viewerWorkspaceId: binding.identity.workspaceId,
        },
        refs: [bindingMaterial, accountMaterial(account.id)],
      });
    if (self?.kind !== 'person' || !selection || account.kind !== 'person')
      continue;
    const profile = profiles.get(account.identifier);
    if (account.id === manager?.id && ownProfile)
      directory(
        'manager',
        account,
        [selection, ownProfile.fact],
        [self, account],
        ownProfile.at,
      );
    if (profile?.manager === viewer)
      directory(
        'report',
        account,
        [selection, profile.fact],
        [self, account],
        profile.at,
      );
    if (
      manager?.kind === 'person' &&
      ownProfile &&
      profile?.manager === manager.identifier &&
      account.id !== manager.id
    )
      directory(
        'peer',
        account,
        [selection, ownProfile.fact, profile.fact],
        [self, account, manager],
        Math.max(profile.at, ownProfile.at),
      );
  }
  for (const fact of facts) {
    if (
      fact.factKey !== 'participant-vip' ||
      fact.assertion.state !== 'asserted' ||
      fact.assertion.value.kind !== 'slack-vip'
    )
      continue;
    const subject = byIdentifier.get(fact.subjectIdentifier);
    if (
      !subject ||
      subject.id === self?.id ||
      (targetIds && !targetIds.has(subject.id))
    )
      continue;
    add(subject.id, {
      label: 'vip',
      origin: 'source',
      support: {
        kind: 'vip-list',
        accountId: subject.id,
        observedAt: fact.assertion.value.at,
      },
      refs: [bindingMaterial, accountMaterial(subject.id), ...factRefs(fact)],
    });
  }
  return labels;
}

export function selfAccount(account: Account, binding: Binding) {
  return (
    binding !== undefined &&
    nativeKey(account) ===
      nativeKey({
        sourceId: binding.id,
        identifier: binding.identity.slackUserId,
      })
  );
}
