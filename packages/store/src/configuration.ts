import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isPrivateSecretRef } from './secrets.js';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
  ReadDatabase,
} from './database.js';
import { configRecords } from './schema/core.js';

export const secretRef = z.strictObject({
  secretRef: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
    .refine((name) => !isPrivateSecretRef(name)),
});
export type SecretRef = z.infer<typeof secretRef>;

const json = z.json();
type Json = z.infer<typeof json>;

export class NamespaceRegistry {
  readonly #schemas = new Map<
    string,
    { schema: z.ZodType; onlyKey?: string }
  >();
  readonly #keys = new Map<string, Map<string, z.ZodType>>();
  registerKey(namespace: string, key: string, schema: z.ZodType): void {
    if (!this.#schemas.has(namespace) || this.#keys.get(namespace)?.has(key))
      throw new Error('Invalid configuration key registration');
    const keys = this.#keys.get(namespace) ?? new Map<string, z.ZodType>();
    keys.set(key, schema);
    this.#keys.set(namespace, keys);
  }
  forKey(namespace: string, key: string): z.ZodType | undefined {
    return (
      this.#keys.get(namespace)?.get(key) ??
      (this.allowsKey(namespace, key) ? this.get(namespace) : undefined)
    );
  }
  register(namespace: string, schema: z.ZodType, onlyKey?: string): void {
    if (this.#schemas.has(namespace))
      throw new Error('Duplicate configuration namespace');
    this.#schemas.set(
      namespace,
      onlyKey === undefined ? { schema } : { schema, onlyKey },
    );
  }
  get(namespace: string): z.ZodType | undefined {
    return this.#schemas.get(namespace)?.schema;
  }
  allowsKey(namespace: string, key: string): boolean {
    const entry = this.#schemas.get(namespace);
    return (
      entry !== undefined &&
      (entry.onlyKey === undefined || entry.onlyKey === key)
    );
  }
}

export interface ConfigRecord {
  namespace: string;
  key: string;
  value: Json;
  revision: number;
  updatedAtMs: number;
}

export type ConfigResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'unknown_namespace' | 'invalid_config' };

function toRecord(row: typeof configRecords.$inferSelect): ConfigRecord {
  return {
    namespace: row.namespace,
    key: row.key,
    value: json.parse(JSON.parse(row.valueJson)),
    revision: row.revision,
    updatedAtMs: row.updatedAtMs,
  };
}

export function readConfiguration(
  db: ReadDatabase,
  namespace: string,
  key: string,
): ConfigRecord | undefined {
  const row = db
    .select()
    .from(configRecords)
    .where(
      and(eq(configRecords.namespace, namespace), eq(configRecords.key, key)),
    )
    .get();
  return row && toRecord(row);
}

export class ConfigurationStore {
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly registry: NamespaceRegistry,
  ) {}

  get(
    db: ReadDatabase,
    namespace: string,
    key: string,
  ): ConfigRecord | undefined {
    return readConfiguration(db, namespace, key);
  }

  list(namespace: string): ConfigResult<ConfigRecord[]> {
    if (!this.registry.get(namespace))
      return { ok: false, code: 'unknown_namespace' };
    const records = this.database.read((db) =>
      db
        .select()
        .from(configRecords)
        .where(eq(configRecords.namespace, namespace))
        .orderBy(configRecords.key)
        .all()
        .map(toRecord),
    );
    return { ok: true, value: records };
  }

  put(
    namespace: string,
    key: string,
    value: unknown,
    updatedAtMs: number,
  ): ConfigResult<ConfigRecord> {
    return this.database.transaction((tx) =>
      this.putInTransaction(tx, namespace, key, value, updatedAtMs),
    );
  }

  putInTransaction(
    tx: DatabaseTransaction,
    namespace: string,
    key: string,
    value: unknown,
    updatedAtMs: number,
  ): ConfigResult<ConfigRecord> {
    const db = this.database.requireTransaction(tx);
    const schema = this.registry.get(namespace);
    if (!schema) return { ok: false, code: 'unknown_namespace' };
    const keySchema = this.registry.forKey(namespace, key);
    if (!keySchema) return { ok: false, code: 'invalid_config' };
    const parsed = keySchema.safeParse(value);
    if (!parsed.success) return { ok: false, code: 'invalid_config' };
    const validated = json.safeParse(parsed.data);
    if (!validated.success) return { ok: false, code: 'invalid_config' };
    const valueJson = JSON.stringify(validated.data);
    const record = toRecord(
      db
        .insert(configRecords)
        .values({ namespace, key, valueJson, revision: 1, updatedAtMs })
        .onConflictDoUpdate({
          target: [configRecords.namespace, configRecords.key],
          set: {
            valueJson,
            updatedAtMs,
            revision: sql`${configRecords.revision} + 1`,
          },
        })
        .returning()
        .get(),
    );
    return { ok: true, value: record };
  }
}
