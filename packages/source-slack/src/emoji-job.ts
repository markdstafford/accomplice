import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { defer, type JobContext, type Jobs } from '@accomplice/jobs';
import {
  readSlackSource,
  writeObservedSlackScopes,
  type SourceRecord,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import { resolveEmojiAddress } from './emoji-catalog.js';
import { downloadEmoji } from './emoji-download.js';
import { emojiPlaces, sameWorkspaceDm } from './emoji-ownership.js';
import { emojiScope } from './manifest.js';
import { destination } from './pacing.js';
import type { SlackBinding, SlackSession } from './session.js';
import {
  slackEmojiRefresh as refresh,
  slackEmojiCatalog as catalog,
  slackEmojiPicture as picture,
} from './schema/emoji.js';

const day = 86_400_000,
  minute = 60_000,
  capacity = 64 * 1024 * 1024;
const type = 'slack.emoji';
const key = (sourceId: string) => type + ':' + sourceId;
const readState = (db: ReadDatabase, sourceId: string) =>
  db.select().from(refresh).where(eq(refresh.sourceId, sourceId)).get();
const bindingKey = ({ record: { identity }, slot }: SlackBinding) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        identity.workspaceId,
        identity.slackUserId,
        identity.appId,
        slot,
      ]),
    )
    .digest('hex');
type State = typeof refresh.$inferSelect;
const upperRow = (db: ReadDatabase) =>
  db.get<{ n: number }>(
    sql`SELECT coalesce(max(rowid),0) AS n FROM source_emoji`,
  )!.n;
const sweep = (db: ReadDatabase) => ({
  scanAfter: 0,
  scanThrough: upperRow(db),
  nextDiscovery: 0,
  reconcile: false,
});

export type EmojiPass = {
  code: 'emoji-pass';
  outcome: string | null;
  usableList: boolean;
  matchedAnchors: number;
  checkedAssets: number;
  publishedAssets: number;
  refusedPictureHost: number;
  capacityStop: boolean;
};

export class SlackEmojiJob {
  constructor(
    private session: SlackSession,
    private jobs: Jobs,
    private loadPicture: typeof downloadEmoji = downloadEmoji,
  ) {
    jobs.defineDestination(type, {
      ratePerSecond: 15,
      burst: 1,
      maxInFlight: 1,
    });
    jobs.defineJobType({
      type,
      payload: z.strictObject({ sourceId: z.string(), generation: z.int() }),
      keyFor: ({ sourceId }) => key(sourceId),
      priorityClass: 'background',
      debounceMs: 0,
      maxWaitMs: 0,
      retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 1000 },
      onLeaseExpired: 'reclaim',
      handler: (ctx, payload) => this.#run(ctx, payload),
    });
    jobs.registerRecovery((tx) => this.configure(tx, 'startup'));
  }

  #enqueue(
    tx: DatabaseTransaction,
    row: Pick<State, 'sourceId' | 'generation'>,
    at: number,
  ) {
    this.jobs.enqueueAt(
      tx,
      {
        type,
        key: key(row.sourceId),
        payload: {
          sourceId: row.sourceId,
          generation: row.generation,
        },
      },
      at,
    );
  }

  #clear(tx: DatabaseTransaction, old: State, workspace: string) {
    tx.db.delete(catalog).where(eq(catalog.sourceId, old.sourceId)).run();
    tx.db.delete(picture).where(eq(picture.sourceId, old.sourceId)).run();
    tx.db
      .update(refresh)
      .set({
        granted: false,
        generation: old.generation + 1,
        started: null,
        recovered: false,
        pending: false,
        lastFinished: null,
        nextDue: 0,
        revalidateAt: 0,
        usableList: false,
        capacityStop: false,
        notBefore: workspace === old.workspace ? old.notBefore : 0,
        matched: 0,
        checked: 0,
        published: 0,
        refusedHosts: 0,
        listOutcome: null,
      })
      .where(eq(refresh.sourceId, old.sourceId))
      .run();
  }

  configure(
    tx: DatabaseTransaction,
    trigger:
      | 'startup'
      | 'connected'
      | 'verified'
      | 'recheck'
      | 'reconnect'
      | 'disconnected',
  ) {
    const record = readSlackSource(tx.db);
    if (!record) return;
    const now = this.session.now();
    let old = readState(tx.db, record.id);
    if (
      record.status !== 'connected' ||
      !record.identity.grantedScopes.includes(emojiScope)
    ) {
      if (old?.granted) this.#clear(tx, old, record.identity.workspaceId);
      return;
    }
    const binding = this.session.binding(tx.db);
    if (!binding) return;
    const current = bindingKey(binding);
    if (old && old.binding !== current && old.granted) {
      this.#clear(tx, old, record.identity.workspaceId);
      old = readState(tx.db, record.id);
    }
    if (!old?.granted) {
      const next = {
        sourceId: record.id,
        binding: current,
        workspace: record.identity.workspaceId,
        granted: true,
        generation: (old?.generation ?? 0) + 1,
        pending: true,
        ...sweep(tx.db),
      };
      tx.db
        .insert(refresh)
        .values(next)
        .onConflictDoUpdate({ target: refresh.sourceId, set: next })
        .run();
      this.#enqueue(tx, next, now);
      return;
    }
    const patch: Partial<State> = {};
    if (trigger === 'startup' && old.started !== null) {
      if (old.recovered)
        Object.assign(patch, {
          started: null,
          recovered: false,
          pending: false,
          nextDue: old.started + day,
          listOutcome: 'interrupted',
        });
      // An interrupted original attempt remains independently runnable.
    } else if (
      old.started === null &&
      (trigger === 'connected' ||
        trigger === 'recheck' ||
        trigger === 'reconnect' ||
        (trigger === 'startup' &&
          (old.nextDue <= now ||
            (old.lastFinished !== null && old.lastFinished + day <= now))))
    ) {
      patch.pending = true;
    }
    if (trigger === 'startup' && old.usableList)
      Object.assign(patch, { reconcile: true });
    if (Object.keys(patch).length)
      tx.db
        .update(refresh)
        .set(patch)
        .where(eq(refresh.sourceId, record.id))
        .run();
    if (trigger !== 'verified' || !this.jobs.hasObligation(tx, key(record.id)))
      this.#enqueue(tx, old, now);
  }

  #summary(tx: DatabaseTransaction, state: State) {
    this.session.afterCommit(tx, {
      code: 'emoji-pass',
      outcome: state.listOutcome,
      usableList: state.usableList,
      matchedAnchors: state.matched,
      checkedAssets: state.checked,
      publishedAssets: state.published,
      refusedPictureHost: state.refusedHosts,
      capacityStop: state.capacityStop,
    });
  }

  async #run(ctx: JobContext, input: { sourceId: string; generation: number }) {
    const binding = ctx.read((db) => this.session.binding(db));
    if (!binding) return defer(this.session.now() + minute);
    const { record } = binding;
    const current = ctx.read((db) => readState(db, input.sourceId));
    if (
      input.sourceId !== record.id ||
      !current?.granted ||
      current.generation !== input.generation ||
      current.binding !== bindingKey(binding) ||
      !record.identity.grantedScopes.includes(emojiScope)
    )
      return;
    const eligible = (db: ReadDatabase) => {
      const latest = this.session.binding(db);
      return (
        latest?.record.id === record.id &&
        bindingKey(latest) === current.binding &&
        latest.record.identity.grantedScopes.includes(emojiScope) &&
        readState(db, input.sourceId)?.generation === input.generation
      );
    };
    const commit = (effect: (tx: DatabaseTransaction) => void) =>
      ctx.commitIfCurrent(
        {
          accessIntact: eligible,
          notSuperseded: eligible,
          inputsUnchanged: () => true,
        },
        effect,
      );
    const advance = (
      tx: DatabaseTransaction,
      patch: Partial<State>,
      at = this.session.now(),
    ) => {
      if (Object.keys(patch).length)
        tx.db
          .update(refresh)
          .set(patch)
          .where(eq(refresh.sourceId, record.id))
          .run();
      this.#enqueue(tx, current, at);
    };
    const now = this.session.now();

    // Queue ordinary timers as successors. A job defer creates another
    // persisted floor and would prevent an independent Recheck from waking it.
    const wait = (at: number) => {
      commit((tx) => advance(tx, {}, at));
    };
    if (current.notBefore > now) return wait(current.notBefore);
    if (current.started !== null && current.recovered) {
      commit((tx) =>
        advance(tx, {
          started: null,
          recovered: false,
          pending: false,
          nextDue: current.started! + day,
          listOutcome: 'interrupted',
        }),
      );
      return;
    }
    if (current.started !== null || current.pending || now >= current.nextDue) {
      const outcome = await ctx.call(
        destination('emoji.list'),
        async (signal) => {
          const dispatched = this.session.database.transaction((tx) => {
            const prior = readState(tx.db, record.id);
            if (
              !this.jobs.ownsAttempt(tx, ctx.job) ||
              !eligible(tx.db) ||
              !prior ||
              prior.notBefore > this.session.now()
            )
              return false;
            tx.db
              .update(refresh)
              .set({
                started: this.session.now(),
                recovered: prior.started !== null,
                pending: false,
              })
              .where(eq(refresh.sourceId, record.id))
              .run();
            return true;
          });
          return dispatched
            ? this.session.transport(
                { method: 'emoji.list' },
                binding.slot,
                signal,
              )
            : null;
        },
      );
      if (!outcome) return defer(this.session.now() + minute);
      const entries: string[] = [];
      let refusedHosts = 0;
      const list =
        outcome.kind === 'page' && outcome.page.method === 'emoji.list'
          ? outcome.page.names
          : null;
      if (list) {
        for (const name of Object.keys(list)) {
          const target = resolveEmojiAddress(list, name);
          entries.push(
            JSON.stringify(name) + ':' + JSON.stringify(target.address ?? null),
          );
          if (target.refusedHost) refusedHosts++;
          if (entries.length % 32 === 0) {
            await new Promise<void>((resolve) => setImmediate(resolve));
            ctx.signal.throwIfAborted();
          }
        }
      }
      const replacement = list && '{' + entries.join(',') + '}';
      commit((tx) => {
        if (outcome.kind === 'optional-unavailable') {
          this.#clear(tx, current, current.workspace);
          this.#grantLost(tx, record);
          this.#summary(tx, {
            ...current,
            usableList: false,
            listOutcome: outcome.kind,
          });
          return;
        }
        const finished = this.session.now();
        if (replacement !== null) {
          // A single atomic set-based diff. No staged generations or fence writes.
          tx.db
            .run(sql`DELETE FROM slack_emoji_catalog WHERE source_id = ${record.id}
            AND shortcode NOT IN (SELECT key FROM json_each(${replacement}))`);
          tx.db
            .run(sql`INSERT INTO slack_emoji_catalog(source_id, shortcode, asset_key)
            SELECT ${record.id}, key, value
            FROM json_each(${replacement}) WHERE 1
            ON CONFLICT(source_id, shortcode) DO UPDATE SET asset_key=excluded.asset_key
              WHERE slack_emoji_catalog.asset_key IS NOT excluded.asset_key`);
        }
        const daily = current.nextDue !== 0 && now >= current.nextDue;
        const patch = {
          started: null,
          recovered: false,
          lastFinished: finished,
          nextDue:
            daily || current.nextDue === 0 ? finished + day : current.nextDue,
          usableList: list !== null || current.usableList,
          listOutcome: list
            ? 'complete'
            : outcome.kind === 'rate-limited'
              ? 'rate-limited'
              : 'failed',
          notBefore:
            outcome.kind === 'rate-limited'
              ? Math.max(
                  current.notBefore,
                  outcome.retryAt ?? finished + minute,
                )
              : current.notBefore,
          ...(daily && { capacityStop: false, revalidateAt: finished }),
          ...((list !== null || daily) && {
            ...sweep(tx.db),
            matched: 0,
            checked: 0,
            published: 0,
            refusedHosts,
          }),
        };
        if (list === null || current.capacityStop)
          this.#summary(tx, { ...current, ...patch });
        advance(tx, patch, Math.max(finished, patch.notBefore));
      });
      return;
    }

    if (
      ctx.read((db) =>
        db.get(sql`SELECT 1 FROM slack_emoji_picture AS pic
      WHERE pic.source_id = ${record.id} AND NOT EXISTS (
        SELECT 1 FROM slack_emoji_catalog AS name
        WHERE name.source_id = pic.source_id AND name.asset_key = pic.asset_key)
      LIMIT 1`),
      )
    ) {
      commit((tx) => {
        tx.db.run(sql`DELETE FROM slack_emoji_picture WHERE rowid IN (
          SELECT pic.rowid FROM slack_emoji_picture AS pic WHERE pic.source_id = ${record.id}
          AND NOT EXISTS (SELECT 1 FROM slack_emoji_catalog AS name
            WHERE name.source_id = pic.source_id AND name.asset_key = pic.asset_key) LIMIT 16)`);
        advance(tx, {});
      });
      return;
    }

    if (!current.usableList || current.capacityStop)
      return wait(current.nextDue);
    if (current.reconcile) {
      commit((tx) => advance(tx, sweep(tx.db)));
      return;
    }
    if (now < current.nextDiscovery)
      return wait(Math.min(current.nextDiscovery, current.nextDue));
    const page = ctx.read((db) =>
      db.all<{
        row: number;
        workspace: string | null;
        source: string | null;
        place: string | null;
        asset: string | null;
        etag: string | null;
        modified: string | null;
        due: number | null;
        cached: number;
      }>(sql`
      SELECT anchor.rowid AS row, anchor.workspace_id AS workspace, anchor.source_id AS source,
        anchor.place_identifier AS place, name.asset_key AS asset, pic.etag, pic.modified,
        pic.try_again_after AS due, coalesce(pic.original_size, 0) + coalesce(pic.still_size, 0) AS cached
      FROM source_emoji AS anchor LEFT JOIN slack_emoji_catalog AS name
        ON name.source_id = ${record.id} AND name.shortcode = anchor.shortcode
      LEFT JOIN slack_emoji_picture AS pic ON pic.source_id = name.source_id AND pic.asset_key = name.asset_key
      WHERE anchor.rowid > ${current.scanAfter}
        AND anchor.rowid <= ${current.scanThrough ?? Number.MAX_SAFE_INTEGER}
      ORDER BY anchor.rowid LIMIT 32
    `),
    );
    const places = ctx.read((db) =>
      emojiPlaces(
        db,
        {
          sourceId: record.id,
          workspace: current.workspace,
          viewer: record.identity.slackUserId,
        },
        [
          ...new Set(
            page.flatMap((row) =>
              row.source === record.id && row.place ? [row.place] : [],
            ),
          ),
        ],
      ),
    );
    let scanAfter = current.scanAfter;
    let matched = current.matched;
    let candidate: (typeof page)[number] | undefined;
    for (const row of page) {
      scanAfter = row.row;
      if (
        !row.asset ||
        !(
          row.workspace === current.workspace ||
          (row.source === record.id &&
            row.place &&
            sameWorkspaceDm(places.get(row.place), null))
        )
      )
        continue;
      matched++;
      if (row.due === null || row.due <= current.revalidateAt) {
        candidate = row;
        break;
      }
    }
    if (!candidate?.asset) {
      commit((tx) => {
        const patch =
          page.length === 32
            ? { scanAfter, matched }
            : current.scanThrough !== null
              ? { scanAfter: current.scanThrough, scanThrough: null, matched }
              : { scanAfter, nextDiscovery: now + minute, matched };
        if (
          page.length < 32 &&
          current.scanThrough === null &&
          (current.matched ||
            current.checked ||
            current.published ||
            current.nextDiscovery === 0)
        ) {
          this.#summary(tx, { ...current, ...patch });
          Object.assign(patch, {
            matched: 0,
            checked: 0,
            published: 0,
            refusedHosts: 0,
          });
        }
        advance(tx, patch, 'nextDiscovery' in patch ? now + minute : now);
      });
      return;
    }

    const asset = candidate.asset;
    const used = (db: ReadDatabase) =>
      db.get<{ n: number }>(sql`
      SELECT coalesce(sum(original_size + still_size),0) AS n FROM slack_emoji_picture
      WHERE source_id = ${record.id}`)!.n;
    const stop = (tx: DatabaseTransaction, checked = current.checked) => {
      const patch = { matched, checked, capacityStop: true };
      this.#summary(tx, { ...current, ...patch });
      advance(tx, patch, current.nextDue);
    };
    if (ctx.read(used) >= capacity) {
      commit((tx) => stop(tx));
      return;
    }
    const outcome = await ctx.call(type, (signal) =>
      this.session.database.read(
        (db) =>
          this.jobs.isCurrentAttempt(db, ctx.job) &&
          eligible(db) &&
          (readState(db, record.id)?.notBefore ?? Infinity) <=
            this.session.now(),
      )
        ? this.loadPicture(asset, candidate, signal, this.session.now)
        : null,
    );
    if (!outcome) return defer(this.session.now() + minute);
    ctx.signal.throwIfAborted();
    commit((tx) => {
      const where = and(
        eq(picture.sourceId, record.id),
        eq(picture.assetKey, asset),
      );
      const previous = tx.db.select().from(picture).where(where).get();
      const checked = current.checked + 1;
      let published = current.published;
      let nextVersion = current.nextVersion;
      const patch: Partial<typeof picture.$inferInsert> = {};
      if (outcome.kind === 'picture') {
        const { original, still, mediaType } = outcome.image;
        const size = original.length + (still?.length ?? 0);
        if (used(tx.db) - candidate.cached + size > capacity) {
          stop(tx, checked);
          return;
        }
        if (
          !previous?.original?.equals(original) ||
          (still ? !previous.still?.equals(still) : previous.still !== null)
        ) {
          Object.assign(patch, {
            version: nextVersion++,
            mediaType,
            original,
            still: still ?? null,
            originalSize: original.length,
            stillSize: still?.length ?? 0,
          });
          published++;
        }
        Object.assign(patch, outcome.validators);
      } else if (outcome.kind === 'unavailable') {
        Object.assign(patch, {
          version: null,
          mediaType: null,
          original: null,
          still: null,
          originalSize: 0,
          stillSize: 0,
          etag: null,
          modified: null,
        });
      }
      const result = {
        ...patch,
        outcome: outcome.kind,
        tryAgainAfter: current.nextDue,
      };
      tx.db
        .insert(picture)
        .values({ sourceId: record.id, assetKey: asset, ...result })
        .onConflictDoUpdate({
          target: [picture.sourceId, picture.assetKey],
          set: result,
        })
        .run();
      const notBefore =
        outcome.kind === 'limited'
          ? Math.max(
              current.notBefore,
              outcome.until ?? this.session.now() + minute,
            )
          : current.notBefore;
      advance(
        tx,
        { scanAfter, matched, checked, published, nextVersion, notBefore },
        Math.max(now, notBefore),
      );
      if (outcome.kind === 'unavailable')
        this.session.afterCommit(tx, {
          code: 'emoji-picture-refused',
          rule: outcome.rule,
        });
    });
  }

  #grantLost(tx: DatabaseTransaction, record: SourceRecord) {
    writeObservedSlackScopes(
      tx,
      record,
      record.identity.grantedScopes.filter((scope) => scope !== emojiScope),
    );
  }
}
