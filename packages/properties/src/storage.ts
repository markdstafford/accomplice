import { isAccessible } from './evidence.js';
import {
  decodeReadJson,
  type ReadDatabase,
  type WriteDatabase,
} from '@accomplice/store';
import {
  and,
  eq,
  exists,
  getTableColumns,
  inArray,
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

export function slotProvenance(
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
  if (row?.origin === (slot === 'correction' ? 'user' : addr.def.origin))
    return row;
}

function slotSupport(
  db: ReadDatabase,
  addr: Address,
  version: number,
  slot: SlotName,
) {
  return db
    .select()
    .from(supportRows)
    .where(
      and(
        eq(supportRows.scope, addr.def.scope),
        eq(supportRows.propertyRef, addr.key),
        eq(supportRows.valueVersion, version),
        eq(supportRows.slot, slot),
        ne(supportRows.role, 'withdrawn-hint'),
      ),
    );
}

export function slotSupportPage(
  db: ReadDatabase,
  addr: Address,
  version: number,
  slot: SlotName,
  after?: Support,
) {
  const {
    scope,
    propertyRef,
    valueVersion,
    materialRef,
    role,
    observedVersion,
    accessEpoch,
  } = supportRows;
  return db
    .select()
    .from(supportRows)
    .where(
      and(
        eq(scope, addr.def.scope),
        eq(propertyRef, addr.key),
        eq(valueVersion, version),
        eq(supportRows.slot, slot),
        after &&
          sql`(${materialRef}, ${role}, ${observedVersion}, ${accessEpoch}) >
      (${after.materialRef}, ${after.role}, ${after.observedVersion}, ${after.accessEpoch})`,
      ),
    )
    .orderBy(materialRef, role, observedVersion, accessEpoch)
    .limit(32)
    .all();
}

function slotData(
  db: ReadDatabase,
  addr: Address,
  version: number,
  slot: SlotName,
) {
  const row = slotProvenance(db, addr, version, slot);
  if (!row) return { support: [] };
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
  return dataFromRows(row, support);
}

function dataFromRows(
  row: typeof provenanceRows.$inferSelect,
  support: Support[],
) {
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
export function slotHeader(db: ReadDatabase, addr: Address) {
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
  return header.get({
    itemKind: item.itemKind,
    itemId: item.itemId,
    name: def.name,
  });
}

/** A bounded header-only probe; a present slot stays on the stepped reader. */
export function missingViewSlots(
  db: ReadDatabase,
  addresses: readonly Address[],
) {
  const keys = addresses.map(({ key, item, def }) => [
    key,
    item.itemKind,
    item.itemId,
    def.name,
    def.scope,
  ]);
  return db
    .all<{ key: string }>(
      sql`
    WITH requested AS (
      SELECT json_extract(value,'$[0]') AS key,
        json_extract(value,'$[1]') AS kind, json_extract(value,'$[2]') AS id,
        json_extract(value,'$[3]') AS name, json_extract(value,'$[4]') AS scope
      FROM json_each(${JSON.stringify(keys)})
    )
    SELECT key FROM requested
    WHERE CASE WHEN scope = 'shared' THEN NOT EXISTS (
      SELECT 1 FROM ${sharedValues}
      WHERE item_kind = requested.kind AND item_id = requested.id AND name = requested.name
    ) ELSE NOT EXISTS (
      SELECT 1 FROM ${personalValues}
      WHERE item_kind = requested.kind AND item_id = requested.id AND name = requested.name
    ) END
  `,
    )
    .map(({ key }) => key);
}

export function canReadSlotMaterial(
  db: ReadDatabase,
  addr: Address,
  baseOnly: boolean,
  ignoreSourceGate: boolean,
): SlotName | 'missing' | undefined {
  const row = slotHeader(db, addr);
  if (!row) return 'missing';
  const slot = !baseOnly && row.corrected ? 'correction' : 'base';
  const support = slotSupport(db, addr, row.version, slot).all();
  return support.every((edge) =>
    isAccessible(
      db,
      edge,
      slot === 'base' && addr.def.origin !== 'user',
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
  return snapshot(
    addr,
    row,
    (slot) => slotData(db, addr, row!.valueVersion, slot),
    only,
  );
}

function snapshot(
  addr: Address,
  row:
    | typeof sharedValues.$inferSelect
    | typeof personalValues.$inferSelect
    | undefined,
  data: (slot: SlotName) => Pick<Slot, 'details' | 'support'>,
  only?: SlotName,
): Snapshot {
  const { def } = addr;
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
          ...data('base'),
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
            ...data('correction'),
          },
        }
      : {}),
  };
}

/** Read one property's slots for a set of items. Join support and provenance only at
 * the current slot version, retaining the single-slot primary-key support order. */
export function loadMany(db: ReadDatabase, addresses: readonly Address[]) {
  const result = new Map<string, Snapshot>();
  const edges = new Map<string, { base: Support[]; correction: Support[] }>();
  for (let i = 0; i < addresses.length; i += 512) {
    const chunk = addresses.slice(i, i + 512);
    const { def } = chunk[0]!;
    const table = def.scope === 'shared' ? sharedValues : personalValues;
    const rows = db
      .select()
      .from(table)
      .where(
        and(
          eq(table.itemKind, def.itemKind),
          eq(table.name, def.name),
          inArray(
            table.itemId,
            chunk.map(({ item }) => item.itemId),
          ),
        ),
      )
      .all();
    const byId = new Map(rows.map((row) => [row.itemId, row]));
    const byRef = new Map(
      chunk.map((addr) => [addr.key, byId.get(addr.item.itemId)]),
    );
    const provenance = new Map<string, typeof provenanceRows.$inferSelect>();
    const support = new Map<string, Support[]>();
    const slotKey = (ref: string, slot: SlotName) => ref + '/' + slot;
    const keys = [...byRef.keys()];
    for (const row of db
      .select()
      .from(provenanceRows)
      .where(
        and(
          eq(provenanceRows.scope, def.scope),
          inArray(provenanceRows.propertyRef, keys),
        ),
      )
      .all()) {
      if (row.valueVersion === byRef.get(row.propertyRef)?.valueVersion)
        provenance.set(slotKey(row.propertyRef, row.slot), row);
    }
    for (const row of db
      .select()
      .from(supportRows)
      .where(
        and(
          eq(supportRows.scope, def.scope),
          inArray(supportRows.propertyRef, keys),
        ),
      )
      .orderBy(
        supportRows.materialRef,
        supportRows.role,
        supportRows.observedVersion,
        supportRows.accessEpoch,
      )
      .all()) {
      const {
        propertyRef,
        slot,
        valueVersion,
        materialRef,
        role,
        observedVersion,
        accessEpoch,
        contentVersion,
      } = row;
      if (valueVersion !== byRef.get(propertyRef)?.valueVersion) continue;
      const key = slotKey(propertyRef, slot);
      const edges = support.get(key) ?? [];
      edges.push({
        materialRef,
        role,
        observedVersion,
        accessEpoch,
        contentVersion,
      });
      support.set(key, edges);
    }
    for (const addr of chunk) {
      const row = byRef.get(addr.key);
      if (!row) continue;
      edges.set(addr.key, {
        base: support.get(slotKey(addr.key, 'base')) ?? [],
        correction: support.get(slotKey(addr.key, 'correction')) ?? [],
      });
      result.set(
        addr.key,
        snapshot(addr, row, (slot) => {
          const key = slotKey(addr.key, slot);
          const provenanceRow = provenance.get(key);
          return provenanceRow?.origin ===
            (slot === 'base' ? def.origin : 'user')
            ? dataFromRows(provenanceRow, support.get(key) ?? [])
            : { support: [] };
        }),
      );
    }
  }
  return { values: result, edges };
}

export function* loadViewSlot(
  db: () => ReadDatabase,
  addr: Address,
  slot: SlotName,
): Generator<void, { state: ValueState; stale: boolean; suppressed: boolean }> {
  const { def, item } = addr;
  const table = def.scope === 'shared' ? sharedValues : personalValues;
  const correction = slot === 'correction';
  const row = db()
    .select({
      state: table.state,
      pendingReason: table.pendingReason,
      raw: sql<
        string | null
      >`${correction ? personalValues.userValueJson : table.valueJson}`,
      stale: table.stale,
      suppressed: correction
        ? personalValues.userSuppressed
        : table.baseSuppressed,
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
  // The first yield happens after the query; no statement or scope is returned.
  const stale = !correction && (row?.stale ?? false);
  const suppressed = row?.suppressed ?? false;
  if (!row || (!correction && row.state === 'pending'))
    return {
      state: {
        state: 'pending',
        pendingReason: row?.pendingReason ?? 'never-computed',
      },
      stale,
      suppressed,
    };
  if (!correction && row.state === 'empty')
    return { state: { state: 'empty' }, stale, suppressed };
  const value = (yield* decodeReadJson(row.raw!)) as PropertyPayload;
  return {
    state:
      correction &&
      def.kind === 'labels' &&
      Array.isArray(value) &&
      !value.length
        ? { state: 'empty' }
        : { state: 'set', value },
    stale,
    suppressed,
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
