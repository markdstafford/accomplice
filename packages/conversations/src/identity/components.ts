import { compareTime } from '@accomplice/sources';
import { compareKey, compareSource, grouped } from '../units/partition.js';
import type { Structure } from '../units/partition.js';

export class Components {
  readonly #parent = new Map<string, string>();

  root(id: string): string {
    let parent = id;
    while (this.#parent.has(parent)) parent = this.#parent.get(parent)!;
    while (id !== parent) {
      const next = this.#parent.get(id)!;
      this.#parent.set(id, parent);
      id = next;
    }
    return parent;
  }
  join(a: string, b: string): void {
    const first = this.root(a);
    const second = this.root(b);
    if (first !== second) this.#parent.set(second, first);
  }
  connect(ids: readonly string[]): void {
    const first = ids[0];
    if (first !== undefined)
      for (const other of ids.slice(1)) this.join(first, other);
  }
}

export interface Identity {
  id: string;
  born: number;
}
export type PartIdentity = Identity & { splitFrom?: string };
export type Assignment = PartIdentity & {
  members: string[];
  mergedFrom: PartIdentity[];
};

// Divide old groups first. Rank the remaining parts before attaching new
// messages, so an older arrival alone does not rename an existing identity.
export function continueIdentities(
  before: ReadonlyMap<string, Identity>,
  groups: string[][],
  messages: ReadonlyMap<string, Structure>,
  create: (anchor: string) => Identity,
): Assignment[] {
  const compare = (a: string, b: string) =>
    compareSource(messages.get(a)!, messages.get(b)!);
  const prior = grouped(
    [...before].filter(([id]) => messages.has(id)),
    ([, identity]) => identity.id,
  );
  const groupOf = new Map(
    groups.flatMap((ids, index) => ids.map((id) => [id, index] as const)),
  );
  const candidates = new Map<
    number,
    { identity: Identity; anchor: string; splitFrom?: string }[]
  >();
  for (const entries of prior.values()) {
    const parts = grouped(
      entries
        .map(([id]) => id)
        .filter((id) => groupOf.has(id))
        .sort(compare),
      (id) => groupOf.get(id)!,
    );
    let keeper = true;
    const identity = entries[0]![1];
    for (const [group, part] of parts) {
      const anchor = part[0]!;
      const options = candidates.get(group) ?? [];
      options.push(
        keeper
          ? { identity, anchor }
          : { identity: create(anchor), anchor, splitFrom: identity.id },
      );
      candidates.set(group, options);
      keeper = false;
    }
  }
  return groups.map((members, index) => {
    members.sort(compare);
    const options =
      candidates
        .get(index)
        ?.sort(
          (a, b) =>
            compareTime(
              messages.get(a.anchor)!.timestamp,
              messages.get(b.anchor)!.timestamp,
            ) ||
            a.identity.born - b.identity.born ||
            compareKey(a.identity.id, b.identity.id),
        ) ?? [];
    const winner = options[0];
    return {
      ...(winner?.identity ?? create(members[0]!)),
      members,
      mergedFrom: options.slice(1).map(({ identity, splitFrom }) => ({
        ...identity,
        ...(splitFrom ? { splitFrom } : {}),
      })),
      ...(winner?.splitFrom ? { splitFrom: winner.splitFrom } : {}),
    };
  });
}
