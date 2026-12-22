import { z } from 'zod';

const component = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
const propertyName = z.string().regex(/^[a-z][A-Za-z0-9_-]{0,63}$/);
export const itemIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const itemRefSchema = z.strictObject({
  itemKind: component,
  itemId: itemIdSchema,
});
export type ItemRef = Readonly<z.infer<typeof itemRefSchema>>;
export const scopeSchema = z.enum(['shared', 'personal']);
export const originSchema = z.enum(['source', 'rule', 'model', 'user']);

export function propertyJobType(itemKind: string, name: string): string {
  if (
    !component.safeParse(itemKind).success ||
    !propertyName.safeParse(name).success
  )
    throw new TypeError('Invalid property identity');
  const type = `property.${itemKind}.${name}`;
  if (type.length > 64) throw new TypeError('Invalid property identity');
  return type;
}

export function propertyKey(item: ItemRef, name: string): string {
  propertyJobType(item.itemKind, name);
  if (!itemRefSchema.safeParse(item).success)
    throw new TypeError('Invalid property identity');
  const key = `property:${item.itemKind}:${item.itemId}:${name}`;
  if (key.length > 192) throw new TypeError('Invalid property identity');
  return key;
}

const common = z.strictObject({
  itemKind: component,
  name: propertyName,
  origin: originSchema,
  scope: scopeSchema,
  correctable: z.boolean().default(false),
  staleUsableForViewOps: z.boolean().optional(),
  viewOperations: z.literal(false).optional(),
});
const distinct = <T>(values: readonly T[]): boolean =>
  new Set(values).size === values.length;
const options = z.array(z.string().min(1)).min(1).refine(distinct);
const groupRanges = z
  .array(
    z.strictObject({
      id: component,
      label: z.string().trim().min(1).max(128),
      lower: z.number().nullable(),
      upper: z.number().nullable(),
    }),
  )
  .min(1)
  .refine(
    (ranges) =>
      distinct(ranges.map(({ id }) => id)) &&
      ranges.every(
        ({ lower, upper }, i) =>
          (i === 0
            ? lower === null
            : lower !== null && lower === ranges[i - 1]?.upper) &&
          (i === ranges.length - 1 ? upper === null : upper !== null) &&
          (lower === null || upper === null || lower < upper),
      ),
  )
  .readonly();
const definitionSchema = z.discriminatedUnion('kind', [
  common.extend({ kind: z.literal('choice'), choices: options.readonly() }),
  common.extend({ kind: z.literal('labels'), labels: options.readonly() }),
  common.extend({
    kind: z.literal('reference'),
    targetKind: component,
    multiple: z.boolean().default(false),
  }),
  common.extend({ kind: z.literal('flag') }),
  common.extend({ kind: z.literal('date') }),
  common.extend({
    kind: z.literal('number'),
    groupRanges: groupRanges.optional(),
  }),
  common.extend({
    kind: z.literal('text'),
    textProjection: z.enum(['validated-markdown', 'none']).optional(),
  }),
  common.extend({
    kind: z.literal('structured'),
    schema: z.custom<z.ZodType<Record<string, unknown>>>(
      (value) => value instanceof z.ZodType,
    ),
  }),
]);

export type PropertyDefinitionInput = z.input<typeof definitionSchema>;
export type PropertyDefinition = Readonly<
  z.output<typeof definitionSchema> & {
    staleUsableForViewOps: boolean;
  }
>;

/** Normalize an owner's definition without registering computers or a writer. */
export function normalizePropertyDefinition(
  input: PropertyDefinitionInput,
): PropertyDefinition {
  const parsed = definitionSchema.safeParse(input);
  if (!parsed.success) throw new TypeError('Invalid property definition');
  return Object.freeze({
    ...parsed.data,
    staleUsableForViewOps:
      parsed.data.staleUsableForViewOps ?? parsed.data.kind !== 'text',
  });
}
export type PropertyPayload =
  | string
  | boolean
  | number
  | ItemRef
  | readonly string[]
  | readonly ItemRef[]
  | Record<string, unknown>;

export type PublishedValue =
  { state: 'empty' } | { state: 'set'; value: PropertyPayload };
export type ValueState =
  | PublishedValue
  | {
      state: 'pending';
      pendingReason: 'never-computed' | 'withdrawn';
    };

export function valueSchema(
  def: PropertyDefinition,
): z.ZodType<PropertyPayload> {
  switch (def.kind) {
    case 'choice':
      return z.enum(def.choices);
    case 'labels':
      return z.array(z.enum(def.labels)).min(1).refine(distinct);
    case 'flag':
      return z.boolean();
    case 'reference': {
      const ref = itemRefSchema.refine(
        ({ itemKind }) => itemKind === def.targetKind,
      );
      return def.multiple
        ? z
            .array(ref)
            .min(1)
            .refine((refs) => distinct(refs.map(({ itemId }) => itemId)))
        : ref;
    }
    case 'date':
      return z
        .number()
        .int()
        .min(-8_640_000_000_000_000)
        .max(8_640_000_000_000_000);
    case 'number':
      return z.number();
    case 'text':
      return z.string();
    case 'structured':
      return def.schema;
  }
}

export function validateValue(
  def: PropertyDefinition,
  input: unknown,
): PublishedValue {
  const result = z
    .discriminatedUnion('state', [
      z.strictObject({ state: z.literal('empty') }),
      z.strictObject({ state: z.literal('set'), value: valueSchema(def) }),
    ])
    .safeParse(input);
  if (!result.success) throw new TypeError('Invalid property value');
  return result.data;
}

export function referenceTargets(
  def: PropertyDefinition,
  value: ValueState,
): readonly ItemRef[] {
  if (def.kind !== 'reference' || value.state !== 'set') return [];
  // All persisted values have passed the kind-specific schema.
  return def.multiple
    ? (value.value as readonly ItemRef[])
    : [value.value as ItemRef];
}

export type Operation = 'filter' | 'sort' | 'group' | 'search';
export interface Operations {
  filter: false | 'value' | 'range' | 'item';
  sort: false | 'value' | 'declaration-order';
  group: false | 'value' | 'each-label' | 'item' | 'period' | 'range';
  search: false | 'text' | 'item-name';
}
const modes: Record<PropertyDefinition['kind'], Readonly<Operations>> = {
  choice: Object.freeze({
    filter: 'value',
    sort: 'declaration-order',
    group: 'value',
    search: false,
  }),
  labels: Object.freeze({
    filter: 'value',
    sort: false,
    group: 'each-label',
    search: false,
  }),
  flag: Object.freeze({
    filter: 'value',
    sort: 'value',
    group: 'value',
    search: false,
  }),
  reference: Object.freeze({
    filter: 'item',
    sort: false,
    group: 'item',
    search: 'item-name',
  }),
  date: Object.freeze({
    filter: 'range',
    sort: 'value',
    group: 'period',
    search: false,
  }),
  number: Object.freeze({
    filter: 'range',
    sort: 'value',
    group: 'range',
    search: false,
  }),
  structured: Object.freeze({
    filter: false,
    sort: false,
    group: false,
    search: false,
  }),
  text: Object.freeze({
    filter: false,
    sort: false,
    group: false,
    search: 'text',
  }),
};
export function operationsFor(def: PropertyDefinition): Readonly<Operations> {
  return modes[def.viewOperations === false ? 'structured' : def.kind];
}
export function usableFor(
  value: ValueState & { stale: boolean },
  def: PropertyDefinition,
  op: Operation,
): boolean {
  return (
    !!operationsFor(def)[op] &&
    value.state !== 'pending' &&
    (op === 'search' || !value.stale || def.staleUsableForViewOps)
  );
}

export type GroupMembership =
  | { kind: 'empty' | 'not-yet-known' }
  | { kind: 'value'; value: string | boolean | number | ItemRef };
export function* groupMembershipSteps(
  value: ValueState & { stale: boolean },
  def: PropertyDefinition,
  buckets?: {
    period?: (value: number) => string;
    range?: (value: number) => string;
  },
): Iterable<GroupMembership> {
  const group = operationsFor(def).group;
  if (!group) return;
  if (!usableFor(value, def, 'group') || value.state === 'pending')
    yield { kind: 'not-yet-known' };
  else if (value.state === 'empty') yield { kind: 'empty' };
  else if (group === 'item') {
    for (const ref of referenceTargets(def, value))
      yield { kind: 'value', value: ref };
  } else if (group === 'each-label') {
    for (const label of value.value as string[])
      yield { kind: 'value', value: label };
  } else if (group === 'period' || group === 'range') {
    const bucket = buckets?.[group];
    if (!bucket) throw new TypeError('Expected a grouping bucket function');
    yield { kind: 'value', value: bucket(value.value as number) };
  } else yield { kind: 'value', value: value.value as string | boolean };
}

export function groupMemberships(
  ...args: Parameters<typeof groupMembershipSteps>
) {
  return [...groupMembershipSteps(...args)];
}

export const externalRefSchema = z.string().refine((ref) => {
  const colon = ref.indexOf(':');
  return (
    colon > 0 &&
    colon < ref.length - 1 &&
    !ref.startsWith('property:') &&
    ![...ref].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
  );
});
export function externalRef(ref: unknown): string {
  if (!externalRefSchema.safeParse(ref).success)
    throw new TypeError('Invalid material reference');
  return ref as string;
}

export class Definitions {
  readonly #kinds = new Map<string, (item: ItemRef) => string>();
  readonly #definitions = new Map<string, PropertyDefinition>();
  #sealed = false;
  seal(): void {
    this.#sealed = true;
  }
  assertOpen(): void {
    if (this.#sealed) throw new Error('Property registration is closed');
  }
  registerItemKind(
    kind: string,
    visibilityRef: (item: ItemRef) => string,
  ): void {
    this.assertOpen();
    if (
      !component.safeParse(kind).success ||
      this.#kinds.has(kind) ||
      typeof visibilityRef !== 'function'
    )
      throw new TypeError('Invalid or duplicate item kind');
    this.#kinds.set(kind, visibilityRef);
  }
  requireKind(kind: string): void {
    if (!this.#kinds.has(kind)) throw new TypeError('Unknown item kind');
  }
  visibilityRef(item: ItemRef): string {
    this.requireKind(item.itemKind);
    if (!itemRefSchema.safeParse(item).success)
      throw new TypeError('Invalid item identity');
    return externalRef(
      this.#kinds.get(item.itemKind)!(
        Object.freeze({
          itemKind: item.itemKind,
          itemId: item.itemId,
        }),
      ),
    );
  }
  define(input: PropertyDefinitionInput): PropertyDefinition {
    this.assertOpen();
    const def = normalizePropertyDefinition(input);
    this.requireKind(def.itemKind);
    if (def.kind === 'reference') this.requireKind(def.targetKind);
    const type = propertyJobType(def.itemKind, def.name);
    if (
      this.#definitions.has(type) ||
      (def.kind === 'structured' &&
        (def.origin !== 'model' || def.correctable)) ||
      (def.correctable &&
        (def.scope !== 'personal' || def.origin === 'user')) ||
      (def.kind === 'text' && def.staleUsableForViewOps === true)
    )
      throw new TypeError('Invalid or duplicate property definition');
    this.#definitions.set(type, def);
    return def;
  }
  get(itemKind: string, name: string): PropertyDefinition {
    const def = this.find(itemKind, name);
    if (!def) throw new TypeError('Unknown property definition');
    return def;
  }
  find(itemKind: string, name: string): PropertyDefinition | undefined {
    return this.#definitions.get(propertyJobType(itemKind, name));
  }
}
