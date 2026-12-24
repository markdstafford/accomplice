import { and, eq, inArray } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
  placeMaterial,
  sourcePlaces,
  knownPlaceTypeWhere,
  type RecordIdentity,
} from '@accomplice/sources';
import {
  PropertyAccessError,
  type MaterialEvidence,
  type Properties,
  type PropertyDefinitionInput,
  type PropertyPayload,
  type PropertyValue,
  type PublishedValue,
  type RuleDetails,
  type Support,
} from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import type { StoredMessage } from '../identity/storage.js';
import {
  conversationPropertyInputs,
  conversationPropertyRows,
} from '../schema/conversations.js';
import { grouped, placeKey, ticks } from '../units/partition.js';
import type { Row } from './replay.js';

export type AuthorLookup = (
  db: ReadDatabase,
  ref: RecordIdentity,
  viewer: string,
) =>
  | {
      id: string;
      kind: 'person' | 'bot' | 'agent' | 'unknown';
      material: string[];
      accounts?: string[];
    }
  | undefined;

export const authorKey = ({ sourceId, identifier }: RecordIdentity) =>
  `author:${JSON.stringify([sourceId, identifier])}`;

const kind = 'conversation';
const ruleVersion = 2;
const base = { itemKind: kind, scope: 'shared', origin: 'rule' } as const;
export const conversationRuleProperties = [
  {
    ...base,
    name: 'places',
    kind: 'reference',
    targetKind: 'source-place',
    multiple: true,
  },
  {
    ...base,
    name: 'participants',
    kind: 'reference',
    targetKind: 'participant',
    multiple: true,
  },
  { ...base, name: 'startedAt', kind: 'date' },
  { ...base, name: 'lastActivityAt', kind: 'date' },
  {
    ...base,
    name: 'messageCount',
    kind: 'number',
    groupRanges: [
      { id: 'under-ten', label: 'Fewer than 10', lower: null, upper: 10 },
      { id: 'ten-to-forty-nine', label: '10–49', lower: 10, upper: 50 },
      { id: 'fifty-plus', label: '50 or more', lower: 50, upper: null },
    ],
  },
] as const satisfies readonly PropertyDefinitionInput[];
export const rowMaterial = (id: string) => `conversation-row:${id}`;
export const rowItemId = (address: string) => `r-${address}`;
const collection = (id: string) => `conversation-members:${id}`;
const ref = <T extends 'source-place' | 'participant'>(
  itemKind: T,
  itemId: string,
) => ({ itemKind, itemId });
const references = (
  refs: ReadonlyMap<string, ReturnType<typeof ref>>,
): PublishedValue =>
  refs.size ? { state: 'set', value: [...refs.values()] } : { state: 'empty' };
const set = (value: number): PublishedValue => ({ state: 'set', value });
export type RuleMessage = Pick<
  StoredMessage,
  | 'id'
  | 'sourceId'
  | 'placeId'
  | 'timestamp'
  | 'sourceTime'
  | 'edited'
  | 'deleted'
  | 'author'
>;

const activity = (messages: RuleMessage[]) => {
  let latest = 0n;
  for (const { timestamp, deleted, edited } of messages) {
    const original = ticks(timestamp);
    const edit = !deleted && edited ? ticks(edited) : original;
    if (original > latest) latest = original;
    if (edit > latest) latest = edit;
  }
  return Number(latest / 1_000_000_000n);
};

export const summary = (address: string, messages: RuleMessage[]) => ({
  address,
  startedAt: messages[0]!.sourceTime,
  lastActivityAt: activity(messages),
  messageCount: messages.length,
});

type AuthorizedProperty = (
  { state: 'set'; value: PropertyPayload } | { state: 'empty' }
) & {
  stale: false;
  provenance: { origin: 'rule'; details: RuleDetails; support: Support[] };
};

function authorizedValue(
  value: PropertyValue,
  privateProof: ReadonlySet<string>,
): AuthorizedProperty {
  if (
    value.state === 'pending' ||
    value.provenance?.origin !== 'rule' ||
    !('ruleId' in value.provenance.details) ||
    value.stale
  )
    throw new PropertyAccessError();
  const { origin, details, support } = value.provenance;
  // Cache versions and recomputation times are internal, including the
  // collection material clock (dirty reads can be triggered by hidden input).
  const provenance = {
    origin,
    details,
    support: support.filter(
      (item) =>
        !item.materialRef.startsWith('conversation-members:') &&
        !item.materialRef.startsWith('conversation-row:') &&
        !privateProof.has(item.materialRef),
    ),
  };
  return value.state === 'set'
    ? { state: value.state, value: value.value, stale: false, provenance }
    : { state: value.state, stale: false, provenance };
}

export class ConversationProperties {
  readonly #places;
  readonly #participants;
  readonly #startedAt;
  readonly #lastActivityAt;
  readonly #messageCount;

  constructor(
    private properties: Properties,
    private author: AuthorLookup,
  ) {
    properties.registerItemKind(kind, ({ itemId }) => rowMaterial(itemId), {
      readLastKnown: true,
    });
    for (const definition of conversationRuleProperties)
      properties.defineProperty(definition);
    // Place access changes still withdraw. The owner publishes changed names
    // independently, so an exact proof refresh with the same authorized
    // targets needn't announce a per-conversation display change.
    this.#places = properties.registerRuleProjection(kind, 'places', false, {
      quietReferenceProofRefresh: true,
    });
    this.#participants = properties.registerRuleProjection(
      kind,
      'participants',
    );
    this.#startedAt = properties.registerRuleProjection(kind, 'startedAt');
    this.#lastActivityAt = properties.registerRuleProjection(
      kind,
      'lastActivityAt',
    );
    this.#messageCount = properties.registerRuleProjection(
      kind,
      'messageCount',
    );
  }

  needsRefresh(db: ReadDatabase, address: string): boolean {
    const item = { itemKind: kind, itemId: rowItemId(address) };
    const row = db
      .select({ dirty: conversationPropertyRows.dirty })
      .from(conversationPropertyRows)
      .where(eq(conversationPropertyRows.itemId, item.itemId))
      .get();
    return (
      !row ||
      row.dirty ||
      conversationRuleProperties.some(({ name }) => {
        const value = this.properties.readValue(db, item, name);
        return (
          value.state === 'pending' ||
          value.stale ||
          value.provenance?.origin !== 'rule' ||
          !('ruleVersion' in value.provenance.details) ||
          value.provenance.details.ruleVersion !== ruleVersion
        );
      })
    );
  }

  affected(db: ReadDatabase, dependencies: readonly string[]): string[] {
    if (!dependencies.length) return [];
    return db
      .select({ id: conversationPropertyInputs.itemId })
      .from(conversationPropertyInputs)
      .where(inArray(conversationPropertyInputs.dependency, [...dependencies]))
      .groupBy(conversationPropertyInputs.itemId)
      .all()
      .map(({ id }) => id.slice(2));
  }

  withdraw(tx: DatabaseTransaction, addresses: readonly string[]): void {
    for (const address of addresses) {
      const id = rowItemId(address);
      tx.db
        .update(conversationPropertyRows)
        .set({ dirty: true })
        .where(
          and(
            eq(conversationPropertyRows.itemId, id),
            eq(conversationPropertyRows.dirty, false),
          ),
        )
        .run();
      this.properties.materialAccessLost(tx, [collection(id)]);
    }
  }

  retire(tx: DatabaseTransaction, address: string): void {
    const id = rowItemId(address);
    this.properties.materialAccessLost(tx, [rowMaterial(id), collection(id)]);
    tx.db
      .delete(conversationPropertyInputs)
      .where(eq(conversationPropertyInputs.itemId, id))
      .run();
    tx.db
      .delete(conversationPropertyRows)
      .where(eq(conversationPropertyRows.itemId, id))
      .run();
  }

  publish(
    tx: DatabaseTransaction,
    row: Row,
    messages: RuleMessage[],
    viewer: string,
    lineage: string[],
  ) {
    const itemId = rowItemId(row.id);
    this.properties.materialAccessGained(tx, [rowMaterial(itemId)]);
    this.properties.materialChanged(tx, rowMaterial(itemId), 1);
    const target = { itemKind: kind, itemId };
    const dependencies = new Set(lineage);
    const common = new Set([rowMaterial(itemId)]);
    const places = new Map<string, ReturnType<typeof ref>>();
    const placeSupport = new Set<string>();
    const authors = new Map<string, ReturnType<typeof ref>>();
    const authorSupport = new Set<string>();
    const seenPlaces = new Set<string>();
    const seenAuthors = new Set<string>();
    const locations = new Map<string, string>();
    for (const [sourceId, members] of grouped(
      messages,
      ({ sourceId }) => sourceId,
    ))
      for (const place of tx.db
        .select({
          sourceId: sourcePlaces.sourceId,
          placeId: sourcePlaces.identifier,
          id: sourcePlaces.id,
        })
        .from(sourcePlaces)
        .where(
          and(
            eq(sourcePlaces.sourceId, sourceId),
            inArray(sourcePlaces.identifier, [
              ...new Set(members.map(({ placeId }) => placeId)),
            ]),
            eq(sourcePlaces.removed, false),
            knownPlaceTypeWhere(),
          ),
        )
        .all())
        locations.set(placeKey(place), place.id);
    for (const message of messages) {
      const place = { sourceId: message.sourceId, identifier: message.placeId };
      const access = placeMaterial(place);
      dependencies.add(placeKey(message));
      dependencies.add(message.sourceId);
      dependencies.add(message.id);
      common.add(access);
      dependencies.add(access);
      if (!seenPlaces.has(access)) {
        seenPlaces.add(access);
        const location = locations.get(placeKey(message));
        if (location) {
          try {
            const evidence = this.properties.captureLastKnownMaterial(
              tx,
              `source-place:${location}`,
            );
            placeSupport.add(evidence.materialRef);
            dependencies.add(evidence.materialRef);
            places.set(location, ref('source-place', location));
          } catch (error) {
            if (!(error instanceof PropertyAccessError)) throw error;
          }
        }
      }
      if (message.deleted) continue;
      if (!message.author) continue;
      const key = authorKey(message.author);
      dependencies.add(key);
      if (seenAuthors.has(key)) continue;
      seenAuthors.add(key);
      const author = this.author(tx.db, message.author, viewer);
      if (!author) continue;
      try {
        for (const input of author.material)
          this.properties.captureLastKnownMaterial(tx, input);
      } catch (error) {
        if (!(error instanceof PropertyAccessError)) throw error;
        continue;
      }
      authors.set(author.id, ref('participant', author.id));
      for (const input of author.material) {
        authorSupport.add(input);
        dependencies.add(input);
      }
    }
    for (const bundle of row.explanations)
      for (const input of bundle) {
        dependencies.add(input.materialRef);
        common.add(input.materialRef);
      }
    const signature = createHash('sha256')
      .update(
        JSON.stringify([
          row.members,
          [...places.keys()],
          [...authors.keys()],
          [...dependencies].sort(),
        ]),
      )
      .digest('hex');
    const previous = tx.db
      .select()
      .from(conversationPropertyRows)
      .where(eq(conversationPropertyRows.itemId, itemId))
      .get();
    const version = previous
      ? previous.version +
        (previous.signature === signature && !previous.dirty ? 0 : 1)
      : 1;
    if (!previous || previous.version !== version) {
      const cache = { itemId, signature, version, dirty: false };
      tx.db
        .insert(conversationPropertyRows)
        .values(cache)
        .onConflictDoUpdate({
          target: conversationPropertyRows.itemId,
          set: cache,
        })
        .run();
      const stored = new Set(
        tx.db
          .select({ key: conversationPropertyInputs.dependency })
          .from(conversationPropertyInputs)
          .where(eq(conversationPropertyInputs.itemId, itemId))
          .all()
          .map(({ key }) => key),
      );
      for (const dependency of stored)
        if (!dependencies.has(dependency))
          tx.db
            .delete(conversationPropertyInputs)
            .where(
              and(
                eq(conversationPropertyInputs.itemId, itemId),
                eq(conversationPropertyInputs.dependency, dependency),
              ),
            )
            .run();
      for (const dependency of dependencies)
        if (!stored.has(dependency))
          tx.db
            .insert(conversationPropertyInputs)
            .values({ itemId, dependency })
            .run();
      this.properties.materialAccessGained(tx, [collection(itemId)]);
      // This material is the authority to use the collection, not its latest
      // revision. Ordinary growth changes values and reverse keys, not access.
      this.properties.materialChanged(tx, collection(itemId), 1);
    }
    common.add(collection(itemId));
    const publish = (
      name: string,
      write: ReturnType<Properties['registerRuleProjection']>,
      value: PublishedValue,
      ...extra: Set<string>[]
    ) => {
      const support: MaterialEvidence[] = [
        ...new Set([common, ...extra].flatMap((inputs) => [...inputs])),
      ].map((r) => this.properties.captureLastKnownMaterial(tx, r));
      const previous = this.properties.readValue(tx, target, name);
      const versions = (items: readonly MaterialEvidence[]) =>
        items
          .map((item) =>
            JSON.stringify([
              item.materialRef,
              item.observedVersion,
              item.accessEpoch,
            ]),
          )
          .sort()
          .join('\n');
      if (
        previous.state === value.state &&
        !previous.stale &&
        (previous.state !== 'set' ||
          (value.state === 'set' &&
            JSON.stringify(previous.value) === JSON.stringify(value.value))) &&
        previous.provenance?.origin === 'rule' &&
        'ruleVersion' in previous.provenance.details &&
        previous.provenance.details.ruleVersion === ruleVersion &&
        versions(previous.provenance.support) === versions(support)
      )
        return;
      write(tx, target, {
        base: {
          value,
          ruleId: 'conversation-visible-structure',
          ruleVersion,
          support,
        },
      });
    };
    const stats = summary(row.id, messages);
    publish('places', this.#places, references(places), placeSupport);
    publish(
      'participants',
      this.#participants,
      references(authors),
      authorSupport,
    );
    publish('startedAt', this.#startedAt, set(stats.startedAt));
    publish('lastActivityAt', this.#lastActivityAt, set(stats.lastActivityAt));
    publish('messageCount', this.#messageCount, set(stats.messageCount));
  }

  read(db: ReadDatabase, address: string, privateProof: ReadonlySet<string>) {
    const item = { itemKind: kind, itemId: rowItemId(address) };
    const read = (name: (typeof conversationRuleProperties)[number]['name']) =>
      authorizedValue(this.properties.readValue(db, item, name), privateProof);
    return {
      places: read('places'),
      participants: read('participants'),
      startedAt: read('startedAt'),
      lastActivityAt: read('lastActivityAt'),
      messageCount: read('messageCount'),
    };
  }
}
