import { isAccessible } from './evidence.js';
import type { ReadDatabase, WriteDatabase } from '@accomplice/store';
import {
  and,
  eq,
  exists,
  getTableColumns,
  ne,
  or,
  placeholder,
  sql,
} from 'drizzle-orm';
import {
  propertyKey,
  type Definitions,
  type ItemRef,
  type PropertyDefinition,
  type PropertyPayload,
  type ValueState,
} from './definitions.js';
import {
  propertyClock,
  putMaterial,
  type OriginDetails,
  type Support,
  type UserDetails,
} from './evidence.js';
import {
  personalValues,
  provenanceRows,
  sharedValues,
  supportRows,
} from './schema/properties.js';

export type SlotName = 'base' | 'correction';
export interface Address {
  item: ItemRef;
  def: PropertyDefinition;
  key: string;
}
export function address(
  definitions: Definitions,
  item: ItemRef,
  name: string,
): Address {
  const key = propertyKey(item, name);
  return { item: { ...item }, def: definitions.get(item.itemKind, name), key };
}
function storedIdentity(
  key: string,
): { item: ItemRef; name: string } | undefined {
  const [prefix, itemKind, itemId, name] = key.split(':');
  if (prefix !== 'property' || !itemKind || !itemId || !name) return;
  const item = { itemKind, itemId };
  try {
    if (propertyKey(item, name) === key) return { item, name };
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
}
export function addressFromKey(
  definitions: Definitions,
  key: string,
): Address | undefined {
  const identity = storedIdentity(key);
  if (!identity) return;
  const def = definitions.find(identity.item.itemKind, identity.name);
  if (def) return { item: identity.item, def, key };
}

/** Remove unregistered dependencies without interpreting or clearing an authored slot. */
export function pruneUnregistered(db: WriteDatabase, key: string): void {
  const identity = storedIdentity(key);
  for (const [scope, table] of [
    ['shared', sharedValues],
    ['personal', personalValues],
  ] as const) {
    const matchProvenance = and(
      eq(provenanceRows.scope, scope),
      eq(provenanceRows.propertyRef, key),
      ne(provenanceRows.origin, 'user'),
    );
    if (identity) {
      // Discard obsolete derived JSON. Keep the row's clocks and any authored correction.
      db.update(table)
        .set({
          state: 'pending',
          pendingReason: 'withdrawn',
          valueJson: null,
          computedAt: null,
          stale: false,
          baseSuppressed: false,
        })
        .where(
          and(
            eq(table.itemKind, identity.item.itemKind),
            eq(table.itemId, identity.item.itemId),
            eq(table.name, identity.name),
            exists(
              db
                .select({ version: provenanceRows.valueVersion })
                .from(provenanceRows)
                .where(
                  and(
                    matchProvenance,
                    eq(provenanceRows.slot, 'base'),
                    eq(provenanceRows.valueVersion, table.valueVersion),
                  ),
                ),
            ),
          ),
        )
        .run();
    }
    db.delete(provenanceRows).where(matchProvenance).run();
    // Detach even authored evidence: an absent definition cannot authorize its old slots.
    db.delete(supportRows)
      .where(
        and(eq(supportRows.scope, scope), eq(supportRows.propertyRef, key)),
      )
      .run();
  }
}
export interface Slot {
  state: ValueState;
  stale: boolean;
  suppressed: boolean;
  computedAt: number | null;
  details?: OriginDetails;
  authoring?: UserDetails;
  support: Support[];
}
export interface Snapshot {
  version: number;
  sequence: number | null;
  base: Slot;
  correction?: Slot;
}
export function pending(
  reason: 'never-computed' | 'withdrawn',
  support: Support[] = [],
): Slot {
  return {
    state: { state: 'pending', pendingReason: reason },
    stale: false,
    suppressed: false,
    computedAt: null,
    support,
  };
}

function slotData(
  db: ReadDatabase,
  addr: Address,
  version: number,
  slot: SlotName,
) {
  const identity = and(
    eq(provenanceRows.scope, addr.def.scope),
    eq(provenanceRows.propertyRef, addr.key),
    eq(provenanceRows.valueVersion, version),
    eq(provenanceRows.slot, slot),
  );
  const row = db.select().from(provenanceRows).where(identity).get();
  if (!row || row.origin !== (slot === 'correction' ? 'user' : addr.def.origin))
    return { support: [] };
  const support = db
    .select({
      materialRef: supportRows.materialRef,
      role: supportRows.role,
      observedVersion: supportRows.observedVersion,
      contentVersion: supportRows.contentVersion,
      accessEpoch: supportRows.accessEpoch,
    })
    .from(supportRows)
    .where(
      and(
        eq(supportRows.scope, addr.def.scope),
        eq(supportRows.propertyRef, addr.key),
        eq(supportRows.valueVersion, version),
        eq(supportRows.slot, slot),
      ),
    )
    .all();
  return {
    ...(row.details !== null && support.length === row.supportCount
      ? { details: row.details as OriginDetails }
      : {}),
    support,
  };
}

function prepareSlotHeader(
  db: ReadDatabase,
  table: typeof sharedValues | typeof personalValues,
) {
  return db
    .select({
      version: table.valueVersion,
      corrected: sql<number>`${table === personalValues ? sql`${personalValues.userSetAt} IS NOT NULL` : sql`0`}`,
    })
    .from(table)
    .where(
      and(
        eq(table.itemKind, placeholder('itemKind')),
        eq(table.itemId, placeholder('itemId')),
        eq(table.name, placeholder('name')),
      ),
    )
    .prepare();
}
const slotHeaders = new WeakMap<
  ReadDatabase,
  Partial<Record<Address['def']['scope'], ReturnType<typeof prepareSlotHeader>>>
>();

// Test support before fetching JSON content. The effective correction can
// remain visible if it is independently supported.
export function canReadSlotMaterial(
  db: ReadDatabase,
  addr: Address,
  baseOnly: boolean,
  ignoreSourceGate: boolean,
): SlotName | 'missing' | undefined {
  const { def, item } = addr;
  let headers = slotHeaders.get(db);
  if (!headers) {
    headers = {};
    slotHeaders.set(db, headers);
  }
  const header = (headers[def.scope] ??= prepareSlotHeader(
    db,
    def.scope === 'shared' ? sharedValues : personalValues,
  ));
  const row = header.get({
    itemKind: item.itemKind,
    itemId: item.itemId,
    name: def.name,
  });
  if (!row) return 'missing';
  const slot = !baseOnly && row.corrected ? 'correction' : 'base';
  const support = db
    .select()
    .from(supportRows)
    .where(
      and(
        eq(supportRows.scope, def.scope),
        eq(supportRows.propertyRef, addr.key),
        eq(supportRows.valueVersion, row.version),
        eq(supportRows.slot, slot),
        ne(supportRows.role, 'withdrawn-hint'),
      ),
    )
    .all();
  return support.every((edge) =>
    isAccessible(
      db,
      edge,
      slot === 'base' && def.origin !== 'user',
      ignoreSourceGate,
    ),
  )
    ? slot
    : undefined;
}

/** Inspect ordering without loading an old value or its provenance. */
export function computationSequence(
  db: ReadDatabase,
  addr: Address,
): number | null {
  const { def, item } = addr;
  const table = def.scope === 'shared' ? sharedValues : personalValues;
  return (
    db
      .select({ sequence: table.computationSeq })
      .from(table)
      .where(
        and(
          eq(table.itemKind, item.itemKind),
          eq(table.itemId, item.itemId),
          eq(table.name, def.name),
        ),
      )
      .get()?.sequence ?? null
  );
}

export function load(
  db: ReadDatabase,
  addr: Address,
  only?: SlotName,
): Snapshot {
  const { def, item } = addr;
  const table = def.scope === 'shared' ? sharedValues : personalValues;
  const selected =
    table === personalValues
      ? getTableColumns(personalValues)
      : getTableColumns(sharedValues);
  const row = db
    .select({
      ...selected,
      valueJson: only === 'correction' ? sql`NULL` : table.valueJson,
      ...(table === personalValues && only === 'base'
        ? {
            userValueJson: sql`NULL`,
            userSetAt: sql`NULL`,
            userNote: sql`NULL`,
          }
        : {}),
    })
    .from(table)
    .where(
      and(
        eq(table.itemKind, item.itemKind),
        eq(table.itemId, item.itemId),
        eq(table.name, def.name),
      ),
    )
    .get();
  if (!row)
    return { version: 0, sequence: null, base: pending('never-computed') };
  const base: Slot =
    only === 'correction'
      ? pending('never-computed')
      : {
          state:
            row.state === 'pending'
              ? { state: 'pending', pendingReason: row.pendingReason! }
              : row.state === 'empty'
                ? { state: 'empty' }
                : { state: 'set', value: row.valueJson as PropertyPayload },
          stale: row.stale,
          suppressed: row.baseSuppressed,
          computedAt: row.computedAt,
          ...slotData(db, addr, row.valueVersion, 'base'),
        };
  return {
    version: row.valueVersion,
    sequence: row.computationSeq,
    base,
    ...('userSetAt' in row && row.userSetAt !== null
      ? {
          correction: {
            state:
              def.kind === 'labels' &&
              Array.isArray(row.userValueJson) &&
              row.userValueJson.length === 0
                ? { state: 'empty' }
                : { state: 'set', value: row.userValueJson as PropertyPayload },
            stale: false,
            suppressed: 'userSuppressed' in row && row.userSuppressed,
            computedAt: null,
            authoring: {
              setAt: row.userSetAt as number,
              ...(typeof row.userNote === 'string'
                ? { note: row.userNote }
                : {}),
            },
            ...slotData(db, addr, row.valueVersion, 'correction'),
          },
        }
      : {}),
  };
}

export function save(
  db: WriteDatabase,
  addr: Address,
  snapshot: Snapshot,
  contentVersion: number,
): void {
  const { base, correction, sequence, version } = snapshot;
  const state = base.state;
  const identity = {
    itemKind: addr.item.itemKind,
    itemId: addr.item.itemId,
    name: addr.def.name,
  };
  const values = {
    ...identity,
    state: state.state,
    pendingReason: state.state === 'pending' ? state.pendingReason : null,
    valueJson: state.state === 'set' ? state.value : null,
    stale: base.stale,
    valueVersion: version,
    computedAt: base.computedAt,
    computationSeq: sequence,
    baseSuppressed: base.suppressed,
  };
  if (addr.def.scope === 'personal') {
    const t = personalValues;
    const user = correction?.authoring;
    const personal = {
      ...values,
      userValueJson:
        correction?.state.state === 'set'
          ? correction.state.value
          : correction?.state.state === 'empty' && addr.def.kind === 'labels'
            ? []
            : null,
      userSetAt: user?.setAt ?? null,
      userNote: user?.note ?? null,
      userSuppressed: correction?.suppressed ?? false,
    };
    db.insert(t)
      .values(personal)
      .onConflictDoUpdate({
        target: [t.itemKind, t.itemId, t.name],
        set: personal,
      })
      .run();
  } else {
    const t = sharedValues;
    db.insert(t)
      .values(values)
      .onConflictDoUpdate({
        target: [t.itemKind, t.itemId, t.name],
        set: values,
      })
      .run();
  }
  const key = {
    scope: addr.def.scope,
    propertyRef: addr.key,
    valueVersion: version,
  };
  db.delete(provenanceRows)
    .where(
      and(
        eq(provenanceRows.scope, key.scope),
        eq(provenanceRows.propertyRef, key.propertyRef),
      ),
    )
    .run();
  const storeSlot = (slot: SlotName, value: Slot) => {
    if (!value.support.length) return;
    db.insert(provenanceRows)
      .values({
        ...key,
        slot,
        origin: slot === 'correction' ? 'user' : addr.def.origin,
        details: value.details ?? null,
        computedAt: value.computedAt,
        supportCount: value.support.length,
      })
      .run();
    // Bound parameters even when a computation consumed many inputs.
    for (let i = 0; i < value.support.length; i += 100)
      db.insert(supportRows)
        .values(
          value.support
            .slice(i, i + 100)
            .map((edge) => ({ ...key, slot, ...edge })),
        )
        .run();
  };
  storeSlot('base', base);
  if (correction) storeSlot('correction', correction);
  putMaterial(db, {
    ...propertyClock(db, addr.key),
    currentVersion: version,
    contentVersion,
  });
}

export function reverse(
  db: ReadDatabase,
  ref: string,
  role: 'direct' | 'live' | 'all' | 'direct-or-recovery',
) {
  const isDirect = eq(supportRows.role, 'direct');
  return db
    .select({
      propertyRef: supportRows.propertyRef,
      slot: supportRows.slot,
      role: supportRows.role,
    })
    .from(supportRows)
    .where(
      and(
        eq(supportRows.materialRef, ref),
        role === 'direct'
          ? isDirect
          : role === 'direct-or-recovery'
            ? or(
                isDirect,
                and(
                  eq(supportRows.role, 'withdrawn-hint'),
                  sql`${supportRows.contentVersion} IS NOT NULL`,
                ),
              )
            : role === 'live'
              ? ne(supportRows.role, 'withdrawn-hint')
              : undefined,
      ),
    )
    .groupBy(supportRows.propertyRef, supportRows.slot, supportRows.role)
    .all();
}

export function sameSlot(
  left: Slot | undefined,
  right: Slot | undefined,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  const identity = (slot: Slot) =>
    JSON.stringify([
      slot.state,
      slot.stale,
      slot.suppressed,
      slot.computedAt,
      slot.details,
      slot.authoring,
      slot.support
        .map((e) =>
          JSON.stringify([
            e.materialRef,
            e.role,
            e.observedVersion,
            e.contentVersion,
            e.accessEpoch,
          ]),
        )
        .sort(),
    ]);
  return identity(left) === identity(right);
}

export function assertAcyclic(
  db: ReadDatabase,
  key: string,
  support: readonly Support[],
): void {
  const checked = new Set<string>();
  const stack = support
    .filter((edge) => edge.role === 'direct' && edge.contentVersion !== null)
    .map((edge) => edge.materialRef);
  while (stack.length) {
    const input = stack.pop()!;
    if (input === key) throw new Error('Property dependency cycle');
    if (checked.has(input)) continue;
    checked.add(input);
    const next = db
      .select({ ref: supportRows.materialRef })
      .from(supportRows)
      .where(
        and(
          eq(supportRows.propertyRef, input),
          eq(supportRows.role, 'direct'),
          sql`${supportRows.contentVersion} IS NOT NULL`,
        ),
      )
      .groupBy(supportRows.materialRef)
      .all();
    for (const { ref } of next) stack.push(ref);
  }
}

/** Compare what a computation can consume, excluding timing, notes, stale, and exact row versions. */
export function effectiveIdentity(snapshot: Snapshot): string {
  const slot = snapshot.correction ?? snapshot.base;
  if (slot.suppressed) return JSON.stringify(pending('withdrawn').state);
  if (slot.state.state === 'pending') return JSON.stringify(slot.state);
  // An authored slot continues to refer to the same logical targets across edits.
  const authored =
    snapshot.correction !== undefined ||
    (slot.details !== undefined && 'setAt' in slot.details);
  const lineage = new Set(
    slot.support.map((edge) =>
      JSON.stringify(
        authored
          ? [edge.materialRef]
          : edge.role === 'direct'
            ? [
                edge.materialRef,
                edge.role,
                edge.contentVersion ?? edge.observedVersion,
                edge.accessEpoch,
              ]
            : [edge.materialRef, edge.role, edge.accessEpoch],
      ),
    ),
  );
  return JSON.stringify([slot.state, [...lineage].sort()]);
}
