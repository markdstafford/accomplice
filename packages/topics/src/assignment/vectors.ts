import { createHash } from 'node:crypto';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import type {
  CurrentInput,
  EmbeddingInputProvider,
  Embeddings,
} from '@accomplice/embeddings';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { embeddingMaterial, type TopicCatalog } from '../catalog.js';
import { binding, permit } from '../mappings.js';
import { topicEmbeddingVersions as versions } from '../schema/topics.js';
import { captureConversation, rowProof } from './rows.js';

type Kind = 'unit' | 'topic';
type Mode = (typeof versions.$inferSelect)['mode'];
const prefix = 'topics-row:';
const ref = (address: string) => ({
  kind: 'unit' as const,
  id: prefix + address,
});
const addressOf = (id: string) =>
  id.startsWith(prefix) ? id.slice(prefix.length) : undefined;
const changes = {
  upsert: 'personal-topic-input.upsert',
  remove: 'personal-topic-input.remove',
};

function evidence(support: readonly MaterialEvidence[]) {
  return support.map((m) => {
    const first = m.materialRef.indexOf(':');
    return {
      kind: m.materialRef.slice(0, first),
      id: m.materialRef.slice(first + 1),
      version: m.observedVersion,
      accessEpoch: m.accessEpoch,
    };
  });
}
export type Ranking = {
  scores: Map<string, number>;
  support: MaterialEvidence[];
};
export class TopicVectors {
  constructor(
    private embeddings: Embeddings,
    private properties: Properties,
    private viewer: string,
    private catalog: TopicCatalog,
  ) {}

  #saved(
    db: ReadDatabase,
    kind: Kind,
    id: string,
    position = Number.MAX_SAFE_INTEGER,
  ) {
    return db
      .select()
      .from(versions)
      .where(
        and(
          eq(versions.kind, kind),
          eq(versions.id, id),
          lte(versions.position, position),
        ),
      )
      .orderBy(desc(versions.position))
      .limit(1)
      .get();
  }

  #page(
    db: ReadDatabase,
    kind: Kind,
    position: number,
    after: string | null,
    limit: number,
  ) {
    const rows = db.all<{ id: string; version: number }>(sql`
      SELECT v.id AS id, v.position AS version FROM ${versions} v
      WHERE v.kind = ${kind} AND v.id > ${after ?? ''} AND v.position <= ${position} AND NOT v.removed
        AND NOT EXISTS (SELECT 1 FROM ${versions} n WHERE n.kind = v.kind AND n.id = v.id
          AND n.position > v.position AND n.position <= ${position})
      ORDER BY v.id LIMIT ${limit + 1}`);
    const inputs = rows.slice(0, limit).map((r) => ({ ...r, kind }));
    return { inputs, next: rows.length > limit ? inputs.at(-1)!.id : null };
  }

  #read(db: ReadDatabase, kind: Kind, id: string): CurrentInput {
    const saved = this.#saved(db, kind, id);
    if (!saved || saved.removed) return { status: 'removed' };
    if (kind === 'topic') {
      const topic = this.catalog.find(db, this.viewer, id);
      if (!topic || topic.mergedInto) return { status: 'removed' };
      const support = permit(db, this.properties, [embeddingMaterial(id)]);
      if (!support) return { status: 'denied' };
      return {
        status: 'permitted',
        version: saved.position,
        support: evidence(support),
        fields: {
          kind: 'topic',
          name: topic.name,
          description: topic.description,
        },
      };
    }
    const address = addressOf(id);
    const capture = address && this.#rowInput(db, address);
    if (
      !capture ||
      (saved.fingerprint !== null && capture.fingerprint !== saved.fingerprint)
    )
      return { status: 'denied' };
    return {
      status: 'permitted',
      version: saved.position,
      support: evidence(capture.support),
      fields: capture.fields,
    };
  }

  #rowInput(db: ReadDatabase, address: string) {
    const live = binding(db);
    const proof = live && rowProof(db, this.properties, live, address);
    if (!proof) return;
    const captured = captureConversation(
      db,
      this.properties,
      proof.topology,
      proof.messages,
      'vector',
    );
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          'unit:v2',
          proof.row.born,
          proof.messages.map(({ id }) => id),
          captured.text,
          captured.coverage,
          captured.missing,
          captured.support.map(
            ({
              materialRef,
              observedVersion,
              accessEpoch,
              visibilityEpoch,
            }) => [
              materialRef,
              materialRef.startsWith('source-message:')
                ? null
                : observedVersion,
              accessEpoch,
              visibilityEpoch,
            ],
          ),
        ]),
      )
      .digest('hex');
    return { ...captured, fingerprint };
  }

  register(unit: EmbeddingInputProvider) {
    this.embeddings.inputs.register({
      kind: 'topic',
      changes,
      versionAt: (db, id, position) => {
        const row = this.#saved(db, 'topic', id, position);
        return row && !row.removed ? row.position : null;
      },
      page: (db, position, cursor, limit) =>
        this.#page(db, 'topic', position, cursor, limit),
      read: (db, id) => this.#read(db, 'topic', id),
    });
    this.embeddings.inputs.register({
      ...unit,
      page: (db, position, cursor, limit) => {
        const a = unit.page(db, position, cursor, limit);
        if ('unavailable' in a) return a;
        const b = this.#page(db, 'unit', position, cursor, limit);
        const combined = [...a.inputs, ...b.inputs].sort((a, b) =>
          a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
        );
        const inputs = combined.slice(0, limit);
        return {
          inputs,
          next:
            a.next || b.next || combined.length > limit
              ? inputs.at(-1)!.id
              : null,
        };
      },
      versionAt: (db, id, position) => {
        if (!addressOf(id)) return unit.versionAt(db, id, position);
        const row = this.#saved(db, 'unit', id, position);
        return row && !row.removed ? row.position : null;
      },
      read: (db, id) =>
        addressOf(id) ? this.#read(db, 'unit', id) : unit.read(db, id),
    });
  }

  #write(
    tx: DatabaseTransaction,
    kind: Kind,
    id: string,
    mode: Mode | 'remove',
    fingerprint: string | null = null,
  ) {
    const removed = mode === 'remove';
    const position = this.embeddings.changed(
      tx,
      { kind, id },
      removed ? 'remove' : 'upsert',
      removed ? 'refresh' : mode,
    );
    tx.db
      .insert(versions)
      .values({
        kind,
        id,
        position,
        removed,
        fingerprint,
        mode: removed ? 'refresh' : mode,
      })
      .run();
  }

  topicChanged(tx: DatabaseTransaction, id: string, mode: Mode | 'remove') {
    this.#write(tx, 'topic', id, mode);
  }

  rowChanged(
    tx: DatabaseTransaction,
    address: string,
    removed: boolean,
    seed = false,
  ) {
    const { id } = ref(address);
    const current = this.#saved(tx.db, 'unit', id);
    if (seed && current && !current.removed && current.fingerprint !== null)
      return;
    if (removed && (!current || current.removed)) return;
    const fingerprint = removed
      ? null
      : (this.#rowInput(tx.db, address)?.fingerprint ?? null);
    if (
      current &&
      !current.removed &&
      !removed &&
      current.fingerprint === fingerprint
    )
      return;
    this.#write(tx, 'unit', id, removed ? 'remove' : 'reconsider', fingerprint);
  }

  reconsiderOnPublication(db: ReadDatabase, input: { kind: Kind; id: string }) {
    if (input.kind === 'unit') return addressOf(input.id);
    return this.#saved(db, 'topic', input.id)?.mode !== 'keep-assignments'
      ? 'scan'
      : undefined;
  }

  rank(
    db: ReadDatabase,
    address: string,
    ids: readonly string[],
  ): Ranking | undefined {
    const target = ref(address);
    const result = this.embeddings.completeScores(
      db,
      target,
      ids.map((id) => ({ kind: 'topic', id })),
    );
    if (!result) return;
    const support: MaterialEvidence[] = [];
    for (const input of [
      target,
      ...ids.map((id) => ({ kind: 'topic' as const, id })),
    ]) {
      const current = this.#read(db, input.kind, input.id);
      if (current.status !== 'permitted') return;
      // Embed-only clocks change on rename; no historical permission was
      // withdrawn by a rename or by the retirement of a roster candidate.
      for (const edge of current.support)
        if (edge.kind !== 'personal-topic-input')
          support.push({
            materialRef: edge.kind + ':' + edge.id,
            observedVersion: edge.version,
            accessEpoch: edge.accessEpoch,
          });
    }
    return { scores: result, support };
  }
}
