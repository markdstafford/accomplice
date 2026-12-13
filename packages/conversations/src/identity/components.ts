import { compareTime } from '@accomplice/sources';
import { compareKey, compareSource } from '../units/partition.js';
import type { Structure } from '../units/partition.js';
import { complete, sortSteps } from '../units/steps.js';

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
  *rootSteps(id: string): Generator<void, string> {
    let parent = id;
    let work = 0;
    while (this.#parent.has(parent)) {
      parent = this.#parent.get(parent)!;
      if ((++work & 127) === 0) yield;
    }
    while (id !== parent) {
      const next = this.#parent.get(id)!;
      this.#parent.set(id, parent);
      id = next;
      if ((++work & 127) === 0) yield;
    }
    return parent;
  }

  *joinSteps(a: string, b: string): Generator<void> {
    const first = yield* this.rootSteps(a);
    const second = yield* this.rootSteps(b);
    if (first !== second) this.#parent.set(second, first);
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
  return complete(
    continueIdentitySteps(before, groups, messages, create, false),
  );
}

export function* continueIdentitySteps(
  before: ReadonlyMap<string, Identity>,
  groups: string[][],
  messages: ReadonlyMap<string, Structure>,
  create: (anchor: string) => Identity,
  paced: boolean,
): Generator<void, Assignment[]> {
  const compare = (a: string, b: string) =>
    compareSource(messages.get(a)!, messages.get(b)!);
  const prior = new Map<string, { identity: Identity; members: string[] }>();
  const groupOf = new Map<string, number>();
  let steps = 0;
  for (const [index, ids] of groups.entries())
    for (const id of ids) {
      groupOf.set(id, index);
      if (paced && (++steps & 127) === 0) yield;
    }
  for (const [id, identity] of before) {
    if (messages.has(id)) {
      let entry = prior.get(identity.id);
      if (!entry) prior.set(identity.id, (entry = { identity, members: [] }));
      if (groupOf.has(id)) entry.members.push(id);
    }
    if (paced && (++steps & 127) === 0) yield;
  }
  const candidates = new Map<
    number,
    { identity: Identity; anchor: string; splitFrom?: string }[]
  >();
  for (const { identity, members } of prior.values()) {
    const sorted = yield* sortSteps(members, compare, paced);
    const parts = new Set<number>();
    for (const anchor of sorted) {
      const group = groupOf.get(anchor)!;
      if (!parts.has(group)) {
        const options = candidates.get(group) ?? [];
        options.push(
          parts.size === 0
            ? { identity, anchor }
            : { identity: create(anchor), anchor, splitFrom: identity.id },
        );
        candidates.set(group, options);
        parts.add(group);
      }
      if (paced && (++steps & 127) === 0) yield;
    }
  }
  const assignments: Assignment[] = [];
  for (const [index, input] of groups.entries()) {
    const members = yield* sortSteps(input, compare, paced);
    const options = yield* sortSteps(
      candidates.get(index) ?? [],
      (a, b) =>
        compareTime(
          messages.get(a.anchor)!.timestamp,
          messages.get(b.anchor)!.timestamp,
        ) ||
        a.identity.born - b.identity.born ||
        compareKey(a.identity.id, b.identity.id),
      paced,
    );
    const winner = options[0];
    const mergedFrom: PartIdentity[] = [];
    for (let i = 1; i < options.length; i++) {
      const { identity, splitFrom } = options[i]!;
      mergedFrom.push({ ...identity, ...(splitFrom ? { splitFrom } : {}) });
      if (paced && (++steps & 127) === 0) yield;
    }
    assignments.push({
      ...(winner?.identity ?? create(members[0]!)),
      members,
      mergedFrom,
      ...(winner?.splitFrom ? { splitFrom: winner.splitFrom } : {}),
    });
    if (paced && (++steps & 127) === 0) yield;
  }
  return assignments;
}
