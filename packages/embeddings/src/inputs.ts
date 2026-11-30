import type { ApplicationDatabase, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import { embeddingKinds } from './schema/embeddings.js';
import type { TopicFields, UnitFields } from './recipes.js';

export const inputKind = z.enum(embeddingKinds);
export type InputKind = z.infer<typeof inputKind>;
export const inputId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
export const inputRef = z.strictObject({ kind: inputKind, id: inputId });
export type InputRef = z.infer<typeof inputRef>;
export const inputIdentity = inputRef.extend({
  version: z.int().nonnegative(),
});
export type InputIdentity = z.infer<typeof inputIdentity>;
export type MaterialEvidence = {
  kind: string;
  id: string;
  version: number;
  accessEpoch: number;
};
export type CurrentInput =
  | { status: 'denied' | 'removed' }
  | {
      status: 'permitted';
      version: number;
      support: readonly MaterialEvidence[];
      fields: UnitFields | TopicFields;
    };
export interface EmbeddingInputProvider {
  kind: InputKind;
  changes: { upsert: string; remove: string };
  page(
    db: ReadDatabase,
    position: number,
    cursor: string | null,
    limit: number,
  ):
    | { inputs: readonly InputIdentity[]; next: string | null }
    | { unavailable: true };
  versionAt(
    db: ReadDatabase,
    id: string,
    position: number,
  ): number | null | 'unavailable';
  read(db: ReadDatabase, id: string): CurrentInput;
}

export class Inputs {
  readonly #providers = new Map<InputKind, EmbeddingInputProvider>();
  readonly #changes = new Map<string, { kind: InputKind; remove: boolean }>();
  #sealed = false;
  constructor(private readonly database: ApplicationDatabase) {}
  register(provider: EmbeddingInputProvider): void {
    if (this.#sealed || this.#providers.has(inputKind.parse(provider.kind)))
      throw new Error('Embedding provider registration is closed or duplicate');
    const { upsert, remove } = provider.changes;
    if (
      upsert === remove ||
      this.#changes.has(upsert) ||
      this.#changes.has(remove)
    )
      throw new Error('Duplicate embedding change kind');
    this.database.changeLog.registerKind(upsert, {
      mode: ['refresh', 'keep-assignments', 'reconsider'],
    });
    this.database.changeLog.registerKind(remove, {});
    this.#changes.set(upsert, { kind: provider.kind, remove: false });
    this.#changes.set(remove, { kind: provider.kind, remove: true });
    this.#providers.set(provider.kind, provider);
  }
  seal(): void {
    this.#sealed = true;
  }
  forKind(kind: InputKind) {
    return this.#providers.get(kind);
  }
  change(kind: string) {
    return this.#changes.get(kind);
  }
  read(db: ReadDatabase, ref: InputRef): CurrentInput {
    const current = this.#providers.get(ref.kind)?.read(db, ref.id) ?? {
      status: 'removed' as const,
    };
    if (
      current.status === 'permitted' &&
      (current.fields.kind !== ref.kind ||
        !Number.isSafeInteger(current.version) ||
        current.version < 0)
    )
      throw new Error('Invalid embedding provider result');
    return current;
  }
}
