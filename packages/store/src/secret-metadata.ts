import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import {
  installationScope,
  lookupAction,
  type ReceiptScopes,
  type ActionIdentity,
  type StoredAction,
} from './actions.js';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from './database.js';
import { isPrivateSecretRef, LOCAL_ACCESS_ITEM } from './secrets.js';
import {
  secretBindings,
  secretLegacyCleanup,
  secretSlots,
} from './schema/secrets.js';

export type SecretLocation =
  { kind: 'legacy' | 'absent' } | { kind: 'slot'; key: string };
export type SecretGarbage = 'slot' | 'legacy';
export type SecretPreparation =
  | Exclude<StoredAction, { state: 'new' }>
  | { state: 'new'; slot: string | null };

const memoryScopePrefix = 'memory-secret:';
const memorySlotPrefix = 'memory-';
const nativeSlotPrefix = 'keychain-';

export class SecretMetadata {
  readonly #scope: string;
  readonly #prefix: string;
  readonly secretReceipts: ReceiptScopes;
  readonly installationReceipts: ReceiptScopes;

  constructor(
    private readonly database: ApplicationDatabase,
    memoryBoot?: string,
  ) {
    this.#scope =
      memoryBoot === undefined
        ? installationScope
        : memoryScopePrefix + memoryBoot;
    this.#prefix =
      memoryBoot === undefined ? nativeSlotPrefix : memorySlotPrefix;
    const active =
      memoryBoot === undefined
        ? [installationScope]
        : [installationScope, this.#scope];
    this.secretReceipts = { record: this.#scope, active };
    this.installationReceipts = { record: installationScope, active };
  }

  locate(name: string): SecretLocation {
    return this.database.readCommitted((db) => {
      const row = db
        .select({ slot: secretBindings.slot })
        .from(secretBindings)
        .where(
          and(
            eq(secretBindings.scope, this.#scope),
            eq(secretBindings.name, name),
          ),
        )
        .get();
      return row === undefined
        ? { kind: 'legacy' }
        : row.slot === null
          ? { kind: 'absent' }
          : { kind: 'slot', key: row.slot };
    });
  }

  prepare(action: ActionIdentity, needsSlot: boolean): SecretPreparation {
    return this.database.transaction((tx) => {
      const previous = lookupAction(tx.db, action, this.secretReceipts.active);
      if (previous.state !== 'new') return previous;
      const slot = needsSlot ? this.#prefix + randomUUID() : null;
      if (slot)
        tx.db
          .insert(secretSlots)
          .values({ slot, createdAtMs: Date.now() })
          .run();
      return { state: 'new', slot };
    });
  }

  reservePair(): [string, string] {
    return this.database.transaction(({ db }) => {
      const slots: [string, string] = [
        this.#prefix + randomUUID(),
        this.#prefix + randomUUID(),
      ];
      db.insert(secretSlots)
        .values(slots.map((slot) => ({ slot, createdAtMs: Date.now() })))
        .run();
      return slots;
    });
  }

  privateBinding(db: ReadDatabase, name: string): string | null | undefined {
    if (!isPrivateSecretRef(name))
      throw new Error('Expected private secret reference');
    return db
      .select({ slot: secretBindings.slot })
      .from(secretBindings)
      .where(
        and(
          eq(secretBindings.scope, installationScope),
          eq(secretBindings.name, name),
        ),
      )
      .get()?.slot;
  }

  readableSlot(slot: string | null | undefined): string | null {
    return slot?.startsWith(this.#prefix) ? slot : null;
  }

  bind(tx: DatabaseTransaction, name: string, slot: string | null): void {
    if (name === LOCAL_ACCESS_ITEM)
      throw new Error('Cannot bind the service bearer');
    const db = this.database.requireTransaction(tx);
    const privateRef = isPrivateSecretRef(name);
    const scope = privateRef ? installationScope : this.#scope;
    if (slot !== null) {
      const reserved =
        slot.startsWith(this.#prefix) &&
        db
          .select({ slot: secretSlots.slot })
          .from(secretSlots)
          .leftJoin(secretBindings, eq(secretBindings.slot, secretSlots.slot))
          .where(and(eq(secretSlots.slot, slot), isNull(secretBindings.slot)))
          .get();
      if (!reserved) throw new Error('Invalid staged secret slot');
    }
    const first = !db
      .select({ name: secretBindings.name })
      .from(secretBindings)
      .where(
        and(eq(secretBindings.scope, scope), eq(secretBindings.name, name)),
      )
      .get();
    if (first && !privateRef)
      db.insert(secretLegacyCleanup)
        .values({ scope: scope, name })
        .onConflictDoNothing()
        .run();
    db.insert(secretBindings)
      .values({ scope: scope, name, slot })
      .onConflictDoUpdate({
        target: [secretBindings.scope, secretBindings.name],
        set: { slot },
      })
      .run();
  }

  garbage(kind: SecretGarbage, after: string): string | null {
    return this.database.readCommitted((db) => {
      if (kind === 'legacy') {
        return (
          db
            .select({ key: secretLegacyCleanup.name })
            .from(secretLegacyCleanup)
            .where(
              and(
                eq(secretLegacyCleanup.scope, this.#scope),
                gt(secretLegacyCleanup.name, after),
                ne(secretLegacyCleanup.name, LOCAL_ACCESS_ITEM),
              ),
            )
            .orderBy(secretLegacyCleanup.name)
            .limit(1)
            .get()?.key ?? null
        );
      }
      return (
        db
          .select({ key: secretSlots.slot })
          .from(secretSlots)
          .leftJoin(secretBindings, eq(secretBindings.slot, secretSlots.slot))
          .where(
            and(
              gt(secretSlots.slot, after),
              sql`${secretSlots.slot} GLOB ${this.#prefix + '*'}`,
              isNull(secretBindings.slot),
            ),
          )
          .orderBy(secretSlots.slot)
          .limit(1)
          .get()?.key ?? null
      );
    });
  }

  finishCleanup(kind: SecretGarbage, key: string): void {
    this.database.transaction(({ db }) => {
      if (kind === 'legacy')
        db.delete(secretLegacyCleanup)
          .where(
            and(
              eq(secretLegacyCleanup.scope, this.#scope),
              eq(secretLegacyCleanup.name, key),
            ),
          )
          .run();
      else db.delete(secretSlots).where(eq(secretSlots.slot, key)).run(); // FK prohibits deleting an active slot.
    });
  }

  /** Memory boot metadata may share the file with durable bindings, but is never reused. */
  pruneRetiredBoots(tx: DatabaseTransaction, limit: number): boolean {
    const db = this.database.requireTransaction(tx);
    const glob = memoryScopePrefix + '*';
    const bindings = db.run(sql`
      DELETE FROM secret_bindings WHERE (scope, name) IN (
        SELECT scope, name FROM secret_bindings WHERE scope GLOB ${glob} AND scope != ${this.#scope} LIMIT ${limit}
      )
    `).changes;
    const legacy = db.run(sql`
      DELETE FROM secret_legacy_cleanup WHERE (scope, name) IN (
        SELECT scope, name FROM secret_legacy_cleanup WHERE scope GLOB ${glob} AND scope != ${this.#scope} LIMIT ${limit}
      )
    `).changes;
    // A native boot has no memory bytes, even when an earlier memory boot left reservations.
    const slots =
      this.#scope !== installationScope
        ? 0
        : db.run(sql`
      DELETE FROM secret_slots WHERE slot IN (
        SELECT slot FROM secret_slots WHERE slot GLOB ${memorySlotPrefix + '*'}
          AND NOT EXISTS (SELECT 1 FROM secret_bindings WHERE secret_bindings.slot = secret_slots.slot)
          LIMIT ${limit}
      )
    `).changes;
    return bindings === limit || legacy === limit || slots === limit;
  }
}
