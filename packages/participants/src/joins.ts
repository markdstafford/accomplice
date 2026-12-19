import type { IdentityKind, ParticipantKind, Trust } from './trust.js';
export interface IdentityAccount {
  id: string;
  kind: ParticipantKind;
}
export type IdentityFact = {
  id: string;
  sourceId: string;
  subject: string;
} & (
  | {
      kind: 'source-account-link' | 'different-actor' | 'relay';
      account: string;
    }
  | { kind: 'actor-key'; key: string }
  | {
      kind: 'email-verified' | 'email-exclusive';
      email: string;
      assignment: string;
    }
  | { kind: 'agent-kind' }
);
export type Proof = {
  accounts: [string, string];
  kind: 'mapping' | 'actor-key' | 'email';
  evidence: string[];
};

export function resolveIdentity(
  accounts: readonly IdentityAccount[],
  facts: readonly IdentityFact[],
  trust: Trust,
) {
  const kinds = new Map(accounts.map((account) => [account.id, account.kind]));
  const admitted = (fact: IdentityFact, type: IdentityKind = fact.kind) => {
    const subject = kinds.get(fact.subject);
    if (
      !subject ||
      subject === 'unknown' ||
      !trust.admits(fact.sourceId, type, subject)
    )
      return false;
    if (!('account' in fact)) return true;
    const other = kinds.get(fact.account);
    return (
      !!other && other !== 'unknown' && trust.admits(fact.sourceId, type, other)
    );
  };
  const overrides = new Map<string, string>();
  for (const fact of [...facts].sort((a, b) => a.id.localeCompare(b.id)))
    if (fact.kind === 'agent-kind' && admitted(fact))
      overrides.set(fact.subject, fact.id);
  for (const id of overrides.keys()) kinds.set(id, 'agent');

  const proofs: Proof[] = [];
  const add = (
    a: string,
    b: string,
    kind: Proof['kind'],
    evidence: string[],
  ) => {
    if (a !== b)
      proofs.push({
        accounts: a < b ? [a, b] : [b, a],
        kind,
        evidence: evidence.sort(),
      });
  };
  const keys = new Map<
    string,
    Map<string, Extract<IdentityFact, { kind: 'actor-key' }>[]>
  >();
  const emails = new Map<
    string,
    { verified: IdentityFact[]; exclusive: IdentityFact[] }
  >();
  const contradictions: { accounts: [string, string]; evidence: string[] }[] =
    [];
  for (const fact of facts) {
    if (!admitted(fact)) continue;
    switch (fact.kind) {
      case 'source-account-link':
        add(fact.subject, fact.account, 'mapping', [fact.id]);
        break;
      case 'different-actor':
      case 'relay':
        if (fact.subject !== fact.account)
          contradictions.push({
            accounts: [fact.subject, fact.account],
            evidence: [fact.id],
          });
        break;
      case 'actor-key': {
        const authority = keys.get(fact.sourceId) ?? new Map();
        const group = authority.get(fact.key) ?? [];
        group.push(fact);
        authority.set(fact.key, group);
        keys.set(fact.sourceId, authority);
        break;
      }
      case 'email-verified':
      case 'email-exclusive': {
        if (kinds.get(fact.subject) !== 'person') break;
        const key = JSON.stringify([fact.email.toLowerCase(), fact.assignment]);
        const group = emails.get(key) ?? { verified: [], exclusive: [] };
        (fact.kind === 'email-exclusive'
          ? group.exclusive
          : group.verified
        ).push(fact);
        emails.set(key, group);
        break;
      }
    }
  }
  for (const authority of keys.values()) {
    const groups = [...authority.values()];
    for (const [i, group] of groups.entries()) {
      for (const [j, a] of group.entries()) {
        for (const b of group.slice(j + 1))
          add(a.subject, b.subject, 'actor-key', [a.id, b.id]);
        for (const other of groups.slice(i + 1))
          for (const b of other)
            contradictions.push({
              accounts: [a.subject, b.subject],
              evidence: [a.id, b.id],
            });
      }
    }
  }
  for (const { verified, exclusive } of emails.values()) {
    // Ownership identifies one account holder for this assignment, not a string or mailbox.
    const owners = new Set(exclusive.map((fact) => fact.subject));
    if (owners.size !== 1) continue;
    for (const [i, a] of verified.entries())
      for (const b of verified.slice(i + 1))
        for (const owner of exclusive)
          if (owner.subject === a.subject || owner.subject === b.subject)
            add(a.subject, b.subject, 'email', [a.id, b.id, owner.id]);
  }
  proofs.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const parent = new Map([...kinds.keys()].map((id) => [id, id]));
  function root(id: string): string {
    let end = id;
    while (parent.get(end) !== end) end = parent.get(end)!;
    while (id !== end) {
      const next = parent.get(id)!;
      parent.set(id, end);
      id = next;
    }
    return end;
  }
  for (const {
    accounts: [a, b],
  } of proofs)
    parent.set(root(a), root(b));
  const groups = new Map<string, string[]>();
  for (const id of [...kinds.keys()].sort()) {
    const head = root(id);
    const group = groups.get(head) ?? [];
    group.push(id);
    groups.set(head, group);
  }
  const conflicts = new Map<string, string[]>();
  for (const {
    accounts: [a, b],
    evidence,
  } of contradictions) {
    const head = root(a);
    if (head === root(b))
      conflicts.set(head, [...(conflicts.get(head) ?? []), ...evidence]);
  }
  const components: string[][] = [],
    unresolved: { accounts: string[]; evidence: string[] }[] = [];
  const usable = new Set<string>();
  for (const [head, group] of groups) {
    if (
      conflicts.has(head) ||
      new Set(group.map((id) => kinds.get(id))).size > 1
    ) {
      components.push(...group.map((id) => [id]));
      unresolved.push({
        accounts: group,
        evidence: [...new Set(conflicts.get(head) ?? [])].sort(),
      });
    } else {
      components.push(group);
      usable.add(head);
    }
  }
  return {
    kinds,
    overrides,
    components,
    unresolved,
    proofs: proofs.filter((proof) => usable.has(root(proof.accounts[0]))),
  };
}
