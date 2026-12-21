import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import {
  and,
  asc,
  eq,
  getTableColumns,
  gt,
  ne,
  or,
  isNull,
  notExists,
  sql,
} from 'drizzle-orm';
import { blocked, defer, type JobContext, type Jobs } from '@accomplice/jobs';
import {
  profilePhoto,
  readSlackSource,
  sourceAccountAccess,
  sourceAccounts,
  sourceEvidence,
  sourceEvidenceObservations,
  type CommonRecords,
  type SourceRecord,
} from '@accomplice/sources';
import type { DatabaseTransaction, ReadDatabase } from '@accomplice/store';
import { z } from 'zod';
import { reserveObservation } from './pacing.js';
import { slackMember } from './read.js';
import { SlackSession, type SlackBinding } from './session.js';
import { slackDirectoryCycles } from './schema/directory.js';

const job = 'slack.participant-directory';
const day = 86_400_000;
const type = slackDirectoryCycles;
type Cycle = typeof type.$inferSelect;
type Outcome = Awaited<ReturnType<SlackSession['read']>>;
type Member = z.output<typeof slackMember>;
const selfFieldKey = 'participant-manager-field';
const managerKey = 'participant-manager';
const vipKey = 'participant-vip';
const userRef = z.string().regex(/^[UW][A-Z0-9]{1,63}$/);
const rowid = sql<number>`source_accounts.rowid`;
const digest = (binding: SlackBinding) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        binding.slot,
        binding.record.id,
        binding.record.identity.workspaceId,
        binding.record.identity.slackUserId,
      ]),
    )
    .digest('hex');
const readCycle = (db: ReadDatabase, sourceId: string) =>
  db.select().from(type).where(eq(type.sourceId, sourceId)).get();
export const matchManagerField = (
  fields: readonly { id: string; label: string; type: string }[],
  caption: string | null,
) => {
  const matches = fields.filter(
    (field) =>
      field.type === 'user' &&
      (caption === null ? ['manager', 'reports to'] : [caption]).includes(
        field.label.trim().toLowerCase(),
      ),
  );
  return matches.length === 1 ? matches[0]!.id : null;
};
function profileValue(
  fields: NonNullable<Member['profile']>['fields'],
  field: string,
  read: 'directory' | 'dedicated',
) {
  // A missing collection is not a statement about the selected field.
  if (fields === undefined) return undefined;
  const entry =
    fields === null || Array.isArray(fields) ? undefined : fields[field];
  // Only a successful dedicated read with a returned collection can clear by
  // omission. A users.list summary can omit fields that are set.
  if (entry === undefined) return read === 'dedicated' ? null : undefined;
  const { value } = entry;
  if (value === undefined) return undefined;
  if (value === null || value.trim() === '') return null;
  const result = userRef.safeParse(value);
  return result.success ? result.data : null;
}

/** Optional composition port. No production reader has been established. */
export type VipReader = (
  record: SourceRecord,
  signal: AbortSignal,
) => Promise<{ complete: boolean; members: string[]; removed?: string[] }>;

export class SlackDirectory {
  constructor(
    private readonly session: SlackSession,
    private readonly jobs: Jobs,
    private readonly records: CommonRecords,
    private readonly caption: (db: ReadDatabase) => string | null,
    private readonly vip?: VipReader,
    private readonly interval = day,
  ) {
    jobs.defineJobType({
      type: job,
      payload: z.strictObject({
        sourceId: z.uuid(),
        generation: z.int().positive(),
      }),
      keyFor: ({ sourceId }) => job + ':' + sourceId,
      priorityClass: 'background',
      retry: { kind: 'safe', maxAttempts: 6, baseDelayMs: 3000 },
      debounceMs: 0,
      maxWaitMs: 0,
      onLeaseExpired: 'reclaim',
      handler: (ctx, input) => this.#run(ctx, input),
    });
    const woken = new WeakMap<DatabaseTransaction, Set<string>>();
    records.onProjectionChange((tx, change) => {
      if (change.kind !== 'account' || !change.identityAnchor) return;
      const { sourceId, identifier } = change.identityAnchor;
      if (!userRef.safeParse(identifier).success) return;
      let sources = woken.get(tx);
      if (!sources) woken.set(tx, (sources = new Set()));
      if (sources.has(sourceId)) return;
      sources.add(sourceId);
      const current = readCycle(tx.db, sourceId);
      // A running profile pass already scans appended accounts. After it
      // hands off to VIP, it won't scan again unless we resume from its cursor.
      if (current?.phase !== 'idle' && current?.phase !== 'vip') return;
      const next = { ...current, phase: 'profiles' as const };
      this.#save(tx, next);
      this.#enqueue(tx, next);
    });
    jobs.registerRecovery((tx) => this.configure(tx));
  }

  configure(tx: DatabaseTransaction, restart = false) {
    const binding = this.session.binding(tx.db);
    if (!binding) {
      const disconnected = readSlackSource(tx.db);
      const persisted = disconnected && readCycle(tx.db, disconnected.id);
      const caption = this.caption(tx.db);
      if (disconnected && persisted && persisted.caption !== caption) {
        this.#selection(
          tx,
          {
            record: disconnected,
            slot: '',
            accessGeneration: 0,
            membershipFence: 0,
          },
          null,
          reserveObservation(tx, disconnected.id),
          true,
        );
        this.#save(tx, {
          ...persisted,
          caption,
          field: null,
          phase: 'fields',
          generation: persisted.generation + 1,
        });
      }
      return;
    }
    const sourceId = binding.record.id;
    this.jobs.unblock(tx, 'slack-participant-auth');
    const caption = this.caption(tx.db),
      key = digest(binding);
    const old = readCycle(tx.db, sourceId),
      now = this.session.now();
    if (!old || old.binding !== key || old.caption !== caption || restart) {
      if (old && (old.caption !== caption || old.binding !== key))
        this.#selection(
          tx,
          binding,
          null,
          reserveObservation(tx, sourceId),
          true,
        );
      const next = {
        sourceId,
        binding: key,
        caption,
        generation: (old?.generation ?? 0) + 1,
        nextDue: now,
        phase: 'fields' as const,
        field:
          old?.caption === caption && old.binding === key ? old.field : null,
        selectionSequence: 0,
        scanAfter: 0,
      };
      this.#save(tx, next);
      this.#enqueue(tx, next);
    } else if (!this.jobs.hasObligation(tx, job + ':' + sourceId))
      this.#enqueue(tx, old, old.phase === 'idle' ? old.nextDue : now);
  }
  #enqueue(tx: DatabaseTransaction, cycle: Cycle, at = this.session.now()) {
    this.jobs.enqueueAt(
      tx,
      {
        type: job,
        // A cycle is one short job at a time, re-queued after every step.
        // At the default base priority each step waits behind whatever
        // per-row catch-up is queued (grouping, lifecycle, attention), so a
        // cycle after an import took many seconds. Running first among
        // background jobs cannot starve them: there is only ever one.
        priority: this.jobs.tuning.maxBasePriority,
        key: job + ':' + cycle.sourceId,
        payload: { sourceId: cycle.sourceId, generation: cycle.generation },
      },
      at,
    );
  }
  #save(tx: DatabaseTransaction, cycle: Cycle) {
    tx.db
      .insert(type)
      .values(cycle)
      .onConflictDoUpdate({ target: type.sourceId, set: cycle })
      .run();
  }
  #observe(
    tx: DatabaseTransaction,
    binding: SlackBinding,
    id: string,
    key: string,
    sequence: number,
    value: Parameters<CommonRecords['evidence']>[1]['assertion'],
  ) {
    this.records.evidence(tx, {
      sourceId: binding.record.id,
      subject: { sourceId: binding.record.id, identifier: id },
      subjectKind: 'account',
      factKey: key,
      visibility: { viewer: binding.record.identity.slackUserId },
      sourceVersion: { kind: 'snapshot', sequence },
      assertion: value,
    });
  }
  #selection(
    tx: DatabaseTransaction,
    binding: SlackBinding,
    field: string | null,
    sequence: number,
    invalidate: boolean,
  ) {
    if (invalidate) {
      const profiles = tx.db
        .select({ id: sourceEvidence.subjectIdentifier })
        .from(sourceEvidence)
        .where(
          and(
            eq(sourceEvidence.sourceId, binding.record.id),
            eq(sourceEvidence.subjectSourceId, binding.record.id),
            eq(sourceEvidence.factKey, managerKey),
            eq(sourceEvidence.current, true),
          ),
        )
        .all();
      // The null selection fences every old profile, including a field selected again later.
      this.#observe(
        tx,
        binding,
        binding.record.identity.slackUserId,
        selfFieldKey,
        sequence,
        field === null
          ? {
              state: 'asserted',
              value: {
                kind: 'slack-manager-field',
                field,
                at: this.session.now(),
              },
            }
          : { state: 'withdrawn' },
      );
      for (const { id } of profiles)
        this.#observe(tx, binding, id, managerKey, sequence, {
          state: 'withdrawn',
        });
      if (field !== null) sequence = reserveObservation(tx, binding.record.id);
    }
    this.#observe(
      tx,
      binding,
      binding.record.identity.slackUserId,
      selfFieldKey,
      sequence,
      {
        state: 'asserted',
        value: { kind: 'slack-manager-field', field, at: this.session.now() },
      },
    );
  }
  #profile(
    tx: DatabaseTransaction,
    binding: SlackBinding,
    id: string,
    field: string,
    manager: string | null,
    sequence: number,
  ) {
    this.#observe(tx, binding, id, managerKey, sequence, {
      state: 'asserted',
      value: { kind: 'slack-manager', field, manager, at: this.session.now() },
    });
  }
  #account(db: ReadDatabase, sourceId: string, identifier: string) {
    return db
      .select({
        ...getTableColumns(sourceAccounts),
        accessVisible: sourceAccountAccess.visible,
        accessVersion: sourceAccountAccess.sourceVersion,
      })
      .from(sourceAccounts)
      .leftJoin(
        sourceAccountAccess,
        and(
          eq(sourceAccountAccess.accountId, sourceAccounts.id),
          eq(sourceAccountAccess.viewer, 'local'),
        ),
      )
      .where(
        and(
          eq(sourceAccounts.sourceId, sourceId),
          eq(sourceAccounts.identifier, identifier),
        ),
      )
      .get();
  }
  #accountVisible(db: ReadDatabase) {
    return notExists(
      db
        .select({ id: sourceAccountAccess.accountId })
        .from(sourceAccountAccess)
        .where(
          and(
            eq(sourceAccountAccess.accountId, sourceAccounts.id),
            eq(sourceAccountAccess.viewer, 'local'),
            eq(sourceAccountAccess.visible, false),
          ),
        ),
    );
  }
  observeMember(tx: DatabaseTransaction, member: Member, sequence: number) {
    const binding = this.session.binding(tx.db);
    if (!binding) return;
    const current = readCycle(tx.db, binding.record.id);
    if (!current?.field || current.binding !== digest(binding)) return;
    const subject = this.#account(tx.db, binding.record.id, member.id);
    if (subject?.accessVisible === false || subject?.kind !== 'person') return;
    const value = profileValue(
      member.profile?.fields,
      current.field,
      'directory',
    );
    if (value !== undefined && sequence > current.selectionSequence)
      this.#profile(tx, binding, member.id, current.field, value, sequence);
    if (current.phase === 'idle' && value === undefined) {
      const discovered = tx.db
        .select({ ordinal: rowid })
        .from(sourceAccounts)
        .where(
          and(
            eq(sourceAccounts.sourceId, binding.record.id),
            eq(sourceAccounts.identifier, member.id),
          ),
        )
        .get();
      if (discovered && discovered.ordinal > current.scanAfter) {
        const next = { ...current, phase: 'profiles' as const };
        this.#save(tx, next);
        this.#enqueue(tx, next);
      }
    }
  }
  #nextAccount(db: ReadDatabase, binding: SlackBinding, cycle: Cycle) {
    return db
      .select({ ordinal: rowid, id: sourceAccounts.identifier })
      .from(sourceAccounts)
      .where(
        and(
          eq(sourceAccounts.sourceId, cycle.sourceId),
          or(
            cycle.field ? eq(sourceAccounts.kind, 'person') : undefined,
            and(
              eq(sourceAccounts.kind, 'unknown'),
              or(
                and(
                  isNull(sourceAccounts.name),
                  isNull(sourceAccounts.nameObservation),
                ),
                and(
                  isNull(sourceAccounts.photo),
                  isNull(sourceAccounts.photoObservation),
                ),
              ),
            ),
          ),
          or(
            isNull(sourceAccounts.deactivated),
            ne(sourceAccounts.deactivated, true),
          ),
          this.#accountVisible(db),
          gt(rowid, cycle.scanAfter),
          or(
            isNull(sourceAccounts.homeWorkspace),
            eq(
              sourceAccounts.homeWorkspace,
              binding.record.identity.workspaceId,
            ),
          ),
        ),
      )
      .orderBy(asc(rowid))
      .limit(1)
      .get();
  }
  #seenProfile(db: ReadDatabase, cycle: Cycle, id: string) {
    const current = db
      .select({ row: sourceEvidence, seen: sourceEvidenceObservations.version })
      .from(sourceEvidence)
      .leftJoin(
        sourceEvidenceObservations,
        eq(sourceEvidenceObservations.evidenceId, sourceEvidence.id),
      )
      .where(
        and(
          eq(sourceEvidence.sourceId, cycle.sourceId),
          eq(sourceEvidence.subjectSourceId, cycle.sourceId),
          eq(sourceEvidence.subjectIdentifier, id),
          eq(sourceEvidence.factKey, managerKey),
          eq(sourceEvidence.current, true),
        ),
      )
      .get();
    const sequence = current?.seen ?? current?.row.sourceVersion;
    return (
      sequence?.kind === 'snapshot' &&
      sequence.sequence > cycle.selectionSequence
    );
  }

  async #run(ctx: JobContext, input: { sourceId: string; generation: number }) {
    const binding = ctx.read((db) => this.session.binding(db));
    if (!binding) return blocked('slack-participant-auth');
    const current = ctx.read((db) => readCycle(db, input.sourceId));
    if (
      !current ||
      binding.record.id !== input.sourceId ||
      current.generation !== input.generation ||
      current.binding !== digest(binding) ||
      current.caption !== ctx.read(this.caption)
    )
      return;
    const unchanged = (db: ReadDatabase) => {
      const latest = readCycle(db, input.sourceId);
      return (
        latest?.generation === current.generation &&
        latest.phase === current.phase &&
        latest.scanAfter === current.scanAfter &&
        this.caption(db) === current.caption
      );
    };
    const commit = (effect: (tx: DatabaseTransaction) => void) =>
      ctx.commitIfCurrent(
        {
          accessIntact: (db) => this.session.current(db, binding),
          inputsUnchanged: unchanged,
          notSuperseded: unchanged,
        },
        effect,
      );
    const advance = (
      tx: DatabaseTransaction,
      delta: Partial<Cycle>,
      at?: number,
    ) => {
      const next = { ...current, ...delta };
      this.#save(tx, next);
      this.#enqueue(tx, next, at);
    };
    if (current.phase === 'idle') {
      if (current.nextDue > this.session.now()) return defer(current.nextDue);
      commit((tx) =>
        advance(tx, {
          phase: 'fields',
          generation: current.generation + 1,
          scanAfter: 0,
        }),
      );
      return;
    }
    if (current.phase === 'vip') {
      const reader = this.vip;
      const observed = reader ? await reader(binding.record, ctx.signal) : null;
      commit((tx) => {
        if (observed) this.#applyVip(tx, binding, observed);
        const due = this.session.now() + this.interval;
        advance(tx, { phase: 'idle', nextDue: due }, due);
      });
      return;
    }
    let result: Outcome;
    if (current.phase === 'fields') {
      result = await this.session.read(
        ctx.call,
        binding,
        { method: 'team.profile.get' },
        unchanged,
      );
      if (result.kind === 'blocked') return blocked('slack-participant-auth');
      if (result.kind === 'wait') return defer(result.until);
      const { outcome, sequence } = result;
      if (
        (outcome.kind === 'page' &&
          outcome.page.method === 'team.profile.get') ||
        outcome.kind === 'restricted'
      ) {
        const field =
          outcome.kind === 'page' && outcome.page.method === 'team.profile.get'
            ? matchManagerField(outcome.page.fields, current.caption)
            : null;
        commit((tx) => {
          this.#selection(
            tx,
            binding,
            field,
            sequence,
            current.field !== field,
          );
          advance(tx, {
            field,
            selectionSequence: sequence,
            phase: field ? 'self' : 'profiles',
            scanAfter: 0,
          });
        });
      } else {
        // An unavailable attempt is not evidence of removal. Retry on the next cycle.
        commit((tx) => advance(tx, { phase: 'vip' }));
      }
      return;
    }
    const self = binding.record.identity.slackUserId;
    const target =
      current.phase === 'self'
        ? { id: self, ordinal: 0 }
        : ctx.read((db) => this.#nextAccount(db, binding, current));
    if (!target) {
      commit((tx) => {
        if (current.nextDue > this.session.now())
          advance(tx, { phase: 'idle' }, current.nextDue);
        else advance(tx, { phase: 'vip' });
      });
      return;
    }
    const field = current.field;
    const next = { phase: 'profiles' as const, scanAfter: target.ordinal };
    const account = ctx.read((db) =>
      this.#account(db, input.sourceId, target.id),
    );
    const readManager =
      field &&
      (account?.kind === 'person' || (target.id === self && !account)) &&
      !ctx.read((db) => this.#seenProfile(db, current, target.id));
    const readDisplay =
      account?.kind === 'unknown' &&
      ((account.name === null && !account.nameObservation) ||
        (account.photo === null && !account.photoObservation));
    if (
      (current.phase === 'profiles' && target.id === self && field) ||
      !(readManager || readDisplay) ||
      account?.accessVisible === false ||
      !userRef.safeParse(target.id).success
    ) {
      commit((tx) => advance(tx, next));
      return;
    }
    result = await this.session.read(
      ctx.call,
      binding,
      { method: 'users.profile.get', user: target.id },
      unchanged,
    );
    if (result.kind === 'blocked') return blocked('slack-participant-auth');
    if (result.kind === 'wait') return defer(result.until);
    const { outcome, sequence } = result;
    commit((tx) => {
      const latest = this.#account(tx.db, input.sourceId, target.id);
      const sameAccess =
        latest?.accessVisible !== false &&
        isDeepStrictEqual(
          account?.accessVersion ?? null,
          latest?.accessVersion ?? null,
        );
      const sameTarget =
        sameAccess &&
        account?.id === latest?.id &&
        account?.materialVersion === latest?.materialVersion &&
        isDeepStrictEqual(account?.sourceVersion, latest?.sourceVersion);
      const profile =
        outcome.kind === 'page' && outcome.page.method === 'users.profile.get'
          ? outcome.page.profile
          : undefined;
      if (profile && latest && sameTarget) {
        this.records.account(
          tx,
          {
            sourceId: input.sourceId,
            identifier: target.id,
            sourceVersion: { kind: 'snapshot', sequence },
            observation: 'profile',
            name: profile.display_name || profile.real_name || undefined,
            photo: profilePhoto.safeParse(profile.image_192).data,
          },
          this.session.now(),
        );
      }
      if (
        readManager &&
        sameAccess &&
        field &&
        (latest?.kind === 'person' || (target.id === self && !latest))
      ) {
        const value = profile
          ? profileValue(profile.fields, field, 'dedicated')
          : outcome.kind === 'restricted'
            ? null
            : undefined;
        if (value !== undefined)
          this.#profile(tx, binding, target.id, field, value, sequence);
      }
      advance(tx, next);
    });
  }
  #applyVip(
    tx: DatabaseTransaction,
    binding: SlackBinding,
    observed: Awaited<ReturnType<VipReader>>,
  ) {
    const parsed = z
      .strictObject({
        complete: z.boolean(),
        members: z.array(userRef).max(10000),
        removed: z.array(userRef).max(10000).optional(),
      })
      .safeParse(observed);
    if (!parsed.success) return;
    const sequence = reserveObservation(tx, binding.record.id);
    const present = new Set(parsed.data.members),
      removed = new Set(parsed.data.removed ?? []);
    if ([...present].some((id) => removed.has(id))) return;
    if (parsed.data.complete)
      for (const { id } of tx.db
        .select({ id: sourceEvidence.subjectIdentifier })
        .from(sourceEvidence)
        .where(
          and(
            eq(sourceEvidence.sourceId, binding.record.id),
            eq(sourceEvidence.subjectSourceId, binding.record.id),
            eq(sourceEvidence.factKey, vipKey),
            eq(sourceEvidence.current, true),
          ),
        )
        .all())
        if (!present.has(id)) removed.add(id);
    for (const id of present)
      this.#observe(tx, binding, id, vipKey, sequence, {
        state: 'asserted',
        value: { kind: 'slack-vip', at: this.session.now() },
      });
    for (const id of removed)
      this.#observe(tx, binding, id, vipKey, sequence, { state: 'withdrawn' });
  }
}
