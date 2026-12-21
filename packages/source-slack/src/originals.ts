import { and, eq } from 'drizzle-orm';
import {
  canReadPlace,
  compareTime,
  decodeMessage,
  originalsRequest,
  projectHealth,
  readMessageById,
  sourceMessages,
  type ExactOriginals,
  type ExactOriginalResult,
  placeAccessEvidence,
  readMessagePlace,
  readSlackSource,
  slackAccessOpen,
  slackHistoryPages,
  slackHistoryRuns,
  type CoverageLimit,
  type Original,
  type OriginalsRequest,
  type OriginalsResult,
  type RecordIdentity,
  type SourceConnector,
  type CatchUpState,
} from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import {
  historyLimits,
  threadCoverageLimit,
  type SlackBackfill,
} from './backfill.js';
import { mapMessage, slackTime } from './map/index.js';
import { anchorMappedObservation } from './map/identities.js';
import { slackId, type SlackPage, type SlackReadRequest } from './read.js';
import type { SlackBinding } from './session.js';

type MessagePage = Extract<
  SlackPage,
  { method: 'conversations.history' | 'conversations.replies' }
>;
type Traverse =
  | { kind: 'covered' }
  | { kind: 'restricted' }
  | { kind: 'retryable'; retryAt?: number };
const sourceLimit = 'Slack does not provide this history.';
type OriginalBinding = SlackBinding & {
  placeEpochs: ReadonlyMap<string, number>;
};
type Observe = (page: MessagePage, sequence: number) => void;

export class SlackConnector implements SourceConnector {
  constructor(
    private readonly scan: SlackBackfill,
    private readonly shutdown?: AbortSignal,
  ) {}
  backfill() {
    return this.scan.session.database.transaction((tx) => {
      const binding = this.scan.session.binding(tx.db);
      if (!binding) return { status: 'unavailable' } as const;
      this.scan.seed(tx, binding.record);
      return { status: 'scheduled' } as const;
    });
  }
  live() {
    return this.health()?.live ?? ({ status: 'not-started' } as const);
  }
  catchUp(): CatchUpState {
    const health = this.health();
    return {
      status: health?.accessCheckPending
        ? 'checking-access'
        : health?.live.status === 'behind'
          ? 'recovering'
          : 'idle',
    };
  }
  health() {
    return this.scan.session.database.readCommitted((db) => {
      const record = readSlackSource(db);
      return record
        ? projectHealth(record.health, this.scan.session.now())
        : null;
    });
  }
  fetchExactOriginal: ExactOriginals = async (
    { place, nativeId },
    stillNeeded,
    work,
  ) => {
    const database = this.scan.session.database;
    const prefix = place.identifier + '/';
    const timestamp = nativeId.slice(prefix.length);
    const result = (
      status: 'deleted' | 'not_visible' | 'unavailable',
    ): OriginalsResult => ({
      status: 'partial',
      originals: [{ status, id: nativeId }],
      limits: [],
    });
    if (
      !nativeId.startsWith(prefix) ||
      !slackId.safeParse(place.identifier).success ||
      !/^(?:0|[1-9]\d{0,12})\.\d{1,12}$/.test(timestamp)
    )
      return result('unavailable');
    const prepared = database.readCommitted((db) => {
      const active = this.scan.session.binding(db);
      if (!active || active.record.id !== place.sourceId || !stillNeeded(db))
        return;
      const access = placeAccessEvidence(
        db,
        place,
        active.record.identity.slackUserId,
      );
      if (access?.visible === false) return { denied: true } as const;
      if (!slackAccessOpen(db, place.sourceId, this.scan.session.now()))
        return { held: true } as const;
      if (!access) return;
      const stored = db
        .select()
        .from(sourceMessages)
        .where(
          and(
            eq(sourceMessages.sourceId, place.sourceId),
            eq(sourceMessages.identifier, nativeId),
          ),
        )
        .get();
      // An imported reply may project before the backfill reads its root.
      // Let the admitted thread traversal finish rather than querying the
      // same missing root through the background exact-recovery path.
      if (
        !stored &&
        db
          .select({ id: slackHistoryPages.id })
          .from(slackHistoryRuns)
          .innerJoin(
            slackHistoryPages,
            and(
              eq(slackHistoryPages.runId, slackHistoryRuns.id),
              eq(slackHistoryPages.phase, 'thread'),
              eq(slackHistoryPages.place, place.identifier),
              eq(slackHistoryPages.window, 0),
              eq(slackHistoryPages.root, timestamp),
            ),
          )
          .where(
            and(
              eq(slackHistoryRuns.sourceId, place.sourceId),
              eq(slackHistoryPages.state, 'pending'),
            ),
          )
          .get()
      )
        return { pendingImport: true } as const;
      return {
        binding: {
          ...active,
          placeEpochs: new Map([[place.identifier, access.epoch]]),
        },
        stored,
      };
    });
    if (!prepared) return result('unavailable');
    if ('denied' in prepared) return result('not_visible');
    if ('held' in prepared) return { status: 'held' };
    if ('pendingImport' in prepared) return { status: 'retryable' };
    if (prepared.stored?.sourceVersion.kind === 'deleted')
      return result('deleted');
    const { binding } = prepared;
    let candidateId: string | undefined;
    let admittedOriginal: string | undefined;
    const parent = prepared.stored?.parentId?.slice(prefix.length);
    const fetched = await this.#traverse(
      binding,
      place,
      parent
        ? {
            method: 'conversations.replies',
            channel: place.identifier,
            ts: parent,
            at: timestamp,
            cursor: '',
          }
        : {
            method: 'conversations.history',
            channel: place.identifier,
            oldest: timestamp,
            latest: timestamp,
            cursor: '',
          },
      (page, sequence) => {
        const written = this.#write(
          binding,
          place,
          page,
          sequence,
          (value) => value === timestamp,
          undefined,
          stillNeeded,
        );
        for (const id of written.ids.keys()) candidateId = id;
        admittedOriginal = written.admittedOriginal ?? admittedOriginal;
      },
      stillNeeded,
      work,
    );
    return database.readCommitted((db): ExactOriginalResult => {
      if (
        placeAccessEvidence(db, place, binding.record.identity.slackUserId)
          ?.visible === false
      )
        return result('not_visible');
      const current = this.scan.session.binding(db);
      if (
        current?.record.id === place.sourceId &&
        current.slot === binding.slot &&
        current.record.identity.slackUserId ===
          binding.record.identity.slackUserId &&
        (!slackAccessOpen(db, place.sourceId, this.scan.session.now()) ||
          current.accessGeneration !== binding.accessGeneration)
      )
        return { status: 'held' };
      if (!this.#access(db, binding, place)) return result('unavailable');
      if (fetched.kind === 'retryable') return retryable(fetched);
      if (!candidateId) return result('unavailable');
      const winner = db
        .select()
        .from(sourceMessages)
        .where(
          and(
            eq(sourceMessages.sourceId, place.sourceId),
            eq(sourceMessages.id, candidateId),
          ),
        )
        .get();
      if (winner?.sourceVersion.kind === 'deleted') return result('deleted');
      if (
        !winner ||
        winner.id !== admittedOriginal ||
        winner.deleted ||
        winner.originalMissing
      )
        return result('unavailable');
      return {
        status: 'complete',
        originals: [{ status: 'recovered', message: decodeMessage(winner)! }],
        limits: [],
      };
    });
  };

  async fetchOriginals(input: OriginalsRequest): Promise<OriginalsResult> {
    const request = originalsRequest.parse(input);
    const db = this.scan.session.database;
    const binding = db.readCommitted((db): OriginalBinding | null => {
      const active = this.scan.session.binding(db);
      if (
        !active ||
        !slackAccessOpen(db, active.record.id, this.scan.session.now())
      )
        return null;
      const placeEpochs = new Map<string, number>();
      const places =
        'messageIds' in request
          ? request.messageIds.map((id) =>
              readMessagePlace(db, active.record.id, id),
            )
          : [request.place];
      for (const place of places) {
        if (!place || place.sourceId !== active.record.id) continue;
        const access = placeAccessEvidence(
          db,
          place,
          active.record.identity.slackUserId,
        );
        if (access?.visible) placeEpochs.set(place.identifier, access.epoch);
      }
      return { ...active, placeEpochs };
    });
    if ('messageIds' in request) {
      const ids = [...new Set(request.messageIds)];
      if (!binding)
        return {
          status: 'partial',
          originals: ids.map((id) => ({ status: 'unavailable', id })),
          limits: [],
        };
      const recovered = new Map<string, RecordIdentity>();
      const checked = new Map<string, RecordIdentity>();
      for (const id of ids) {
        const record = db.readCommitted((db) => {
          const place = readMessagePlace(db, binding.record.id, id);
          return place && this.#access(db, binding, place)
            ? readMessageById(db, binding.record.id, id)
            : undefined;
        });
        if (
          !record ||
          !db.readCommitted((db) => this.#access(db, binding, record.place))
        )
          continue;
        if (record.deleted) {
          checked.set(id, record.place);
          continue;
        }
        const parent = record.parent?.identifier.slice(
          record.place.identifier.length + 1,
        );
        const start = record.timestamp;
        let found = false;
        const result = await this.#traverse(
          binding,
          record.place,
          parent
            ? {
                method: 'conversations.replies',
                channel: record.place.identifier,
                ts: parent,
                cursor: '',
              }
            : {
                method: 'conversations.history',
                channel: record.place.identifier,
                oldest: start,
                latest: start,
                cursor: '',
              },
          (page, sequence) => {
            const written = this.#write(
              binding,
              record.place,
              page,
              sequence,
              (ts) => !!parent || ts === start,
            );
            if (written.ids.has(id)) found = true;
          },
        );
        if (result.kind === 'retryable') return retryable(result);
        if (found) recovered.set(id, record.place);
        if (result.kind === 'covered') checked.set(id, record.place);
      }
      return db.readCommitted((db): OriginalsResult => {
        const originals = ids.map((id): Original => {
          const place = recovered.get(id) ?? checked.get(id);
          if (!place || !this.#access(db, binding, place))
            return { status: 'unavailable', id };
          const winner = readMessageById(db, binding.record.id, id);
          if (!winner) return { status: 'unavailable', id };
          if (winner.deleted) return { status: 'deleted', id };
          return recovered.has(id)
            ? { status: 'recovered', message: winner }
            : { status: 'unavailable', id };
        });
        return {
          status: originals.every((o) => o.status === 'recovered')
            ? 'complete'
            : 'partial',
          originals,
          limits: [],
        };
      });
    }

    if (!slackId.safeParse(request.place.identifier).success)
      throw new TypeError('Invalid Slack place');
    const { place, from, to } = request;
    const lower = slackTime(from);
    const upper = slackTime(to);
    const period = { from, to };
    if (!binding || !db.readCommitted((db) => this.#access(db, binding, place)))
      return {
        status: 'partial',
        originals: [],
        limits: [{ period, description: sourceLimit }],
      };

    const originals = new Set<string>();
    const threads = new Set<string>();
    const limits: CoverageLimit[] = [];
    const within = (ts: string) =>
      compareTime(ts, lower) >= 0 && compareTime(ts, upper) < 0;
    const result = await this.#traverse(
      binding,
      place,
      {
        method: 'conversations.history',
        channel: place.identifier,
        oldest: lower,
        latest: upper,
        cursor: '',
      },
      (page, sequence) => {
        const { ids } = this.#write(
          binding,
          place,
          page,
          sequence,
          within,
          (root) => threads.add(root),
        );
        for (const [id, ts] of ids) if (within(ts)) originals.add(id);
      },
    );
    if (result.kind === 'retryable') return retryable(result);
    if (result.kind === 'restricted')
      limits.push({ period, description: sourceLimit });
    let threadRestricted = false;
    for (const root of threads) {
      let rootSeen = false;
      const result = await this.#traverse(
        binding,
        place,
        {
          method: 'conversations.replies',
          channel: place.identifier,
          ts: root,
          cursor: '',
        },
        (page, sequence) => {
          const { ids } = this.#write(binding, place, page, sequence);
          for (const [id, ts] of ids) {
            if (ts === root) rootSeen = true;
            if (within(ts)) originals.add(id);
          }
        },
      );
      if (result.kind === 'retryable') return retryable(result);
      if (result.kind === 'restricted' || !rootSeen) threadRestricted = true;
    }
    if (threadRestricted)
      limits.push(threadCoverageLimit('source-restriction'));
    return db.readCommitted((db): OriginalsResult => {
      if (!this.#access(db, binding, place))
        return {
          status: 'partial',
          originals: [],
          limits: [{ period, description: sourceLimit }],
        };
      for (const limit of historyLimits(
        db,
        binding.record.id,
        from,
        to,
        place.identifier,
        threads,
      )) {
        if (
          !limits.some(
            (existing) => JSON.stringify(existing) === JSON.stringify(limit),
          )
        )
          limits.push(limit);
      }
      return {
        status: limits.length ? 'partial' : 'complete',
        limits,
        originals: [...originals].map((id): Original => {
          const winner = readMessageById(db, binding.record.id, id);
          return !winner
            ? { status: 'unavailable', id }
            : winner.deleted
              ? { status: 'deleted', id }
              : { status: 'recovered', message: winner };
        }),
      };
    });
  }
  #access(db: ReadDatabase, binding: OriginalBinding, place: RecordIdentity) {
    return (
      place.sourceId === binding.record.id &&
      this.scan.session.contentCurrent(db, binding) &&
      canReadPlace(db, place, binding.record.identity.slackUserId) &&
      binding.placeEpochs.get(place.identifier) ===
        placeAccessEvidence(db, place, binding.record.identity.slackUserId)
          ?.epoch
    );
  }
  #write(
    binding: OriginalBinding,
    place: RecordIdentity,
    page: MessagePage,
    sequence: number,
    filter: (ts: string) => boolean = () => true,
    onThread?: (root: string) => void,
    stillNeeded?: (db: ReadDatabase) => boolean,
  ) {
    const ctx = {
      sourceId: place.sourceId,
      identity: binding.record.identity,
      sequence,
    };
    return this.scan.session.database.transaction((tx) => {
      const written: { ids: Map<string, string>; admittedOriginal?: string } = {
        ids: new Map(),
      };
      const bots = new Set<string>();
      if (
        !this.#access(tx.db, binding, place) ||
        (stillNeeded && !stillNeeded(tx.db))
      )
        return written;
      this.scan.records.markOriginalsFetch(tx);
      for (const raw of page.rows) {
        const mapped = mapMessage(ctx, place.identifier, raw);
        if (!filter(mapped.timestamp)) continue;
        anchorMappedObservation(
          this.scan.records,
          tx,
          mapped,
          this.scan.session.now(),
          ctx.identity.slackUserId,
        );
        if (mapped.kind === 'activity')
          this.scan.records.activity(
            tx,
            mapped.activity,
            this.scan.session.now(),
            ctx.identity.slackUserId,
          );
        else {
          const row = this.scan.records.message(
            tx,
            mapped.message,
            this.scan.session.now(),
            ctx.identity.slackUserId,
            true,
            stillNeeded
              ? (id) => {
                  written.admittedOriginal = id;
                }
              : undefined,
          );
          written.ids.set(row.id, mapped.timestamp);
          if (mapped.thread) onThread?.(mapped.thread);
          if (mapped.bot) bots.add(mapped.bot);
        }
      }
      this.scan.enrichBots(tx, binding.record, bots);
      return written;
    });
  }
  async #traverse(
    binding: OriginalBinding,
    place: RecordIdentity,
    request: Extract<
      SlackReadRequest,
      { method: 'conversations.history' | 'conversations.replies' }
    >,
    observe: Observe,
    stillNeeded?: (db: ReadDatabase) => boolean,
    work?: Parameters<ExactOriginals>[2],
  ): Promise<Traverse> {
    let limited = false;
    let reset = false;
    const seen = new Set<string>();
    const deadline = AbortSignal.timeout(5 * 60_000);
    const stop = AbortSignal.any([
      deadline,
      ...(this.shutdown ? [this.shutdown] : []),
      ...(work ? [work.signal] : []),
    ]);
    try {
      for (;;) {
        const result = await this.scan.session.read(
          (key, fn) =>
            work
              ? work.call(key, (signal) => fn(AbortSignal.any([signal, stop])))
              : this.scan.jobs.callDestination(key, stop, fn),
          binding,
          request,
          (db) =>
            this.#access(db, binding, place) && (stillNeeded?.(db) ?? true),
        );
        if (result.kind === 'blocked') return { kind: 'restricted' };
        if (result.kind === 'wait')
          return { kind: 'retryable', retryAt: result.until };
        const { outcome, sequence } = result;
        if (outcome.kind === 'restricted') {
          if (outcome.placeUnavailable)
            this.scan.session.database.transaction((tx) => {
              if (this.#access(tx.db, binding, place))
                this.scan.records.access(
                  tx,
                  {
                    place,
                    viewer: binding.record.identity.slackUserId,
                    visible: false,
                    sourceVersion: { kind: 'snapshot', sequence },
                  },
                  this.scan.session.now(),
                );
            });
          return { kind: 'restricted' };
        }
        if (outcome.kind === 'invalid-cursor' && request.cursor && !reset) {
          request = { ...request, cursor: '' };
          seen.clear();
          reset = true;
          continue;
        }
        if (outcome.kind !== 'page' || outcome.page.method !== request.method)
          return { kind: 'retryable' };
        const page = outcome.page;
        const root =
          request.method === 'conversations.replies' ? request.ts : undefined;
        if (
          root &&
          page.rows.some((m) => {
            const raw = m.message ?? m.previous_message ?? m;
            return (m.deleted_ts ?? raw.ts) !== root && raw.thread_ts !== root;
          })
        )
          return { kind: 'retryable' };
        limited ||= page.limited;
        observe(page, sequence);
        if (!page.cursor) return { kind: limited ? 'restricted' : 'covered' };
        if (seen.has(page.cursor)) return { kind: 'retryable' };
        seen.add(page.cursor);
        request = { ...request, cursor: page.cursor };
      }
    } catch {
      return { kind: 'retryable' };
    }
  }
}
function retryable(
  result: Extract<Traverse, { kind: 'retryable' }>,
): OriginalsResult {
  return {
    status: 'retryable',
    ...(result.retryAt !== undefined ? { retryAt: result.retryAt } : {}),
  };
}
