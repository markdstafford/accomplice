import { and, eq, gt, ne, sql } from 'drizzle-orm';
import type { SlackReconciliationStatus } from '@accomplice/contract';
import type { ReadDatabase } from '@accomplice/store';
import {
  slackCatchUpRuns,
  slackReconciliation as states,
  slackReconciliationPlaces as places,
  slackReconciliationUnits as units,
  sourcePlaceAccess,
  monotonicMilliseconds,
  slackAccessAt,
  type SourceRecord,
} from '@accomplice/sources';
import { getLive } from '../live/state.js';
import { retryFloor } from '../pacing.js';

const forLane = (id: string, lane: typeof units.$inferSelect.lane) =>
  and(eq(units.sourceId, id), eq(units.lane, lane));
const unfinished = ne(units.state, 'checked');
const deepEmpty = { phase: 'not-started', checked: null, selected: 0 } as const;

export function unitVisibility(viewer: string) {
  return sql`EXISTS(SELECT 1 FROM ${sourcePlaceAccess} WHERE
      ${sourcePlaceAccess.sourceId}=${units.sourceId} AND ${sourcePlaceAccess.place}=${units.place}
      AND ${sourcePlaceAccess.viewer}=${viewer} AND ${sourcePlaceAccess.visible}=1
      AND ${sourcePlaceAccess.epoch}=${units.epoch})`;
}

export function reconciliationStatus(
  db: ReadDatabase,
  record: SourceRecord,
  wall: number,
  now: number,
): SlackReconciliationStatus | undefined {
  const id = record.id,
    viewer = record.identity.slackUserId;
  const live = getLive(db, id);
  const s = db.select().from(states).where(eq(states.sourceId, id)).get();
  if (
    record.status !== 'connected' ||
    (s && live?.binding && s.binding !== live.binding)
  )
    return;
  const connected =
    live?.opening != null &&
    live.confirmed != null &&
    wall >= live.confirmed &&
    wall - live.confirmed <= 20_000 &&
    slackAccessAt({ ...live, held: false }, wall, monotonicMilliseconds()) &&
    !live.stopped;
  const known = db
    .select()
    .from(slackCatchUpRuns)
    .where(
      and(
        eq(slackCatchUpRuns.sourceId, id),
        eq(slackCatchUpRuns.kind, 'gap'),
        live?.gapRunId
          ? eq(slackCatchUpRuns.id, live.gapRunId)
          : eq(slackCatchUpRuns.state, 'complete'),
      ),
    )
    .orderBy(sql`${slackCatchUpRuns.from} desc`)
    .get();
  const recentFilter = and(
    forLane(id, 'recent'),
    unfinished,
    unitVisibility(viewer),
  );
  const pending = db
    .select({
      n: sql<number>`count(distinct ${units.place})`,
      oldest: sql<number | null>`min(${units.from})`,
      due: sql<
        number | null
      >`min(case when ${units.state}='pending' AND ${units.due}>${now} then ${units.due} end)`,
    })
    .from(units)
    .where(recentFilter)
    .get()!;
  const plans = db.get<{ n: number; oldest: number | null }>(sql`
      SELECT count(*) as n,min(coalesce(
        (SELECT min(from_ms) FROM slack_reconciliation_unit u WHERE u.source_id=rp.source_id
          AND u.place=rp.place AND u.epoch=rp.epoch AND u.lane='recent' AND u.state<>'checked'),
        rp.next_ms)) as oldest
      FROM slack_reconciliation_place rp JOIN source_place_access a
        ON a.source_id=rp.source_id AND a.place=rp.place AND a.epoch=rp.epoch
      WHERE rp.source_id=${id} AND a.visible=1 AND a.viewer=${viewer} AND
        (rp.next_ms IS NOT NULL OR EXISTS(SELECT 1 FROM slack_reconciliation_unit u WHERE u.source_id=rp.source_id
          AND u.place=rp.place AND u.epoch=rp.epoch AND u.lane='recent' AND u.state<>'checked'))
    `)!;
  const spans = db
    .select()
    .from(units)
    .where(recentFilter)
    .orderBy(units.from)
    .limit(7)
    .all();
  const last =
    !s?.recentChecked &&
    db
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
  const discovery = s
    ? db
        .select()
        .from(units)
        .where(and(forLane(id, 'discovery'), eq(units.cycle, s.recentId)))
        .all()
    : [];
  const discoveryPhase = discovery.some((u) => u.state === 'pending')
    ? 'pending'
    : discovery.some((u) => u.state === 'limited')
      ? 'partial'
      : discovery.length === 4
        ? 'complete'
        : s?.target != null
          ? 'pending'
          : 'not-started';
  const floor = retryFloor(db, record, 'conversations.history');
  const retryAt = floor > now ? floor : (pending.due ?? undefined);
  const intervals: SlackReconciliationStatus['recent']['intervals'] = spans.map(
    (u) => ({
      from: u.from,
      to: u.to,
      reason:
        u.reason === 'sample-budget' || u.reason === 'shared-history'
          ? 'uncertain'
          : (u.reason ?? 'pending'),
      ...(u.due > now ? { retryAt: u.due } : {}),
    }),
  );
  if (
    intervals.length < 8 &&
    plans.oldest !== null &&
    s?.target != null &&
    plans.oldest <= s.target
  ) {
    intervals.push({ from: plans.oldest, to: s.target, reason: 'uncertain' });
  }
  const older = (
    lane: 'edits' | 'replies',
  ): SlackReconciliationStatus['older'][typeof lane] => {
    const previous = s?.deepChecked?.[lane] ?? deepEmpty;
    if (s?.deepTarget == null)
      return s?.deepSuccessor != null
        ? { ...previous, phase: 'queued' }
        : previous;
    const info = db
      .select({
        n: sql<number>`count(*)`,
        delay: sql<
          number | null
        >`min(case when ${units.state}='pending' then ${units.due} end)`,
        limited: sql<number>`coalesce(sum(${units.state}='sampled-limit'),0)`,
      })
      .from(units)
      .where(
        and(
          forLane(id, lane),
          eq(units.cycle, s.deepId),
          unitVisibility(viewer),
        ),
      )
      .get()!;
    const delayed =
      retryFloor(
        db,
        record,
        lane === 'edits' ? 'conversations.history' : 'conversations.replies',
      ) > now ||
      (info.delay !== null && info.delay > now);
    return {
      ...previous,
      selected: info.n,
      phase: info.limited
        ? 'partial'
        : delayed
          ? 'delayed'
          : info.n
            ? 'running'
            : 'queued',
    };
  };
  return {
    socket: connected ? 'connected' : 'disconnected',
    opening: connected ? live.opening : null,
    lastAcceptedEvent: live?.lastAcceptedAt ?? null,
    gap: known
      ? {
          from: live?.gapStart ?? known.from,
          to: known.state === 'waiting' ? null : known.to,
          pending: known.state !== 'complete',
        }
      : null,
    recent: {
      phase: record.health.accessIssue
        ? 'unavailable'
        : retryAt !== undefined && (s?.target != null || pending.n)
          ? 'delayed'
          : s?.frozen
            ? 'running'
            : s?.target != null
              ? 'queued'
              : s?.recentPartial || plans.n || discoveryPhase === 'partial'
                ? 'partial'
                : s?.recentChecked
                  ? 'checked'
                  : 'not-started',
      successorPending: s?.successor != null,
      checked:
        s?.recentChecked ??
        (last ? { ...last, scope: 'partial', places: 1 } : null),
      discovery: discoveryPhase,
      outstandingPlaces: plans.n,
      oldestPendingAt: plans.oldest,
      olderHistoryUnknown: !!db
        .select({ place: places.place })
        .from(places)
        .where(and(eq(places.sourceId, id), gt(places.floor, 0)))
        .get(),
      intervals,
      ...(retryAt !== undefined ? { retryAt } : {}),
    },
    older: { edits: older('edits'), replies: older('replies') },
    deletionRecovery: 'unsupported',
    recovered: {
      count: s?.recovered ?? 0,
      since: s?.started ?? record.createdAt,
    },
  };
}
