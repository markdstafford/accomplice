import { createHash, randomUUID } from 'node:crypto';
import {
  and,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';
import type { Jobs, JobContext } from '@accomplice/jobs';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import {
  compareTime,
  placeAccessEvidence,
  readSlackSource,
  slackCatchUpRuns,
  slackCatchUpSteps,
  slackHistoryLimits,
  slackHistoryPages,
  slackHistoryPlaces,
  slackHistoryRuns,
  slackReconciliation as states,
  slackReconciliationPlaces as places,
  slackReconciliationUnits as units,
  slackReconciliationCursors as cursors,
  sourcePlaceAccess,
  sourcePlaces,
  knownPlaceTypeWhere,
  type SourceRecord,
} from '@accomplice/sources';
import {
  reconciliationStatus,
  unitVisibility,
} from './reconciliation-status.js';
import { getLive, placeOrder } from '../live/state.js';
import type { SlackIntake } from '../live/intake.js';
import { mapMessage, slackTime } from '../map/index.js';
import {
  anchorMappedObservation,
  pageBodyIdentities,
} from '../map/identities.js';
import {
  memberTypes,
  positiveSlackRead,
  type SlackMemberType,
  type ContentReadRequest,
} from '../read.js';
import { retryFloor } from '../pacing.js';
import { transientSlackDelayMs, type SlackBinding } from '../session.js';

const hour = 3_600_000;
const day = 24 * hour;
const windowMs = 6 * hour;
const overlap = 120_000;
const lookback = 7 * day;
const batch = 100;
const minWindow = 300_000;
const targetAt = (now: number) => Math.max(0, now - overlap);
const advanceDue = (due: number, now: number, interval: number) =>
  due + (1 + Math.floor((now - due) / interval)) * interval;

const jobType = 'slack.reconcile';
const methods = {
  discovery: 'users.conversations',
  history: 'conversations.history',
  replies: 'conversations.replies',
} as const;
type Pump = keyof typeof methods;
type Lane = 'tick' | Pump;
const floors = {
  discovery: 'discoveryFloor',
  history: 'historyFloor',
  replies: 'repliesFloor',
} as const;
type State = typeof states.$inferSelect;
type Unit = typeof units.$inferSelect;
type Place = typeof places.$inferSelect;
type Period = { from: number; to: number };
type Setter = Partial<typeof units.$inferInsert>;
const deepLanes = ['edits', 'replies'] as const;
const readState = (db: ReadDatabase, id: string) =>
  db.select().from(states).where(eq(states.sourceId, id)).get();
const unitKey = (id: string) => eq(units.id, id);
const placeKey = (id: string, place: string) =>
  and(eq(places.sourceId, id), eq(places.place, place));
const forLane = (id: string, lane: Unit['lane']) =>
  and(eq(units.sourceId, id), eq(units.lane, lane));
const unfinished = ne(units.state, 'checked');
const openRetry = (now: number) =>
  and(lte(units.due, now), inArray(units.state, ['pending', 'limited']));
const overlapWith = (range: Period) =>
  and(lt(units.from, range.to), gt(units.to, range.from));
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const set = (tx: DatabaseTransaction, id: string, patch: Partial<State>) =>
  tx.db
    .update(states)
    .set(patch)
    .where(eq(states.sourceId, id))
    .returning()
    .get()!;
const update = (tx: DatabaseTransaction, unit: Unit, patch: Setter) => {
  tx.db.update(units).set(patch).where(unitKey(unit.id)).run();
};
const add = (
  tx: DatabaseTransaction,
  values: Omit<typeof units.$inferInsert, 'id'>,
) => {
  tx.db
    .insert(units)
    .values({ ...values, id: randomUUID() })
    .onConflictDoNothing()
    .run();
};
const resetSlice: Setter = { sliceAttempts: 0, deadline: 0, owner: null };
const resetCursor: Setter = {
  cursor: '',
  observed: null,
  rootSeen: false,
  limited: false,
};
const currentPlace = (
  db: ReadDatabase,
  id: string,
  place: string,
  viewer: string,
) => placeAccessEvidence(db, { sourceId: id, identifier: place }, viewer);
const readImport = (db: ReadDatabase, id: string) =>
  db
    .select()
    .from(slackHistoryRuns)
    .where(eq(slackHistoryRuns.sourceId, id))
    .get();

function importProof(
  db: ReadDatabase,
  s: State,
  place: string,
  epoch: number,
  target: number,
) {
  const run = readImport(db, s.sourceId);
  if (
    run?.phase !== 'done' ||
    placeOrder(db, s.sourceId, place)?.initialExcluded
  )
    return;
  const prior = db
    .select()
    .from(slackHistoryPlaces)
    .where(
      and(
        eq(slackHistoryPlaces.runId, run.id),
        eq(slackHistoryPlaces.place, place),
      ),
    )
    .get();
  const through = Math.min(run.to, target);
  if (
    !prior?.contiguous ||
    prior.state !== 'covered' ||
    prior.oldest >= through
  )
    return;
  if (
    db
      .select({ id: slackHistoryLimits.pageId })
      .from(slackHistoryLimits)
      .where(
        and(
          eq(slackHistoryLimits.runId, run.id),
          or(
            eq(slackHistoryLimits.place, place),
            sql`${slackHistoryLimits.place} IS NULL`,
          ),
          lt(slackHistoryLimits.from, through),
          gt(slackHistoryLimits.to, prior.oldest),
        ),
      )
      .get()
  )
    return;
  const pages = db
    .select()
    .from(slackHistoryPages)
    .where(
      and(
        eq(slackHistoryPages.runId, run.id),
        eq(slackHistoryPages.place, place),
        eq(slackHistoryPages.phase, 'history'),
        gte(slackHistoryPages.window, prior.oldest),
      ),
    )
    .orderBy(slackHistoryPages.window)
    .all();
  let frontier = prior.oldest;
  for (const page of pages) {
    const proof = page.historyProof;
    if (
      page.state !== 'covered' ||
      page.limited ||
      page.cursor ||
      !proof ||
      proof.binding !== s.binding ||
      proof.epoch !== epoch ||
      proof.from !== frontier ||
      proof.from !== page.window ||
      proof.to <= frontier ||
      proof.to > run.to
    )
      return;
    frontier = proof.to;
    // Import's windows are half open. The recent overlap rereads the seam,
    // including the endpoint when the requested target sits inside a proof.
    if (frontier >= through) return { floor: prior.oldest, frontier: through };
  }
}

export function subtractSlackPeriods(
  period: Period,
  covered: Period[],
): Period[] {
  const result: Period[] = [];
  let from = period.from;
  for (const span of [...covered].sort((a, b) => a.from - b.from)) {
    if (span.to <= from || span.from >= period.to) continue;
    if (span.from > from) result.push({ from, to: span.from });
    from = Math.max(from, span.to);
  }
  if (from < period.to) result.push({ from, to: period.to });
  return result;
}

/** Existing enrollment query; visibility and type are independent fences. */
export function eligibleReconciliationPlaces(
  db: ReadDatabase,
  id: string,
  viewer: string,
  after: string,
  limit: number,
) {
  return db
    .select({
      place: sourcePlaceAccess.place,
      epoch: sourcePlaceAccess.epoch,
      type: sourcePlaces.type,
    })
    .from(sourcePlaceAccess)
    .innerJoin(
      sourcePlaces,
      and(
        eq(sourcePlaces.sourceId, sourcePlaceAccess.sourceId),
        eq(sourcePlaces.identifier, sourcePlaceAccess.place),
      ),
    )
    .where(
      and(
        eq(sourcePlaceAccess.sourceId, id),
        eq(sourcePlaceAccess.viewer, viewer),
        eq(sourcePlaceAccess.visible, true),
        eq(sourcePlaces.removed, false),
        knownPlaceTypeWhere(),
        gt(sourcePlaceAccess.place, after),
      ),
    )
    .orderBy(sourcePlaceAccess.place)
    .limit(limit)
    .all();
}

export class SlackReconciliation {
  readonly session;
  readonly records;
  constructor(
    readonly intake: SlackIntake,
    readonly jobs: Jobs,
    readonly importantPlaces: (
      db: ReadDatabase,
      viewer: string,
    ) => readonly string[],
    readonly now = intake.session.now,
  ) {
    this.session = intake.session;
    this.records = intake.records;
    jobs.defineJobType({
      type: jobType,
      payload: z.strictObject({
        id: z.uuid(),
        lane: z.enum(['tick', 'discovery', 'history', 'replies']),
      }),
      keyFor: ({ id, lane }) => `${jobType}:${id}:${lane}`,
      priorityClass: 'background',
      retry: { kind: 'safe', maxAttempts: 5, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      debounceMs: 0,
      maxWaitMs: 0,
      handler: (ctx, { id, lane }) =>
        lane === 'tick' ? this.#tick(ctx, id) : this.#pump(ctx, id, lane),
      onDead: (tx, { id }) => {
        if (readState(tx.db, id))
          this.#schedule(tx, id, 'tick', this.now() + 1000);
      },
    });
    this.records.onProjectionChange((tx, change) => {
      if (change.kind === 'history-finished')
        this.wake(tx, false, undefined, true);
      else if (change.kind === 'source-gate' && !change.held)
        this.wake(tx, true);
      else if (change.kind === 'place-access')
        this.wake(tx, change.visible, change.place.identifier);
    });
    intake.recovery.onGapProgress = (tx) => this.wake(tx);
    jobs.registerRecovery((tx) => this.wake(tx));
  }

  #schedule(tx: DatabaseTransaction, id: string, lane: Lane, at = this.now()) {
    this.jobs.enqueueAfter(
      tx,
      { type: jobType, key: `${jobType}:${id}:${lane}`, payload: { id, lane } },
      Math.max(0, at - this.now()),
    );
  }

  #key(db: ReadDatabase, binding: SlackBinding) {
    return getLive(db, binding.record.id)?.binding || digest(binding.slot);
  }

  changed(
    tx: DatabaseTransaction,
    record: SourceRecord,
    kind: 'connected' | 'disconnected' | 'check',
  ) {
    if (kind === 'disconnected') {
      tx.db.delete(states).where(eq(states.sourceId, record.id)).run();
    } else if (kind === 'connected') {
      this.request(tx);
    } else {
      this.wake(tx);
    }
  }

  request(
    tx: DatabaseTransaction,
    startup = false,
  ): 'queued' | 'joined' | undefined {
    const record = readSlackSource(tx.db);
    if (record?.status !== 'connected') return;
    const id = record.id,
      now = this.now();
    const slot = this.session.slotFor(tx.db, record);
    const key =
      getLive(tx.db, id)?.binding ||
      this.intake.bindingFor(tx.db, record) ||
      (slot === null ? null : digest(slot));
    if (!key) return;
    let s = readState(tx.db, id);
    if (!s || s.binding !== key) {
      if (s) tx.db.delete(states).where(eq(states.sourceId, id)).run();
      s = tx.db
        .insert(states)
        .values({
          sourceId: id,
          binding: key,
          started: now,
          hourly: now + hour,
          daily:
            startup && readImport(tx.db, id)?.phase === 'done'
              ? now + day
              : null,
        })
        .returning()
        .get();
    }
    const result = this.#requestTarget(tx, s, targetAt(now));
    this.#schedule(tx, id, 'tick');
    return result;
  }

  #requestTarget(
    tx: DatabaseTransaction,
    s: State,
    target: number,
  ): 'queued' | 'joined' {
    if (s.target === null) {
      set(tx, s.sourceId, { target, frozen: false, recentPartial: false });
      return 'queued';
    }
    if (target <= s.target) return 'joined';
    if (!s.frozen) {
      set(tx, s.sourceId, { target });
      return 'joined';
    }
    set(tx, s.sourceId, { successor: Math.max(s.successor ?? 0, target) });
    return s.successor === null ? 'queued' : 'joined';
  }

  wake(
    tx: DatabaseTransaction,
    access = false,
    place?: string,
    importFinished = false,
  ) {
    const binding = this.session.binding(tx.db);
    if (!binding) return;
    const id = binding.record.id;
    const s = readState(tx.db, id);
    if (!s || s.binding !== this.#key(tx.db, binding)) return;
    if (access) {
      const matching = tx.db
        .select({ id: units.id })
        .from(units)
        .where(
          and(
            eq(units.sourceId, id),
            eq(units.state, 'limited'),
            gt(units.due, this.now()),
            place === undefined
              ? eq(units.lane, 'discovery')
              : and(
                  eq(units.place, place),
                  unitVisibility(binding.record.identity.slackUserId),
                ),
          ),
        )
        .limit(batch)
        .all();
      if (matching.length)
        tx.db
          .update(units)
          .set({ due: 0 })
          .where(
            inArray(
              units.id,
              matching.map((row) => row.id),
            ),
          )
          .run();
    }
    // Positive discovery can publish a place below the seek key of a seed turn.
    if (place && (s.frozen || s.recentPartial)) set(tx, id, { seedAfter: '' });
    if (
      s.daily === null &&
      readImport(tx.db, id)?.phase === 'done' &&
      (importFinished || this.#ready(tx.db, s))
    )
      set(tx, id, { daily: this.now() + day });
    this.#schedule(tx, id, 'tick');
  }

  #usable(db: ReadDatabase, binding: SlackBinding, pump?: Pump) {
    return (
      this.session.contentCurrent(db, binding) &&
      readImport(db, binding.record.id)?.phase === 'done' &&
      !db
        .select({ id: slackCatchUpRuns.id })
        .from(slackCatchUpRuns)
        .where(
          and(
            eq(slackCatchUpRuns.sourceId, binding.record.id),
            eq(slackCatchUpRuns.kind, 'gap'),
            inArray(slackCatchUpRuns.state, ['waiting', 'active']),
            // Keep the reply lane reserved for gaps. Once their history is
            // complete, scheduled history and discovery use separate methods.
            pump === 'replies'
              ? undefined
              : or(
                  eq(slackCatchUpRuns.state, 'waiting'),
                  sql`exists (
                select 1 from ${slackCatchUpSteps}
                where ${slackCatchUpSteps.runId} = ${slackCatchUpRuns.id}
                and ${slackCatchUpSteps.state} = 'pending'
                and ${slackCatchUpSteps.kind} in ('seed','history')
              )`,
                ),
          ),
        )
        .get()
    );
  }

  #ready(db: ReadDatabase, s: State, pump?: Pump) {
    const binding = this.session.binding(db);
    return binding?.record.id === s.sourceId &&
      this.#key(db, binding) === s.binding &&
      this.#usable(db, binding, pump)
      ? binding
      : undefined;
  }

  #tick(ctx: JobContext, id: string) {
    ctx.commitIfCurrent(
      {
        accessIntact: () => true,
        notSuperseded: () => true,
        inputsUnchanged: () => true,
      },
      (tx) => this.#tickInWriter(tx, id),
    );
  }

  #tickInWriter(tx: DatabaseTransaction, id: string) {
    const now = this.now();
    let s = readState(tx.db, id);
    if (!s) return;
    if (s.hourly <= now) {
      this.#requestTarget(tx, s, targetAt(now));
      s = set(tx, id, { hourly: advanceDue(s.hourly, now, hour) });
    }
    if (s.daily === null && this.#ready(tx.db, s))
      s = set(tx, id, { daily: now + day });
    if (s.daily !== null && s.daily <= now) {
      s = set(tx, id, {
        daily: advanceDue(s.daily, now, day),
        deepSuccessor: Math.max(targetAt(now), s.deepSuccessor ?? 0),
      });
    }
    const binding = this.#ready(tx.db, s);
    if (!binding) {
      this.#schedule(tx, id, 'tick', Math.min(s.hourly, s.daily ?? Infinity));
      return;
    }
    if (
      !s.frozen &&
      s.target !== null &&
      s.lastTarget !== null &&
      s.target < s.lastTarget &&
      targetAt(now) >= s.lastTarget
    )
      s = set(tx, id, { target: targetAt(now) });
    const target = s.target;
    if (
      target !== null &&
      !s.frozen &&
      targetAt(now) >= target &&
      (s.lastTarget === null || target >= s.lastTarget)
    ) {
      s = set(tx, id, {
        frozen: true,
        recentId: s.recentId + 1,
        seedAfter: '',
      });
      for (const [i, root] of memberTypes.entries()) {
        const old = tx.db
          .select()
          .from(units)
          .where(
            and(
              forLane(id, 'discovery'),
              eq(units.root, root),
              or(
                eq(units.state, 'limited'),
                and(eq(units.state, 'pending'), gt(units.due, now)),
              ),
            ),
          )
          .get();
        // A parked type keeps its own cursor and delay across successors.
        if (old) update(tx, old, { cycle: s.recentId });
        else
          add(tx, {
            sourceId: id,
            lane: 'discovery',
            root,
            from: i,
            cycle: s.recentId,
          });
      }
    }
    if (
      s.deepTarget === null &&
      s.deepSuccessor !== null &&
      targetAt(now) >= s.deepSuccessor
    )
      s = set(tx, id, {
        deepId: s.deepId + 1,
        deepTarget: s.deepSuccessor,
        deepAdmitted: now,
        deepSeedAfter: '',
        deepSuccessor: null,
      });
    const seedRecent =
      (s.frozen || (s.target === null && s.recentPartial)) &&
      s.seedAfter !== null;
    if (seedRecent) {
      s = this.#seed(tx, s, binding, 'recent');
      if (s.deepTarget !== null && s.deepSeedAfter !== null)
        this.#schedule(tx, id, 'tick');
    } else if (s.deepTarget !== null && s.deepSeedAfter !== null) {
      s = this.#seed(tx, s, binding, 'deep');
    }
    if (
      (s.frozen || (s.target === null && s.recentPartial)) &&
      s.seedAfter === null
    )
      s = this.#settleRecent(tx, s, binding, now);
    if (s.deepTarget !== null && s.deepSeedAfter === null)
      s = this.#settleDeep(tx, s);
    if (!seedRecent && s.deepTarget === null) this.#prune(tx, s, now);
    for (const method of Object.keys(methods) as Pump[]) {
      const at = this.#nextWake(tx.db, s, method, now);
      if (at !== null) this.#schedule(tx, id, method, at);
    }
    this.#schedule(
      tx,
      id,
      'tick',
      Math.min(
        s.hourly,
        s.daily ?? Infinity,
        s.target !== null && !s.frozen
          ? Math.max(now + 1, Math.max(s.target, s.lastTarget ?? 0) + overlap)
          : Infinity,
      ),
    );
  }

  #seed(
    tx: DatabaseTransaction,
    s: State,
    binding: SlackBinding,
    pass: 'recent' | 'deep',
  ) {
    const id = s.sourceId,
      viewer = binding.record.identity.slackUserId;
    const recent = pass === 'recent';
    const after = recent ? 'seedAfter' : 'deepSeedAfter';
    const limit = recent
      ? batch - memberTypes.length
      : Math.floor((batch - memberTypes.length) / 4);
    const rows = eligibleReconciliationPlaces(
      tx.db,
      id,
      viewer,
      s[after]!,
      limit,
    );
    const important = recent
      ? new Set(this.importantPlaces(tx.db, viewer))
      : undefined;
    for (const row of rows) {
      const key = placeKey(id, row.place);
      const prior = tx.db.select().from(places).where(key).get();
      if (recent && prior?.recentId === s.recentId && prior.epoch === row.epoch)
        continue;
      if (!recent && prior?.deepId === s.deepId && prior.epoch === row.epoch)
        continue;
      const target = (recent ? (s.target ?? s.lastTarget) : s.deepTarget)!;
      const same = prior?.epoch === row.epoch;
      const proof = same
        ? prior
        : importProof(tx.db, s, row.place, row.epoch, target);
      const floor = proof?.floor ?? Math.max(0, target - lookback);
      const frontier = proof?.frontier ?? floor;
      const start =
        same && prior.recentId && frontier < prior.through
          ? (prior.next ?? prior.through)
          : Math.min(target, Math.max(floor, frontier - overlap));
      const basis = {
        sourceId: id,
        place: row.place,
        epoch: row.epoch,
        floor,
        frontier,
        start,
        through: target,
      };
      if (recent) {
        const next = {
          ...basis,
          next: start,
          recentId: s.recentId,
          preferred:
            row.type === 'dm' ||
            row.type === 'group-dm' ||
            important!.has(row.place),
        };
        tx.db
          .insert(places)
          .values(next)
          .onConflictDoUpdate({
            target: [places.sourceId, places.place],
            set: next,
          })
          .run();
      } else {
        if (!same)
          tx.db
            .insert(places)
            .values(basis)
            .onConflictDoUpdate({
              target: [places.sourceId, places.place],
              set: { ...basis, recentId: 0, next: null },
            })
            .run();
        this.#deepSelections(
          tx,
          s,
          row.place,
          row.epoch,
          same ? prior : undefined,
        );
      }
    }
    if (rows.length === limit) this.#schedule(tx, id, 'tick');
    return set(tx, id, {
      [after]: rows.length === limit ? rows.at(-1)!.place : null,
    });
  }

  #deepSelections(
    tx: DatabaseTransaction,
    s: State,
    place: string,
    epoch: number,
    prior?: Place,
  ) {
    const id = s.sourceId,
      upper = s.deepTarget!,
      lower = Math.max(0, upper - lookback);
    const last = upper - windowMs;
    const first = Math.floor(lower / windowMs) * windowMs;
    const bucketCount = Math.max(1, Math.ceil((last - first) / windowMs));
    // Store an offset, not yesterday's absolute bucket. The lower edge moves
    // by a day per cycle; an absolute cursor would keep falling behind it.
    const position =
      ((prior?.bucket ?? -windowMs) + windowMs) % (bucketCount * windowMs);
    const bucket = first + position;
    const range = {
      from: Math.max(bucket, lower),
      to: Math.min(bucket + windowMs, last),
    };
    const seed = (lane: 'edits' | 'replies', span: Period, root = '') => {
      const resumable = tx.db
        .select()
        .from(units)
        .where(
          and(
            forLane(id, lane),
            eq(units.place, place),
            eq(units.epoch, epoch),
            eq(units.root, root),
            eq(units.state, 'sampled-limit'),
            ne(units.cursor, ''),
            gte(units.from, span.from),
            lte(units.to, span.to),
          ),
        )
        .orderBy(sql`${units.cycle} desc`)
        .get();
      if (resumable) {
        update(tx, resumable, {
          cycle: s.deepId,
          attempts: 0,
          due: 0,
          state: 'pending',
          reason: null,
          ...resetSlice,
        });
      } else {
        add(tx, {
          sourceId: id,
          place,
          epoch,
          lane,
          root,
          cycle: s.deepId,
          ...span,
          inclusive: lane === 'replies',
        });
      }
    };
    if (range.from < range.to) seed('edits', range);
    // Walk bounded indexed signals rather than scanning every old root:
    // place/time for recent posts and replies, thread/activity for old roots.
    const roots = tx.db.all<{ root: string }>(sql`
      WITH hinted(root) AS (
        SELECT m.timestamp
        FROM source_messages m JOIN source_message_thread t
          ON t.source_id=m.source_id AND t.identifier=m.identifier
        WHERE m.source_id=${id} AND m.place_id=${place} AND m.deleted=0
          AND m.source_time_ms>=${lower} AND m.source_time_ms<${last}
          AND (t.count>0 OR t.latest<>m.timestamp)
        UNION
        SELECT m.timestamp
        FROM source_message_thread t JOIN source_messages m
          ON m.source_id=t.source_id AND m.identifier=t.identifier
        WHERE t.source_id=${id} AND m.place_id=${place} AND m.deleted=0
          AND t.activity_ms>=${lower} AND t.activity_ms<=${upper} AND m.source_time_ms<${last}
          AND (t.count>0 OR t.latest<>m.timestamp OR t.activity_ms>m.source_time_ms)
        UNION
        SELECT p.timestamp
        FROM source_messages r JOIN source_messages p
          ON p.source_id=r.source_id AND p.identifier=r.parent_id AND p.place_id=r.place_id
        WHERE r.source_id=${id} AND r.place_id=${place} AND r.deleted=0 AND p.deleted=0
          AND r.source_time_ms>=${lower} AND r.source_time_ms<=${upper} AND p.source_time_ms<${last}
      )
      SELECT root FROM hinted ORDER BY root<=${prior?.root ?? ''},root LIMIT 2
    `);
    for (const row of roots)
      seed('replies', { from: lower, to: upper }, row.root);
    tx.db
      .update(places)
      .set({
        deepId: s.deepId,
        bucket: position,
        root: roots.at(-1)?.root ?? prior?.root ?? null,
      })
      .where(placeKey(id, place))
      .run();
  }

  #visible(db: ReadDatabase, s: State, unit: Unit) {
    const record = readSlackSource(db);
    if (!record || record.id !== s.sourceId) return false;
    if (!unit.place) return true;
    const evidence = currentPlace(
      db,
      s.sourceId,
      unit.place,
      record.identity.slackUserId,
    );
    return evidence?.visible === true && evidence.epoch === unit.epoch;
  }

  #recentPlans(db: ReadDatabase, id: string, viewer: string) {
    return db
      .select({ p: places })
      .from(places)
      .innerJoin(
        sourcePlaceAccess,
        and(
          eq(sourcePlaceAccess.sourceId, places.sourceId),
          eq(sourcePlaceAccess.place, places.place),
          eq(sourcePlaceAccess.epoch, places.epoch),
          eq(sourcePlaceAccess.viewer, viewer),
          eq(sourcePlaceAccess.visible, true),
        ),
      )
      .where(and(eq(places.sourceId, id), isNotNull(places.next)));
  }

  #activeUnits(s: State, pump: Pump) {
    switch (pump) {
      case 'discovery':
        return and(
          forLane(s.sourceId, 'discovery'),
          eq(units.cycle, s.recentId),
        );
      case 'history':
        return and(
          eq(units.sourceId, s.sourceId),
          or(
            eq(units.lane, 'recent'),
            s.deepTarget === null
              ? undefined
              : and(eq(units.lane, 'edits'), eq(units.cycle, s.deepId)),
          ),
        );
      case 'replies':
        return and(forLane(s.sourceId, 'replies'), eq(units.cycle, s.deepId));
    }
  }

  #nextWake(db: ReadDatabase, s: State, pump: Pump, now: number) {
    if (pump === 'replies' && s.deepTarget === null) return null;
    const record = readSlackSource(db);
    if (!record) return null;
    const id = s.sourceId,
      viewer = record.identity.slackUserId;
    const floor = Math.max(
      s[floors[pump]],
      retryFloor(db, record, methods[pump]),
    );
    const due = db
      .select({
        due: sql<
          number | null
        >`min(case when ${units.lane}='edits' then max(${units.due},${s.deepFloor}) else ${units.due} end)`,
      })
      .from(units)
      .where(
        and(
          this.#activeUnits(s, pump),
          inArray(units.state, ['pending', 'limited']),
          sql`(${units.place}='' OR EXISTS(SELECT 1 FROM ${sourcePlaceAccess}
          WHERE ${sourcePlaceAccess.sourceId}=${id} AND ${sourcePlaceAccess.place}=${units.place}
          AND ${sourcePlaceAccess.viewer}=${viewer} AND ${sourcePlaceAccess.visible}=1
          AND ${sourcePlaceAccess.epoch}=${units.epoch}))`,
        ),
      )
      .get()!.due;
    const planned =
      pump === 'history' && !!this.#recentPlans(db, id, viewer).get();
    if (due === null && !planned) return null;
    return Math.max(now, floor, planned ? now : due!);
  }

  #rotated(db: ReadDatabase, s: State, lane: 'edits' | 'replies', now: number) {
    if (s.deepTarget === null) return;
    const viewer = readSlackSource(db)!.identity.slackUserId;
    return db
      .select()
      .from(units)
      .where(
        and(
          forLane(s.sourceId, lane),
          eq(units.cycle, s.deepId),
          eq(units.state, 'pending'),
          lte(units.due, now),
          unitVisibility(viewer),
        ),
      )
      .orderBy(
        sql`${units.place} <= ${lane === 'edits' ? s.deepAfter : s.repliesAfter}`,
        units.place,
        units.from,
        units.root,
      )
      .get();
  }

  #pickRecent(tx: DatabaseTransaction, s: State, viewer: string, now: number) {
    const id = s.sourceId;
    const important = this.importantPlaces(tx.db, viewer);
    const preferred = sql`(p.type IN ('dm','group-dm') OR a.place IN (${
      important.length
        ? sql.join(
            important.map((i) => sql`${i}`),
            sql`,`,
          )
        : sql`NULL`
    }))`;
    const key = tx.db.get<{ place: string }>(sql`
      SELECT a.place FROM source_place_access a
      JOIN source_places p ON p.source_id=a.source_id AND p.identifier=a.place
      JOIN slack_reconciliation_place rp ON rp.source_id=a.source_id AND rp.place=a.place AND rp.epoch=a.epoch
      WHERE a.source_id=${id} AND a.viewer=${viewer} AND a.visible=1 AND p.removed=0
        AND ((rp.next_ms IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM slack_reconciliation_unit d WHERE d.source_id=a.source_id AND d.place=a.place
            AND d.epoch=a.epoch AND d.lane='edits' AND d.state='pending' AND d.observed_ms IS NOT NULL
            AND d.to_ms>rp.next_ms AND d.from_ms<min(rp.next_ms+${windowMs},rp.through_ms)
        )) OR EXISTS (
          SELECT 1 FROM slack_reconciliation_unit u WHERE
            u.source_id=a.source_id AND u.place=a.place AND u.epoch=a.epoch AND u.lane='recent'
            AND u.state IN ('pending','limited') AND u.due_ms<=${now}
        ))
      ORDER BY CASE WHEN ${preferred} THEN ${s.placeTurn < 3 ? 0 : 1} ELSE ${s.placeTurn < 3 ? 1 : 0} END,
        a.place<=CASE WHEN ${preferred} THEN ${s.preferredAfter} ELSE ${s.ordinaryAfter} END,a.place
      LIMIT 1`);
    if (!key) return;
    const p = tx.db.select().from(places).where(placeKey(id, key.place)).get()!;
    const candidates = and(
      forLane(id, 'recent'),
      eq(units.place, p.place),
      eq(units.epoch, p.epoch),
      openRetry(now),
    );
    const retry = tx.db
      .select()
      .from(units)
      .where(
        and(
          candidates,
          or(
            ne(units.state, 'pending'),
            isNotNull(units.reason),
            gt(units.failures, 0),
            gt(units.due, 0),
          ),
        ),
      )
      .orderBy(units.from)
      .get();
    const forward = tx.db
      .select()
      .from(units)
      .where(
        and(
          candidates,
          eq(units.state, 'pending'),
          isNull(units.reason),
          eq(units.failures, 0),
          eq(units.due, 0),
        ),
      )
      .orderBy(units.from)
      .get();
    if (forward) return p.retryTurn && retry ? retry : forward;
    if (p.next === null || (p.retryTurn && retry)) return retry;
    const from = p.next,
      to = Math.min(from + windowMs, p.through);
    const interval = { from, to };
    // A deep traversal that has already dispatched owns its exact interval.
    // Wait for its proof before taking the overlap; never race the same range.
    const deepBusy = tx.db
      .select({ id: units.id })
      .from(units)
      .where(
        and(
          forLane(id, 'edits'),
          eq(units.place, p.place),
          eq(units.epoch, p.epoch),
          eq(units.state, 'pending'),
          isNotNull(units.observed),
          overlapWith(interval),
        ),
      )
      .get();
    if (deepBusy) return retry;
    const deepProof = this.#proof(
      tx.db,
      s,
      p.place,
      p.epoch,
      interval,
      now - hour,
      'edits',
    );
    const spans =
      from === to ? [interval] : subtractSlackPeriods(interval, deepProof);
    for (const span of spans) {
      if (span.from === span.to && p.frontier > span.to) continue;
      add(tx, {
        sourceId: id,
        place: p.place,
        epoch: p.epoch,
        lane: 'recent',
        cycle: p.recentId,
        ...span,
        inclusive: span.to === p.through,
      });
    }
    // Keep the final, inclusive endpoint even when a half-open deep proof consumed the slice.
    if (to === p.through && from !== to && spans.at(-1)?.to !== to)
      add(tx, {
        sourceId: id,
        place: p.place,
        epoch: p.epoch,
        lane: 'recent',
        cycle: p.recentId,
        from: to,
        to,
        inclusive: true,
      });
    tx.db
      .update(places)
      .set({ next: to < p.through ? to : null })
      .where(placeKey(id, p.place))
      .run();
    return (
      tx.db
        .select()
        .from(units)
        .where(
          and(
            candidates,
            eq(units.cycle, p.recentId),
            gte(units.from, from),
            lte(units.to, to),
          ),
        )
        .orderBy(units.from)
        .get() ?? retry
    );
  }

  #proof(
    db: ReadDatabase,
    s: State,
    place: string,
    epoch: number,
    range: Period,
    earliest: number,
    lane?: 'recent' | 'edits',
  ) {
    const live = getLive(db, s.sourceId);
    return db
      .select({ from: units.from, to: units.to })
      .from(units)
      .where(
        and(
          eq(units.sourceId, s.sourceId),
          eq(units.place, place),
          eq(units.epoch, epoch),
          eq(units.access, live?.accessGeneration ?? 0),
          eq(units.membership, live?.membershipFence ?? 0),
          lane
            ? eq(units.lane, lane)
            : inArray(units.lane, ['recent', 'edits']),
          eq(units.state, 'checked'),
          gte(units.observed, earliest),
          overlapWith(range),
        ),
      )
      .orderBy(units.from)
      .all();
  }

  #prepareEdits(tx: DatabaseTransaction, s: State, u: Unit) {
    if (u.observed !== null) return u;
    const id = s.sourceId;
    const uncovered = subtractSlackPeriods(
      u,
      this.#proof(tx.db, s, u.place, u.epoch, u, s.deepAdmitted! - hour),
    );
    if (!uncovered.length) {
      update(tx, u, { state: 'checked', reason: null, ...resetSlice });
      return;
    }
    const p = tx.db.select().from(places).where(placeKey(id, u.place)).get();
    const pending = tx.db
      .select({ from: units.from, to: units.to })
      .from(units)
      .where(
        and(
          forLane(id, 'recent'),
          eq(units.place, u.place),
          eq(units.epoch, u.epoch),
          unfinished,
          overlapWith(u),
        ),
      )
      .all();
    // Seeded recent ranges are reservations, even before individual windows exist.
    if (p?.next != null && p.epoch === u.epoch)
      pending.push({ from: p.next, to: p.through });
    const safe = uncovered.flatMap((span) =>
      subtractSlackPeriods(span, pending),
    );
    if (safe.length === 1 && safe[0]!.from === u.from && safe[0]!.to === u.to)
      return u;
    update(tx, u, {
      state: 'sampled-limit',
      reason: 'shared-history',
      ...resetSlice,
    });
    for (const span of safe)
      add(tx, {
        sourceId: id,
        lane: 'edits',
        place: u.place,
        epoch: u.epoch,
        cycle: u.cycle,
        ...span,
      });
    return;
  }

  #select(
    tx: DatabaseTransaction,
    s: State,
    binding: SlackBinding,
    pump: Pump,
    now: number,
  ) {
    if (pump === 'discovery')
      return tx.db
        .select()
        .from(units)
        .where(and(this.#activeUnits(s, pump), openRetry(now)))
        .orderBy(sql`${units.from}<${s.discoveryTurn}`, units.from)
        .get();
    if (pump === 'replies') return this.#rotated(tx.db, s, 'replies', now);
    const deep =
      now >= s.deepFloor ? this.#rotated(tx.db, s, 'edits', now) : undefined;
    if (deep && s.historyTurn === 4) return this.#prepareEdits(tx, s, deep);
    return (
      this.#pickRecent(tx, s, binding.record.identity.slackUserId, now) ??
      (deep && this.#prepareEdits(tx, s, deep))
    );
  }

  async #pump(ctx: JobContext, id: string, pump: Pump) {
    // A claim that lost its basis or only scheduled a future turn still
    // needs a Jobs disposition. Returning void without publishing is a failure.
    const finish = () => {
      ctx.commitIfCurrent(
        {
          accessIntact: () => true,
          notSuperseded: () => true,
          inputsUnchanged: () => true,
        },
        () => {},
      );
    };
    const now = this.now();
    const loaded = ctx.read((db) => {
      const s = readState(db, id);
      const binding = s && this.#ready(db, s, pump);
      return s && binding ? { s, binding } : null;
    });
    if (!loaded) return finish();
    const { s, binding } = loaded;
    let selected: Unit | undefined;
    this.session.database.transaction((tx) => {
      if (!this.jobs.ownsAttempt(tx, ctx.job) || !this.#ready(tx.db, s, pump))
        return;
      const latest = readState(tx.db, id);
      if (!latest || latest.binding !== s.binding) return;
      const floor = Math.max(
        latest[floors[pump]],
        retryFloor(tx.db, binding.record, methods[pump]),
      );
      if (floor > now) {
        this.#schedule(tx, id, pump, floor);
        return;
      }
      selected = this.#select(tx, latest, binding, pump, now);
      if (!selected) {
        const due = this.#nextWake(tx.db, latest, pump, now);
        if (due !== null)
          this.#schedule(tx, id, pump, Math.max(now + 1000, due));
        // Selection may have consumed existing proof or split a deep bucket.
        this.#settlePlans(tx, latest, binding, now);
      }
    });
    if (!selected) return finish();
    const u = selected;
    const owner = ctx.job.attemptId;
    const current = (db: ReadDatabase) =>
      db.select().from(units).where(unitKey(u.id)).get();
    const valid = (db: ReadDatabase) => {
      const latest = readState(db, id);
      const unit = current(db);
      return (
        !!latest &&
        latest.binding === s.binding &&
        !!unit &&
        unit.generation === u.generation &&
        unit.cycle === u.cycle &&
        this.#visible(db, s, unit) &&
        this.session.contentCurrent(db, binding) &&
        this.#usable(db, binding, pump)
      );
    };
    const settle = (work: (tx: DatabaseTransaction, unit: Unit) => void) => {
      ctx.commitIfCurrent(
        {
          accessIntact: () => true,
          notSuperseded: (db) => readState(db, id)?.binding === s.binding,
          inputsUnchanged: () => true,
        },
        (tx) => {
          const unit = current(tx.db);
          if (
            unit &&
            unit.cycle === u.cycle &&
            unit.generation === u.generation
          )
            work(tx, unit);
          this.#schedule(tx, id, 'tick');
        },
      );
    };
    const sampled = u.lane === 'edits' || u.lane === 'replies';
    const attempts =
      u.lane === 'edits'
        ? ctx.read(
            (db) =>
              db
                .select({ n: sql<number>`coalesce(sum(${units.attempts}),0)` })
                .from(units)
                .where(
                  and(
                    forLane(id, 'edits'),
                    eq(units.place, u.place),
                    eq(units.cycle, u.cycle),
                  ),
                )
                .get()!.n,
          )
        : u.attempts;
    if (sampled && attempts >= (u.lane === 'edits' ? 4 : 2)) {
      return settle((tx, unit) =>
        update(tx, unit, {
          state: 'sampled-limit',
          reason: 'sample-budget',
          ...resetSlice,
        }),
      );
    }
    // The cursor is evidence for the captured lineage, not just the opaque token.
    if (
      u.cursor &&
      (u.access !== binding.accessGeneration ||
        u.membership !== binding.membershipFence)
    ) {
      return settle((tx, unit) =>
        update(tx, unit, {
          ...resetCursor,
          generation: unit.generation + 1,
          access: binding.accessGeneration,
          membership: binding.membershipFence,
          ...resetSlice,
        }),
      );
    }
    const request = this.#readRequest(u, binding);
    let dispatchedWall = this.session.now();
    const result = await this.session.read(
      ctx.call,
      binding,
      request,
      valid,
      (tx) => {
        if (!this.jobs.ownsAttempt(tx, ctx.job)) return null;
        const latest = readState(tx.db, id)!;
        const at = this.now();
        if (
          latest[floors[pump]] > at ||
          (u.lane === 'edits' && latest.deepFloor > at)
        )
          return null;
        if (u.lane === 'edits' && !this.#prepareEdits(tx, latest, u))
          return null;
        const fresh =
          u.deadline <= at || u.sliceAttempts >= 4 || u.state === 'limited';
        const deadline = fresh ? at + 90_000 : u.deadline;
        const wasLimited = u.state === 'limited';
        // Retry a deferred traversal from its cursor when it is still sound.
        update(tx, u, {
          owner,
          deadline,
          sliceAttempts: fresh ? 1 : u.sliceAttempts + 1,
          observed: u.observed ?? at,
          attempts: u.attempts + 1,
          access: binding.accessGeneration,
          membership: binding.membershipFence,
          state: 'pending',
          due: 0,
          ...(wasLimited ? { failures: 0, resets: 0 } : {}),
        });
        const patch: Partial<State> = { [floors[pump]]: at + 6000 };
        if (u.lane === 'discovery')
          patch.discoveryTurn = (u.from + 1) % memberTypes.length;
        else if (u.lane === 'edits') {
          patch.deepAfter = u.place;
          patch.deepFloor = at + 30_000;
          patch.historyTurn = 0;
        } else if (u.lane === 'replies') patch.repliesAfter = u.place;
        else {
          const p = tx.db
            .select()
            .from(places)
            .where(placeKey(id, u.place))
            .get()!;
          const place = tx.db
            .select({ type: sourcePlaces.type })
            .from(sourcePlaces)
            .where(
              and(
                eq(sourcePlaces.sourceId, id),
                eq(sourcePlaces.identifier, u.place),
                knownPlaceTypeWhere(),
              ),
            )
            .get();
          const preferred =
            place?.type === 'dm' ||
            place?.type === 'group-dm' ||
            this.importantPlaces(
              tx.db,
              binding.record.identity.slackUserId,
            ).includes(u.place);
          patch[preferred ? 'preferredAfter' : 'ordinaryAfter'] = u.place;
          patch.placeTurn = (latest.placeTurn + 1) % 4;
          patch.historyTurn = Math.min(4, latest.historyTurn + 1);
          tx.db
            .update(places)
            .set({
              retryTurn:
                u.state === 'pending' &&
                u.reason === null &&
                u.due === 0 &&
                u.failures === 0,
            })
            .where(placeKey(id, p.place))
            .run();
        }
        set(tx, id, patch);
        dispatchedWall = this.session.now();
        return { deadline: dispatchedWall + deadline - at };
      },
    );
    settle((tx, unit) => {
      if (!valid(tx.db)) return;
      const at = this.now();
      if (result.kind === 'wait') {
        // A shared Retry-After before dispatch consumes no attempt.
        if (unit.owner === owner)
          update(tx, unit, {
            due: result.until,
            reason: 'retry',
            ...resetSlice,
          });
        return;
      }
      if (unit.owner !== owner) return;
      const retry = () => {
        const failures = unit.failures + 1;
        if (failures >= 3) this.#limit(tx, unit, 'retry', at);
        else
          update(tx, unit, {
            failures,
            due: at + transientSlackDelayMs(unit.failures),
            reason: 'retry',
            ...resetSlice,
          });
      };
      if (result.kind === 'blocked' || at >= unit.deadline) {
        retry();
        return;
      }
      const { outcome, sequence } = result;
      if (outcome.kind === 'retry') {
        retry();
        return;
      }
      if (outcome.kind === 'restricted') {
        this.#limit(
          tx,
          unit,
          outcome.placeUnavailable ? 'access' : 'provider-limit',
          at,
        );
        return;
      }
      if (outcome.kind === 'invalid-cursor') {
        this.#cursorFailure(tx, unit, at);
        return;
      }
      const page = outcome.page;
      if (page.method !== request.method || !('cursor' in page)) {
        this.#limit(tx, unit, 'pagination', at);
        return;
      }
      let limited = unit.limited || page.limited,
        rootSeen = unit.rootSeen,
        recovered = 0;
      if (page.method === 'users.conversations') {
        for (const raw of page.rows) {
          const kind = raw.is_im
            ? 'im'
            : raw.is_mpim
              ? 'mpim'
              : raw.is_group || raw.is_private
                ? 'private_channel'
                : 'public_channel';
          if (unit.root !== kind) {
            limited = true;
            continue;
          }
          this.intake.discover(tx, binding, raw, sequence, dispatchedWall);
          if (
            tx.db
              .select({ id: units.id })
              .from(units)
              .where(
                and(
                  forLane(id, 'recent'),
                  eq(units.place, raw.id),
                  eq(units.state, 'limited'),
                  eq(units.reason, 'access'),
                  gt(units.due, this.now()),
                  unitVisibility(binding.record.identity.slackUserId),
                ),
              )
              .get()
          )
            this.wake(tx, true, raw.id);
        }
      } else if (
        page.method === 'conversations.history' ||
        page.method === 'conversations.replies'
      ) {
        const identity = binding.record.identity;
        const prepareIdentities = pageBodyIdentities(
          this.records,
          tx,
          id,
          page.rows,
        );
        for (const raw of page.rows) {
          if (
            !positiveSlackRead(
              raw,
              unit.place,
              unit.lane === 'replies' ? unit.root : undefined,
            )
          ) {
            limited = true;
            continue;
          }
          if (unit.lane === 'replies' && compareTime(raw.ts, unit.root) === 0)
            rootSeen = true;
          const top = compareTime(raw.ts, slackTime(unit.to));
          if (compareTime(raw.ts, slackTime(unit.from)) < 0 || top > 0) {
            if (unit.lane !== 'replies' || compareTime(raw.ts, unit.root) !== 0)
              limited = true;
            continue;
          }
          if (top === 0 && !unit.inclusive) continue;
          const mapped = mapMessage(
            { sourceId: id, identity, sequence },
            unit.place,
            raw,
            { prepareIdentities },
          );
          anchorMappedObservation(
            this.records,
            tx,
            mapped,
            at,
            identity.slackUserId,
          );
          if (
            mapped.kind === 'message' &&
            this.records.reconcileMessage(
              tx,
              mapped.message,
              at,
              identity.slackUserId,
            )
          )
            recovered++;
        }
      }
      if (recovered)
        tx.db
          .update(states)
          .set({ recovered: sql`${states.recovered}+${recovered}` })
          .where(eq(states.sourceId, id))
          .run();
      if (page.cursor) {
        const wrote = tx.db
          .insert(cursors)
          .values({
            unit: unit.id,
            generation: unit.generation,
            digest: digest(page.cursor),
          })
          .onConflictDoNothing()
          .run();
        if (!wrote.changes) this.#cursorFailure(tx, unit, at);
        else
          update(tx, unit, {
            cursor: page.cursor,
            owner: null,
            limited,
            rootSeen,
            failures: 0,
          });
      } else if (limited || (unit.lane === 'replies' && !rootSeen)) {
        this.#limit(tx, unit, limited ? 'provider-limit' : 'pagination', at);
      } else {
        update(tx, unit, {
          state: 'checked',
          cursor: '',
          reason: null,
          due: 0,
          ...resetSlice,
        });
        if (unit.lane === 'recent' || unit.lane === 'edits')
          this.#advanceFrontier(tx, s, unit);
      }
      this.session.afterCommit(tx, {
        code: 'page-committed',
        method: request.method,
        rows: recovered,
        durationMs: Math.max(0, at - (unit.observed ?? at)),
      });
    });
  }

  #readRequest(u: Unit, binding: SlackBinding): ContentReadRequest {
    const common = { cursor: u.cursor, reconciliation: true as const };
    if (u.lane === 'discovery')
      return {
        method: methods.discovery,
        user: binding.record.identity.slackUserId,
        memberType: u.root as SlackMemberType,
        ...common,
      };
    const range = { oldest: slackTime(u.from), latest: slackTime(u.to) };
    if (u.lane === 'replies')
      return {
        method: methods.replies,
        channel: u.place,
        ts: u.root,
        interval: range,
        ...common,
      };
    return { method: methods.history, channel: u.place, ...range, ...common };
  }

  #limit(
    tx: DatabaseTransaction,
    u: Unit,
    reason: NonNullable<Unit['reason']>,
    now: number,
  ) {
    const sampled = u.lane === 'edits' || u.lane === 'replies';
    update(tx, u, {
      state: sampled ? 'sampled-limit' : 'limited',
      reason,
      due: now + day,
      ...resetCursor,
      ...resetSlice,
      generation: u.generation + 1,
    });
  }

  #cursorFailure(tx: DatabaseTransaction, u: Unit, now: number) {
    if (!u.resets) {
      update(tx, u, {
        ...resetCursor,
        owner: null,
        resets: 1,
        generation: u.generation + 1,
      });
    } else if (u.lane === 'recent' && u.to - u.from >= 2 * minWindow) {
      const mid = Math.floor((u.from + u.to) / 2);
      tx.db.delete(units).where(unitKey(u.id)).run();
      const common = {
        sourceId: u.sourceId,
        place: u.place,
        lane: u.lane,
        epoch: u.epoch,
        cycle: u.cycle,
      };
      add(tx, { ...common, from: u.from, to: mid, attempts: u.attempts });
      add(tx, { ...common, from: mid, to: u.to, inclusive: u.inclusive });
    } else this.#limit(tx, u, 'pagination', now);
  }

  #advanceFrontier(tx: DatabaseTransaction, s: State, u: Unit) {
    const p = tx.db
      .select()
      .from(places)
      .where(placeKey(s.sourceId, u.place))
      .get();
    if (!p || p.epoch !== u.epoch) return;
    const spans = tx.db
      .select({ from: units.from, to: units.to })
      .from(units)
      .where(
        and(
          eq(units.sourceId, s.sourceId),
          eq(units.place, u.place),
          eq(units.epoch, u.epoch),
          inArray(units.lane, ['recent', 'edits']),
          eq(units.state, 'checked'),
          gt(units.to, p.frontier),
        ),
      )
      .orderBy(units.from, units.to)
      .all();
    let frontier = p.frontier;
    for (const span of spans) {
      if (span.from > frontier) break;
      frontier = Math.max(frontier, span.to);
    }
    if (frontier > p.frontier)
      tx.db
        .update(places)
        .set({ frontier })
        .where(placeKey(s.sourceId, u.place))
        .run();
  }

  #settlePlans(
    tx: DatabaseTransaction,
    s: State,
    binding: SlackBinding,
    now: number,
  ) {
    if (s.frozen && s.seedAfter === null)
      s = this.#settleRecent(tx, s, binding, now);
    if (s.deepTarget !== null && s.deepSeedAfter === null)
      this.#settleDeep(tx, s);
  }

  #settleRecent(
    tx: DatabaseTransaction,
    s: State,
    binding: SlackBinding,
    now: number,
  ) {
    const id = s.sourceId,
      viewer = binding.record.identity.slackUserId;
    const discovery = tx.db
      .select()
      .from(units)
      .where(this.#activeUnits(s, 'discovery'))
      .all();
    if (
      discovery.length !== 4 ||
      discovery.some((u) => u.state === 'pending' && u.due <= now)
    )
      return s;
    if (
      this.#recentPlans(tx.db, id, viewer).get() ||
      tx.db
        .select({ id: units.id })
        .from(units)
        .where(
          and(
            forLane(id, 'recent'),
            eq(units.state, 'pending'),
            lte(units.due, now),
            unitVisibility(viewer),
          ),
        )
        .get()
    )
      return s;
    const eligible = tx.db
      .select({ n: sql<number>`count(*)` })
      .from(sourcePlaceAccess)
      .where(
        and(
          eq(sourcePlaceAccess.sourceId, id),
          eq(sourcePlaceAccess.viewer, viewer),
          eq(sourcePlaceAccess.visible, true),
        ),
      )
      .get()!.n;
    const checked = tx.db
      .select({
        n: sql<number>`count(*)`,
        from: sql<number | null>`max(${places.start})`,
        to: sql<number | null>`min(${places.through})`,
      })
      .from(places)
      .innerJoin(
        sourcePlaceAccess,
        and(
          eq(sourcePlaceAccess.sourceId, places.sourceId),
          eq(sourcePlaceAccess.place, places.place),
          eq(sourcePlaceAccess.epoch, places.epoch),
          eq(sourcePlaceAccess.viewer, viewer),
          eq(sourcePlaceAccess.visible, true),
        ),
      )
      .where(
        and(
          eq(places.sourceId, id),
          eq(places.recentId, s.recentId),
          gte(places.frontier, places.through),
          sql`NOT EXISTS(SELECT 1 FROM ${units} WHERE ${units.sourceId}=${places.sourceId}
        AND ${units.place}=${places.place} AND ${units.epoch}=${places.epoch}
        AND ${units.lane}='recent' AND ${units.state}<>'checked')`,
        ),
      )
      .get()!;
    const complete =
      !!eligible &&
      checked.n === eligible &&
      discovery.every((u) => u.state === 'checked');
    const partial =
      !s.recentChecked &&
      tx.db
        .select({ from: units.from, to: units.to })
        .from(units)
        .where(
          and(
            forLane(id, 'recent'),
            eq(units.state, 'checked'),
            unitVisibility(viewer),
          ),
        )
        .orderBy(sql`${units.observed} desc`)
        .get();
    const summary =
      checked.from !== null && checked.to !== null && checked.from <= checked.to
        ? {
            from: checked.from,
            to: checked.to,
            scope: complete
              ? ('all-known-eligible' as const)
              : ('partial' as const),
            places: checked.n,
          }
        : null;
    if (s.successor !== null) this.#schedule(tx, id, 'tick');
    return set(tx, id, {
      target: s.successor,
      successor: null,
      frozen: false,
      lastTarget: s.target ?? s.lastTarget,
      seedAfter: null,
      recentPartial: !complete,
      recentChecked:
        !complete && s.recentChecked?.scope === 'all-known-eligible'
          ? s.recentChecked
          : (summary ??
            s.recentChecked ??
            (partial ? { ...partial, scope: 'partial', places: 1 } : null)),
    });
  }

  #settleDeep(tx: DatabaseTransaction, s: State) {
    const viewer = readSlackSource(tx.db)!.identity.slackUserId;
    const conditions = and(
      eq(units.sourceId, s.sourceId),
      eq(units.cycle, s.deepId),
      inArray(units.lane, [...deepLanes]),
    );
    const pending = tx.db
      .select({ id: units.id })
      .from(units)
      .where(
        and(conditions, eq(units.state, 'pending'), unitVisibility(viewer)),
      )
      .get();
    if (pending) return s;
    const consumers = tx.db
      .select()
      .from(units)
      .where(
        and(
          conditions,
          eq(units.reason, 'shared-history'),
          unitVisibility(viewer),
        ),
      )
      .orderBy(units.id)
      .limit(batch)
      .all();
    let waiting = false,
      settled = 0;
    for (const unit of consumers) {
      const spans = subtractSlackPeriods(
        unit,
        this.#proof(
          tx.db,
          s,
          unit.place,
          unit.epoch,
          unit,
          s.deepAdmitted! - hour,
        ),
      );
      if (!spans.length) {
        update(tx, unit, { state: 'checked', reason: null });
        settled++;
        continue;
      }
      const now = this.now();
      const plan = tx.db
        .select()
        .from(places)
        .where(placeKey(s.sourceId, unit.place))
        .get();
      const readable =
        retryFloor(tx.db, readSlackSource(tx.db)!, methods.history) <= now;
      if (
        readable &&
        spans.some(
          (span) =>
            (plan?.next != null &&
              plan.next < span.to &&
              plan.through > span.from) ||
            !!tx.db
              .select({ id: units.id })
              .from(units)
              .where(
                and(
                  forLane(s.sourceId, 'recent'),
                  eq(units.place, unit.place),
                  eq(units.epoch, unit.epoch),
                  eq(units.state, 'pending'),
                  lte(units.due, now),
                  overlapWith(span),
                ),
              )
              .get(),
        )
      ) {
        waiting = true;
      } else {
        update(tx, unit, { reason: 'provider-limit' });
        settled++;
      }
    }
    if (consumers.length === batch && settled) {
      this.#schedule(tx, s.sourceId, 'tick');
      return s;
    }
    if (waiting) return s;
    const summary = (lane: 'edits' | 'replies') => {
      const result = tx.db
        .select({
          total: sql<number>`count(*)`,
          okay: sql<number>`coalesce(sum(${units.state}='checked'),0)`,
          from: sql<
            number | null
          >`min(case when ${units.state}='checked' then ${units.from} end)`,
          to: sql<
            number | null
          >`max(case when ${units.state}='checked' then ${units.to} end)`,
        })
        .from(units)
        .where(and(conditions, eq(units.lane, lane), unitVisibility(viewer)))
        .get()!;
      return {
        selected: result.total,
        phase:
          result.total && result.okay === result.total ? 'complete' : 'partial',
        checked:
          result.from !== null && result.to !== null
            ? { from: result.from, to: result.to }
            : (s.deepChecked?.[lane].checked ?? null),
      } as const;
    };
    if (s.deepSuccessor !== null) this.#schedule(tx, s.sourceId, 'tick');
    return set(tx, s.sourceId, {
      deepTarget: null,
      deepAdmitted: null,
      deepSeedAfter: null,
      deepChecked: { edits: summary('edits'), replies: summary('replies') },
    });
  }

  #prune(tx: DatabaseTransaction, s: State, now: number) {
    // Preserve evidence for recent/deep reuse and for closing contiguous coverage
    // across a hole. A stale epoch can never be reused.
    const rows = tx.db
      .select({ id: units.id })
      .from(units)
      .where(
        and(
          eq(units.sourceId, s.sourceId),
          or(
            and(eq(units.lane, 'discovery'), lt(units.cycle, s.recentId)),
            and(
              inArray(units.lane, ['recent', 'edits']),
              eq(units.state, 'checked'),
              lt(units.observed, now - day),
              or(
                and(
                  eq(units.lane, 'recent'),
                  s.frozen ? lt(units.cycle, s.recentId) : undefined,
                ),
                and(
                  eq(units.lane, 'edits'),
                  s.deepTarget === null ? undefined : lt(units.cycle, s.deepId),
                ),
              ),
              sql`EXISTS(SELECT 1 FROM ${places} WHERE ${places.sourceId}=${units.sourceId} AND
          ${places.place}=${units.place} AND ${places.epoch}=${units.epoch} AND ${places.frontier}>=${units.to})`,
            ),
            and(
              inArray(units.lane, [...deepLanes]),
              lt(units.cycle, s.deepId),
              lt(units.to, now - lookback),
            ),
            sql`(${units.place}<>'' AND EXISTS(SELECT 1 FROM ${places} WHERE ${places.sourceId}=${units.sourceId}
        AND ${places.place}=${units.place} AND ${places.epoch}<>${units.epoch}))`,
          ),
        ),
      )
      .limit(batch)
      .all();
    if (rows.length)
      tx.db
        .delete(units)
        .where(
          inArray(
            units.id,
            rows.map((r) => r.id),
          ),
        )
        .run();
    if (rows.length === batch) this.#schedule(tx, s.sourceId, 'tick');
  }

  status(db: ReadDatabase, record: SourceRecord, wall: number) {
    return reconciliationStatus(db, record, wall, this.now());
  }
}
