import { prepareConversationRead } from './view-rest.js';
import { RestBody } from './live/rest-body.js';
import { encodeMarker } from './live/marker.js';
import { attentionLive } from './attention-live.js';
import { LiveProviders } from './live/providers.js';
import { renderBatch } from './live/replay.js';
import {
  browseInputPage,
  browseInputRevision,
  readLogHead,
  type ReadDatabase,
} from '@accomplice/store';
import { attachConversationViews } from './view-writer.js';
import {
  viewIds,
  viewMembers,
  viewOwner,
  viewSettled,
  viewChange,
} from '@accomplice/views';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { afterEach, expect, test, vi } from 'vitest';
import {
  Attention,
  AttentionJudgments,
  attentionActionReadable,
  readAttentionHistory,
  type AttentionCommand,
} from '@accomplice/attention';
import {
  attentionActionResult,
  conversationAsks,
  extendedItemAttention,
  routes,
  validateReply,
} from '@accomplice/contract';
import {
  Conversations,
  componentOf,
  conversationIntroductionPosition,
  currentConversationBinding,
  currentConversationPublication,
  currentConversationPlace,
  registerConversationTuning,
  rowMaterial,
  rowItemId,
} from '@accomplice/conversations';
import { blocked, Jobs, modelInputWait } from '@accomplice/jobs';
import { AiCheckRetries } from './ai-check-retry.js';
import { callBasis } from './ai-runtime.js';
import { readIncompleteChecks } from './ai-incomplete-checks.js';
import { Lifecycle, registerLifecycleTuning } from '@accomplice/lifecycle';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  monotonicMilliseconds,
  registerSourceChanges,
  slackAccessOpen,
  slackHistoryRuns,
  slackLiveState,
  writeSlackConnection,
  writeSourceHealth,
  type MessageVersion,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  executeAction,
  pruneActionReceipts,
  ConfigurationStore,
  NamespaceRegistry,
  SecretMetadata,
} from '@accomplice/store';
import { resolveCheck } from '@accomplice/ai';
import { AiWriter } from './ai-writer.js';
import { aiSetup, chooseModel } from './ai-setup.test-support.js';
import { actionIdentity, errorReply } from './actions.js';
import { type AskTurn, type PolicyTurn } from './grouping.test-support.js';

const epoch = 1_800_000_000_000;
const viewer = 'UPRIYA';
const asker = 'UENGINEER';
const sourceId = 'attention-test';
const identity = (identifier: string) => ({ sourceId, identifier });
const timestamp = (ms: number) => (ms / 1000).toFixed(6);
const pending = { state: 'pending', stale: false, checking: false };
const timers = (ms = 5_100) => vi.advanceTimersByTimeAsync(ms);
const noGroups = async () => blocked('fixture-disabled');
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  try {
    for (const dispose of cleanup.splice(0).reverse()) await dispose();
  } finally {
    vi.useRealTimers();
  }
});

function judgment(turn: AskTurn) {
  const outstanding = turn.prior.filter(
    ({ status }) => status === 'outstanding',
  );
  const reply = turn.messages.find(({ id }) => id === turn.triggeringReply);
  const handledDecision = (
    askId: string,
    reason: string,
    ...witnessMessageIds: string[]
  ) => ({
    askId,
    reason,
    witnessMessageIds,
  });
  if (reply) {
    return {
      decisions: outstanding.map((ask) =>
        reply.text === 'Five customers'
          ? {
              status: 'handled',
              ...handledDecision(ask.id, 'answered-by-user', reply.id),
            }
          : { status: 'kept', askId: ask.id },
      ),
    };
  }
  const remaining = [];
  const handled = [];
  for (const intro of turn.messages) {
    if (!intro.text?.startsWith('Request: ')) continue;
    const labels = intro.text.slice(9).split('; ');
    const existing = turn.prior.filter(
      ({ introducingMessageId }) => introducingMessageId === intro.id,
    );
    for (const [index, label] of labels.entries()) {
      const prior =
        existing.find((ask) => ask.text === label) ?? existing[index];
      const witnesses = turn.messages.filter(
        ({ text }) => text === 'Handled: ' + label,
      );
      const reversal = turn.messages.find(
        ({ text }) => text === 'Reopened: ' + label,
      );
      if (witnesses.length && !reversal && prior) {
        handled.push(
          handledDecision(
            prior.id,
            witnesses[0]!.own ? 'answered-by-user' : 'answered-by-other',
            ...witnesses.map(({ id }) => id),
          ),
        );
      } else if (
        prior?.status !== 'handled' ||
        prior.handlingNeedsReview ||
        reversal
      ) {
        remaining.push({
          kind: 'decision',
          askerId: intro.author,
          introducingMessageId: intro.id,
          supportingMessageIds: [reversal?.id ?? intro.id],
          text: label,
          existingAskId: prior?.id ?? null,
        });
      }
    }
  }
  return { outstanding: remaining, handled };
}

function fixture(
  filename = ':memory:',
  existingPeople?: Map<string, string>,
  trackModels = false,
  withJudgments: boolean | 'scripted' = false,
  liveViews = false,
  withGrouping = false,
  replyFailure?: 'next-day' | 'stopped',
) {
  if (!vi.isFakeTimers()) {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(epoch);
  }
  const db = new ApplicationDatabase(filename);
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db, {
    random: () => 0,
    clock: {
      now: Date.now,
      timer(delay, run) {
        const timer = setTimeout(run, delay);
        return () => clearTimeout(timer);
      },
    },
  });
  const retries = replyFailure && new AiCheckRetries(jobs, Date.now);
  if (replyFailure) chooseModel(db);
  const replyModel = replyFailure
    ? db.read((read) => resolveCheck(read, 'ask-reply').selected)
    : undefined;
  if (retries) retries.register();
  const calls: AskTurn[] = [];
  const sharedCalls: string[] = [];
  const policyCalls: PolicyTurn[] = [];
  let script: (input: AskTurn) => unknown | Promise<unknown> = judgment;
  let betweenCaptureAndDispatch: (() => void) | undefined;
  let needsSetup = false;
  let judgments: AttentionJudgments | undefined;
  let onJudgment: ((outcome: string) => void) | undefined;
  const properties = new Properties(db, jobs, {
    onMaterialLost: (tx, refs, deletion) => {
      attention.materialLost(tx, refs, deletion);
      judgments?.materialLost(tx, refs);
    },
    onMaterialChanged: (tx, ref) => judgments?.materialChanged(tx, ref),
  });
  const records = new CommonRecords(db, properties, jobs);
  properties.registerItemKind('participant', ({ itemId }) => 'actor:' + itemId);
  const people =
    existingPeople ??
    new Map(
      [viewer, asker, 'UCOLLEAGUE', 'UBOSS'].map((account) => [
        account,
        randomUUID(),
      ]),
    );
  const author = (_db: unknown, account: { identifier: string }) => {
    const id = people.get(account.identifier);
    return id
      ? { id, kind: 'person' as const, material: ['actor:' + id] }
      : undefined;
  };
  const registry = new NamespaceRegistry();
  registerConversationTuning(registry);
  registerLifecycleTuning(registry);
  const config = new ConfigurationStore(db, registry);
  const formation = new Conversations(
    db,
    jobs,
    records,
    properties,
    config,
    author,
    Date.now,
    withGrouping ? { judge: noGroups } : undefined,
    {
      generate: trackModels
        ? async (_job, task, _prompt, schema) => {
            sharedCalls.push(task);
            return {
              kind: 'result',
              value: schema.parse({
                title: 'Fixture',
                summary: 'Fixture summary',
                state: 'Open',
                outcome: null,
                mover: [],
                progress: null,
              }),
              provenance: {
                task,
                provider: 'scripted',
                model: 'fixture',
                profileRevision: 1,
                profileId: 'fast',
              },
            };
          }
        : noGroups,
      priority: () => 0,
    },
  );
  const attention = new Attention(db, properties, jobs, {
    prepareProjection: (tx, who) => formation.prepareProjection(tx, who),
    author,
    profile: () => ({
      accounts: [identity(viewer)],
      self: people.get(viewer)!,
      manager: people.get('UBOSS')!,
      material: [...people.values()].map((id) => 'actor:' + id),
    }),
    retireReplyRetry: (tx, key, id) => {
      if (retries) retries.retireCarrier(tx, key, id);
    },
    stoppedReplyRetry: (read, key, id) =>
      !!retries && retries.stoppedCarrier(read, key, id),
    async generate(job, prompt, schema, guards, _payload, validate) {
      betweenCaptureAndDispatch?.();
      const held = job.read(guards.dispatchBlock);
      if (held) return blocked(held);
      if (needsSetup) return blocked('fixture-ai-needs-setup:attention');
      const input = JSON.parse(prompt.split('\n').at(-1)!) as AskTurn;
      if (retries && replyFailure && input.triggeringReply) {
        const inference = { kind: 'language', prompt, jsonSchema: {} } as const;
        const basis = callBasis(
          job.job,
          'attention',
          replyModel!.revision.id,
          inference,
        );
        const existing = job.read((read) => retries.block(read, basis));
        if (existing) return blocked(existing);
        const address = formation.addressOf(input.triggeringReply, viewer)!;
        calls.push(input);
        db.transaction((tx) => {
          const request = {
            id: job.job.attemptId,
            job: job.job,
            task: 'attention' as const,
            revisionId: replyModel!.revision.id,
            recipe: 'ask-reply' as const,
            inference,
            basis,
            owner: { address, source: sourceId, viewer },
          };
          retries.start(
            tx,
            request,
            replyModel!.connection.id,
            String(replyModel!.connection.activeBinding),
            1,
          );
          retries.finish(tx, request, {
            kind: replyFailure,
            reason: replyFailure === 'stopped' ? 'rejected' : 'unreadable',
          });
        });
        return blocked(modelInputWait(basis.logicalKey));
      }
      calls.push(input);
      const result = schema.parse(await script(input));
      if (!validate(result)) throw new Error('Fixture supplied invalid asks');
      return {
        kind: 'result',
        value: result,
        provenance: {
          provider: 'scripted',
          task: 'asks',
          model: 'fixture',
          profileRevision: 1,
          profileId: 'fast',
        },
      };
    },
  });
  const lifecycle =
    trackModels || withJudgments === 'scripted'
      ? new Lifecycle(db, properties, jobs, config, records, {
          now: Date.now,
          priority: () => 0,
          author,
          prepareProjection: (tx, who) => formation.prepareProjection(tx, who),
          reconsider() {},
          onActivitiesChanged: (tx, address) =>
            judgments?.inputsChanged(tx, address),
          async fetchOriginal() {
            return { status: 'retryable' };
          },
          async generate(_job, _prompt, schema) {
            sharedCalls.push('outcome-evidence');
            return {
              kind: 'result',
              value: schema.parse({
                verdict: 'unsettled',
                witnesses: [],
                reason: 'No confirmation',
              }),
              provenance: {
                task: 'outcome-evidence',
                provider: 'scripted',
                model: 'fixture',
                profileRevision: 1,
                profileId: 'fast',
              },
            };
          },
        })
      : undefined;
  formation.observeProjection({
    admitNewMessages: (tx, ids, reshaped) =>
      lifecycle?.admitNewMessages(tx, ids, reshaped),
    reconcile(tx, change) {
      lifecycle?.reconcile(tx, change);
      attention.reconcile(tx, change);
    },
    project: (tx, address) => lifecycle?.project(tx, address) ?? {},
    projectAsks: (tx, address) => attention.project(tx, address),
    wakeSource(tx, sourceId) {
      lifecycle?.wakeSource(tx, sourceId);
      attention.wakeSource(tx, sourceId);
    },
    seed(tx) {
      lifecycle?.seed(tx);
      attention.seed(tx);
    },
  });
  if (withJudgments) {
    judgments = new AttentionJudgments(db, properties, jobs, attention, {
      now: Date.now,
      onOutcome: (outcome) => onJudgment?.(outcome),
      prepare: (tx, who) => formation.prepareProjection(tx, who),
      author,
      profile: () => ({
        accounts: [identity(viewer)],
        self: people.get(viewer)!,
        manager: people.get('UBOSS')!,
        material: [...people.values()].map((id) => 'actor:' + id),
      }),
      activities(tx, binding, address) {
        const values = [];
        const support = [];
        for (const [id, activity] of lifecycle?.visibleActivities(
          tx,
          binding,
          address,
        ) ?? []) {
          const actor = activity.actor && author(tx.db, activity.actor);
          values.push({
            id,
            addedViewer: activity.addedViewer,
            actor: actor
              ? {
                  id: actor.id,
                  kind: actor.kind,
                  own: actor.id === people.get(viewer),
                }
              : null,
          });
          support.push(...activity.support);
        }
        return { values, support };
      },
      topics: () => ({ values: [], revision: 1, material: [] }),
      placeRows: (db, binding, identifier, page) =>
        formation.rowsForPlace(db, binding.viewer, identity(identifier), page),
      async generate(_job, prompt, schema) {
        if (withJudgments !== 'scripted')
          throw new Error('Model must stay blocked');
        const turn = JSON.parse(prompt.split('\n').at(-1)!) as PolicyTurn;
        policyCalls.push(turn);
        const witness =
          turn.messages.find(({ text }) => text?.startsWith('Detail:')) ??
          turn.messages[0];
        return {
          kind: 'result',
          value: schema.parse({
            decisions: turn.rules.flatMap(({ id, askIds }) =>
              askIds.map((askId) => ({
                ruleId: id,
                askId,
                matched: id === 'question-back',
                messageIds: witness ? [witness.id] : [],
              })),
            ),
          }),
          provenance: {
            provider: 'scripted',
            model: 'scripted-model',
            profileId: 'fast',
            profileRevision: 2,
          },
        };
      },
    });
    formation.observeProjection(judgments);
    records.onProjectionChange((tx, change) => {
      if (change.kind === 'message' && change.change === 'new')
        judgments?.actions.acceptMessage(tx, change.id);
    });
  }
  if (!existingPeople)
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        sourceId,
        {
          workspaceId: 'T1',
          workspaceName: 'Ask test',
          workspaceDomain: 'test',
          appId: 'A1',
          slackUserId: viewer,
          slackUserDisplayName: null,
          grantedScopes: [],
        },
        epoch,
        false,
      );
      writeSourceHealth(tx, sourceId, initialHealth(epoch), epoch);
      for (const id of people.values()) {
        properties.materialAccessGained(tx, ['actor:' + id]);
        properties.materialChanged(tx, 'actor:' + id, 1);
      }
    });
  if (withJudgments === 'scripted' && !existingPeople) {
    const setup = aiSetup(db);
    setup.key('fixture-key');
    setup.connect('scripted-attention', 'scripted-model', {
      baseAddress: 'https://synthetic.invalid/v1',
      credentialId: 'fixture-key',
      allowInsecureLoopback: false,
    });
    setup.configure({ main: 'scripted-attention', enabled: true });
  }
  const ai =
    withJudgments === 'scripted'
      ? new AiWriter(db, new SecretMetadata(db), jobs, () => null)
      : undefined;
  let releaseShared = Promise.withResolvers<void>();
  jobs.defineJobType({
    type: 'fixture.shared',
    payload: z.strictObject({}),
    priorityClass: 'normal',
    debounceMs: 0,
    maxWaitMs: 0,
    onLeaseExpired: 'dead',
    retry: { kind: 'never' },
    async handler() {
      await releaseShared.promise;
      return blocked('fixture-shared-ended');
    },
  });
  const viewWriter = liveViews
    ? attachConversationViews(db, jobs, formation, records)
    : undefined;
  formation.initialize();
  properties.seal();
  jobs.start();
  let closing: Promise<void> | undefined;
  const shutdown = () =>
    (closing ??= (async () => {
      releaseShared.resolve();
      const stopped = jobs.stop();
      await timers(10);
      await stopped;
      db.close();
    })());
  cleanup.push(shutdown);

  const access = (place: string, visible: boolean, sequence = 1) =>
    db.transaction((tx) =>
      records.access(
        tx,
        {
          place: identity(place),
          viewer,
          visible,
          sourceVersion: { kind: 'snapshot', sequence },
        },
        Date.now(),
      ),
    );
  function place(id: string, privatePlace: boolean | 'dm' = false) {
    access(id, true);
    db.transaction((tx) =>
      records.place(
        tx,
        {
          ...identity(id),
          type:
            privatePlace === 'dm'
              ? 'dm'
              : privatePlace
                ? 'private-channel'
                : 'channel',
          link: null,
          name: id,
          sourceVersion: { kind: 'snapshot', sequence: 1 },
        },
        Date.now(),
        viewer,
      ),
    );
  }
  function gate(held: boolean, heartbeat = false) {
    db.transaction((tx) => {
      const wall = heartbeat ? Date.now() : null;
      const mono = heartbeat ? monotonicMilliseconds() : null;
      tx.db
        .insert(slackLiveState)
        .values({
          sourceId,
          binding: 'test-binding',
          accessGeneration: 0,
          held,
          opening: wall,
          confirmed: wall,
          confirmedMono: mono,
        })
        .onConflictDoUpdate({
          target: slackLiveState.sourceId,
          set: { held, opening: wall, confirmed: wall, confirmedMono: mono },
        })
        .run();
      records.setSourceGate(tx, sourceId, held, wall, mono);
    });
  }
  function post(
    channel: string,
    offset: number,
    text: string,
    account = asker,
    parent?: number,
    sourceVersion: MessageVersion = { kind: 'original' },
    abort = false,
  ) {
    const at = epoch + offset;
    return db.transaction((tx) => {
      const saved = records.message(
        tx,
        {
          ...identity(channel + '/' + timestamp(at)),
          author: identity(account),
          place: identity(channel),
          sourceTime: at,
          timestamp: timestamp(at),
          link: null,
          sourceVersion,
          ...(parent === undefined
            ? {}
            : { parent: identity(channel + '/' + timestamp(epoch + parent)) }),
          ...(sourceVersion.kind === 'deleted'
            ? {}
            : {
                markup: { text, mentions: [], links: [], references: [] },
                body: {
                  original: { text },
                  normalize: () => ({
                    markdown: text,
                    translation: { occurrences: [] },
                    context: {},
                  }),
                },
              }),
        },
        Date.now(),
        viewer,
      );
      if (abort)
        db.beforeCommit(tx, () => {
          throw new Error('fixture rollback');
        });
      return saved.id;
    });
  }
  const address = (id: string) => formation.addressOf(id, viewer)!;
  const read = (id: string) =>
    db.transaction((tx) => {
      const body = formation.readInstallation(tx, id, false, false, true);
      if (body.kind !== 'row') throw new Error('Expected current row');
      return conversationAsks.parse(
        'asks' in body.row.properties ? body.row.properties.asks : undefined,
      );
    });
  const merge = (left: string, right: string) => {
    const a = db.read((read) => componentOf(read, left))!;
    const b = db.read((read) => componentOf(read, right))!;
    const proof = db.transaction((tx) =>
      [left, right].map((id) =>
        properties.captureMaterial(tx, 'source-message:' + id),
      ),
    );
    return formation.merge([a, b], [{ left: a, right: b, bundles: [proof] }]);
  };
  const joinWith = (left: string, right: string, witness: string) => {
    const [a, b, p] = [left, right, witness].map((id) =>
      db.read((r) => componentOf(r, id))!,
    );
    const proof = db.transaction((tx) => [
      properties.captureMaterial(tx, 'source-message:' + witness),
    ]);
    return formation.merge(
      [a!, b!, p!],
      [
        { left: p!, right: a!, bundles: [proof] },
        { left: p!, right: b!, bundles: [proof] },
      ],
    );
  };
  const joinBundles = (left: string, right: string, witnesses: string[]) => {
    const a = db.read((read) => componentOf(read, left))!;
    const b = db.read((read) => componentOf(read, right))!;
    const bundles = db.transaction((tx) =>
      witnesses.map((id) => [
        properties.captureMaterial(tx, 'source-message:' + id),
      ]),
    );
    return formation.merge([a, b], [{ left: a, right: b, bundles }]);
  };
  const split = (from: string, move: string) => {
    const component = db.read((read) => componentOf(read, from))!;
    const proof = db.transaction((tx) => [
      properties.captureMaterial(tx, 'source-message:' + move),
    ]);
    return formation.split(component, [move], [proof]);
  };
  const askJobs = () =>
    db.read((db) =>
      db.all<{
        id: number;
        type: string;
        state: string;
        attempts: number;
        blocked_reason: string | null;
      }>(
        sql`SELECT id,type,state,attempts,blocked_reason FROM jobs WHERE type LIKE 'attention.asks.%' ORDER BY id`,
      ),
    );
  const head = () =>
    db.read(
      (db) =>
        db.get<{ n: number }>(sql`SELECT max(position) AS n FROM change_log`)!
          .n,
    );
  const inspect = () =>
    db.read((db) =>
      db.all(sql`SELECT * FROM attention_ask_row_state ORDER BY row_item_id`),
    );
  return {
    db,
    judgments,
    grouping: formation.grouping,
    viewWriter,
    calls,
    sharedCalls,
    policyCalls,
    credential: (presence: 'present' | 'absent' | 'unavailable') =>
      ai!.observeCredential({ id: 'fixture-key', version: 1, presence }),
    property: (address: string, name: string) =>
      db.read((read) =>
        properties.readValue(
          read,
          { itemKind: 'conversation', itemId: rowItemId(address) },
          name,
        ),
      ),
    onJudgment: (observer: ((outcome: string) => void) | undefined) => {
      onJudgment = observer;
    },
    policyResults: () =>
      db.read((db) =>
        db.all(
          sql`SELECT * FROM attention_unstructured_results ORDER BY item_id`,
        ),
      ),
    policyJobs: () =>
      db.read((db) =>
        db.all<{ type: string; state: string; priority_class: string }>(sql`
      SELECT * FROM jobs WHERE type IN ('attention.judge', 'attention.judge.background', 'attention.unstructured',
        'attention.unstructured.background', 'attention.sweep') ORDER BY id`),
      ),
    records,
    profileChanged: () =>
      db.transaction((tx) => attention.profileChanged(tx, viewer)),
    place,
    access,
    gate,
    gateOpen: () => db.read((db) => slackAccessOpen(db, sourceId)),
    post,
    address,
    read,
    merge,
    joinWith,
    joinBundles,
    split,
    head,
    askJobs,
    detail: (address: string) =>
      db.transaction((tx) => judgments?.read(tx, rowItemId(address))),
    extended: (address: string) =>
      extendedItemAttention.parse(
        db.transaction((tx) => judgments?.read(tx, rowItemId(address), true)),
      ),
    action: (
      command: AttentionCommand,
      key = randomUUID() as string,
      fault = false,
    ) => {
      const action = actionIdentity(
        key,
        command.route,
        command.params,
        command.body,
      );
      return executeAction(
        db,
        action,
        Date.now,
        (tx) => {
          const result = judgments!.actions.execute(tx, command);
          if (fault)
            db.beforeCommit(tx, () => {
              throw new Error('choice commit failed');
            });
          return result.ok
            ? { status: 200, body: result.value }
            : errorReply(result.code);
        },
        (reply) => validateReply(routes[command.route], reply),
        undefined,
        true,
      );
    },
    history: (address: string) =>
      db.read((snapshot) => readAttentionHistory(snapshot, rowItemId(address))),

    important: (identifier: string, enabled: boolean, rollback = false) =>
      db.transaction((tx) => {
        const binding = currentConversationBinding(tx.db)!;
        const place = currentConversationPlace(tx.db, binding, identifier)!;
        const result = judgments!.importantPlaceChanged(
          tx,
          binding,
          place.id,
          enabled,
        );
        if (rollback) throw new Error('fixture rollback');
        return result;
      }),
    todo: () => db.transaction((tx) => judgments?.todo(tx)),
    inspect,
    rowEvidence: (address: string) =>
      db.transaction((tx) =>
        properties.captureLastKnownMaterial(
          tx,
          rowMaterial(rowItemId(address)),
        ),
      ),
    model: (fn: typeof script) => {
      script = fn;
    },
    beforeDispatch: (fn: (() => void) | undefined) => {
      betweenCaptureAndDispatch = fn;
    },
    setup: (required: boolean) => {
      needsSetup = required;
      if (!required)
        db.transaction((tx) =>
          jobs.unblock(tx, 'fixture-ai-needs-setup:attention'),
        );
    },
    occupyShared: () =>
      db.transaction((tx) => {
        releaseShared = Promise.withResolvers<void>();
        for (let i = 0; i < jobs.tuning.sharedAdmission; i++)
          jobs.enqueue(tx, {
            type: 'fixture.shared',
            key: 'fixture.shared:' + i,
            payload: {},
          });
      }),
    freeShared: () => releaseShared.resolve(),
    people,
    shutdown,
  };
}

async function seedRow(w: ReturnType<typeof fixture>) {
  w.place('CASK');
  const root = w.post('CASK', 1_000, 'Request: Pick the rollout size');
  await timers();
  const address = w.address(root);
  const before = w.read(address);
  if (before.state !== 'set') throw new Error('Expected a settled ask');
  return { address, first: before.value[0]!, before };
}

test('reaction, channel rename, and author name edit leave settled semantic inputs alone', async () => {
  const w = fixture();
  w.db.transaction((tx) => {
    for (const id of [viewer, asker])
      w.records.account(
        tx,
        {
          ...identity(id),
          kind: 'person',
          name: id,
          link: null,
          sourceVersion: { kind: 'snapshot', sequence: 1 },
        },
        Date.now(),
      );
  });
  const { address, first } = await seedRow(w);
  w.post('CASK', 2_000, 'Handled: Pick the rollout size', 'UCOLLEAGUE', 1_000);
  await timers();
  const settled = w.read(address);
  expect(settled).toMatchObject({
    state: 'empty',
    stale: false,
    handled: [{ id: first.id }],
  });
  const jobs = w.askJobs();
  const calls = w.calls.length;
  const metadata = [
    () =>
      w.db.transaction((tx) =>
        w.records.reaction(
          tx,
          identity('CASK/' + timestamp(epoch + 2_000)),
          'thumbsup',
          viewer,
          timestamp(epoch + 3_000),
          2,
          true,
          Date.now(),
          viewer,
        ),
      ),
    () =>
      w.db.transaction((tx) =>
        w.records.place(
          tx,
          {
            ...identity('CASK'),
            type: 'channel',
            link: null,
            name: 'new channel name',
            sourceVersion: { kind: 'snapshot', sequence: 2 },
          },
          Date.now(),
          viewer,
        ),
      ),
    () =>
      w.db.transaction((tx) =>
        w.records.account(
          tx,
          {
            ...identity(asker),
            kind: 'person',
            name: 'new display name',
            link: null,
            sourceVersion: { kind: 'snapshot', sequence: 2 },
          },
          Date.now(),
        ),
      ),
  ];
  for (const edit of metadata) {
    edit();
    await timers();
    expect(w.read(address)).toEqual(settled);
    expect(w.askJobs()).toEqual(jobs);
    expect(w.calls).toHaveLength(calls);
  }
  // A profile evidence notification can still reach the bounded seed if the
  // manager and self identities are unchanged. The fingerprint skips it.
  w.profileChanged();
  await timers();
  expect(w.read(address)).toEqual(settled);
  expect(w.calls).toHaveLength(calls);
});

test('a live reply check settles while history generation is parked', async () => {
  const w = fixture();
  const { address, first } = await seedRow(w);
  w.db.transaction((tx) =>
    tx.db
      .insert(slackHistoryRuns)
      .values({
        id: 'active-import',
        sourceId,
        from: epoch,
        to: epoch + 1,
        depth: 1,
        phase: 'history',
        window: 1,
        windowTo: epoch + 1,
        discoveryComplete: true,
      })
      .run(),
  );
  w.post('CASK', 2_000, 'Five customers', viewer, 1_000);
  expect(w.read(address)).toMatchObject({ state: 'set', checking: true });
  await timers();
  expect(w.read(address)).toMatchObject({
    state: 'empty',
    checking: false,
    handled: [{ id: first.id, handledReason: 'answered-by-user' }],
  });
  expect(
    w.calls.filter(({ triggeringReply }) => !!triggeringReply),
  ).toHaveLength(1);
  expect(w.askJobs()).toContainEqual(
    expect.objectContaining({
      type: 'attention.asks.generate',
      state: 'blocked',
      blocked_reason: 'attention-history-import',
    }),
  );
});

test('a reaction during generation does not spend a second provider call', async () => {
  const w = fixture();
  const barrier = Promise.withResolvers<void>();
  w.model(async (input) => {
    await barrier.promise;
    return judgment(input);
  });
  w.place('CASK');
  const root = w.post('CASK', 1_000, 'Request: Pick the rollout size');
  await timers();
  const address = w.address(root);
  try {
    expect(w.calls).toHaveLength(1);
    w.db.transaction((tx) =>
      w.records.reaction(
        tx,
        identity('CASK/' + timestamp(epoch + 1_000)),
        'thumbsup',
        viewer,
        timestamp(epoch + 3_000),
        2,
        true,
        Date.now(),
        viewer,
      ),
    );
    barrier.resolve();
    await timers();
    expect(w.read(address)).toMatchObject({ state: 'set', stale: false });
    expect(w.calls).toHaveLength(1);
  } finally {
    barrier.resolve();
  }
});

test('a reaction on a reply does not replace its running check', async () => {
  const w = fixture();
  const { address, first } = await seedRow(w);
  const barrier = Promise.withResolvers<void>();
  w.model(async (input) => {
    if (input.triggeringReply) await barrier.promise;
    return judgment(input);
  });
  w.post('CASK', 2_000, 'Five customers', viewer, 1_000);
  await timers(1);
  try {
    expect(
      w.calls.filter(({ triggeringReply }) => triggeringReply),
    ).toHaveLength(1);
    w.db.transaction((tx) =>
      w.records.reaction(
        tx,
        identity('CASK/' + timestamp(epoch + 2_000)),
        'thumbsup',
        asker,
        timestamp(epoch + 3_000),
        2,
        true,
        Date.now(),
        viewer,
      ),
    );
    barrier.resolve();
    await timers(1);
    expect(w.read(address)).toMatchObject({
      state: 'empty',
      checking: false,
      handled: [{ id: first.id }],
    });
    expect(
      w.calls.filter(({ triggeringReply }) => triggeringReply),
    ).toHaveLength(1);
  } finally {
    barrier.resolve();
  }
});

test('upgrading a legacy merge checkpoint hydrates origins without any model calls', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'accomplice-ask-origins-'));
  cleanup.push(async () => rmSync(folder, { recursive: true, force: true }));
  const filename = join(folder, 'personal.sqlite');
  const before = fixture(filename, undefined, true);
  const { first } = await seedRow(before);
  const root = before.post('CASK', 1_000, 'Request: Pick the rollout size');
  before.place('COTHER');
  const second = before.post('COTHER', 1_500, 'Request: Pick the release day');
  before.merge(root, second);
  await timers(125_000);
  const address = before.address(root);
  const settled = before.read(address);
  expect(settled).toMatchObject({
    state: 'set',
    value: [first, { mergeOrigin: true }],
  });
  expect(before.sharedCalls).toEqual(
    expect.arrayContaining(['conversation-properties', 'outcome-evidence']),
  );
  await before.shutdown();
  const legacy = new ApplicationDatabase(filename);
  try {
    legacy.transaction((tx) => {
      tx.db.run(sql`UPDATE conversation_replay SET rows = (
        SELECT json_group_array(json_remove(value, '$.mergeOrigins')) FROM json_each(rows)
      )`);
      tx.db.run(
        sql`UPDATE conversation_projected_members SET merge_origin = NULL`,
      );
      tx.db.run(
        sql`UPDATE conversation_projection_generation SET permission = 'legacy'`,
      );
    });
  } finally {
    legacy.close();
  }
  const after = fixture(filename, before.people, true);
  await timers(125_000);
  expect(after.sharedCalls).toEqual([]);
  expect(after.calls).toEqual([]);
  expect(after.read(address)).toEqual(settled);
  expect(
    after.db.read((db) =>
      db.get(
        sql`SELECT merge_origin FROM conversation_projected_members WHERE message_id = ${second}`,
      ),
    ),
  ).toMatchObject({ merge_origin: expect.any(String) });
});

test('idle hold, heartbeat expiry, and reopen change no ask state, jobs, epochs, or calls', async () => {
  const w = fixture();
  const { address, before } = await seedRow(w);
  const jobs = w.askJobs();
  const position = w.head();
  const evidence = w.rowEvidence(address);
  const calls = w.calls.length;
  w.gate(true);
  expect(w.read(address)).toEqual(before);
  w.gate(false, true);
  expect(w.gateOpen()).toBe(true);
  await timers(21_000);
  expect(w.gateOpen()).toBe(false);
  expect(w.read(address)).toEqual(before);
  w.gate(false);
  await timers();
  expect(w.read(address)).toEqual(before);
  expect(w.rowEvidence(address)).toEqual(evidence);
  expect(w.askJobs()).toEqual(jobs);
  expect(w.head()).toBe(position);
  expect(w.calls).toHaveLength(calls);
});

test('a check uses live capacity, parks at dispatch without spending an attempt, and keeps its generation', async () => {
  const w = fixture();
  const { address, before } = await seedRow(w);
  w.occupyShared();
  await timers(1);
  expect(
    w.db.read(
      (db) =>
        db.get<{ n: number }>(
          sql`SELECT count(*) AS n FROM jobs WHERE type='fixture.shared' AND state='running'`,
        )?.n,
    ),
  ).toBeGreaterThan(0);

  expect(() =>
    w.post(
      'CASK',
      2_000,
      'Five customers',
      viewer,
      1_000,
      { kind: 'original' },
      true,
    ),
  ).toThrow('fixture rollback');
  expect(w.read(address)).toEqual(before);
  expect(
    w.askJobs().filter(({ type }) => type === 'attention.asks.check'),
  ).toEqual([]);
  w.beforeDispatch(() => {
    w.gate(true);
    w.beforeDispatch(undefined);
  });
  const id = w.post('CASK', 2_000, 'Five customers', viewer, 1_000);
  expect(w.read(address)).toMatchObject({
    state: 'set',
    checking: true,
    value: before.value,
  });
  await timers(1);
  const held = w.askJobs().find(({ type }) => type === 'attention.asks.check');
  expect(held).toMatchObject({
    state: 'blocked',
    attempts: 0,
    blocked_reason: 'attention-source-held:' + sourceId,
  });
  expect(w.inspect()).toMatchObject([
    { pending_generation: 1, trigger_id: id },
  ]);
  expect(w.calls).toHaveLength(1);
  w.post('CASK', 2_000, 'Five customers', viewer, 1_000);
  expect(
    w.askJobs().filter(({ type }) => type === 'attention.asks.check'),
  ).toEqual([held]);
  w.gate(false);
  await timers(1);
  expect(
    w.calls.filter(({ triggeringReply }) => !!triggeringReply),
  ).toHaveLength(1);
  expect(w.read(address)).toMatchObject({
    state: 'empty',
    checking: false,
    handled: [{ id: before.value[0]!.id }],
  });
  w.freeShared();
});

test('real private evidence loss during a parked check evicts the snapshot and never revives that check', async () => {
  const w = fixture();
  const { address } = await seedRow(w);
  w.place('CPRIVATE', true);
  const id = w.post('CPRIVATE', 1_100, 'Request: Choose the internal owner');
  await timers();
  const publicId = w.post('CASK', 1_000, 'Request: Pick the rollout size');
  w.merge(publicId, id);
  await timers();
  const merged = w.address(publicId);
  expect(w.read(merged)).toMatchObject({ state: 'set', value: [{}, {}] });
  w.gate(true);
  w.post('CASK', 2_000, 'Five customers', viewer, 1_000);
  await timers(1);
  expect(w.read(merged)).toMatchObject({ state: 'set', checking: true });
  expect(
    w.askJobs().find(({ type }) => type === 'attention.asks.check'),
  ).toMatchObject({ state: 'blocked', attempts: 0 });
  w.access('CPRIVATE', false, 2);
  const surviving = w.address(publicId);
  expect(w.read(surviving)).toEqual(pending);
  expect(
    w.askJobs().find(({ type }) => type === 'attention.asks.check'),
  ).toMatchObject({ state: 'done' });
  w.gate(false);
  await timers();
  expect(w.read(address)).toMatchObject({
    state: 'set',
    checking: false,
    value: [{ text: 'Pick the rollout size' }],
  });
  expect(w.calls.filter(({ triggeringReply }) => !!triggeringReply)).toEqual(
    [],
  );
  expect(JSON.stringify(w.calls.at(-1))).not.toContain('internal owner');
});

test('deleting a pending trigger fences an admitted model result and reassesses surviving messages', async () => {
  const w = fixture();
  const { address, first } = await seedRow(w);
  const late = Promise.withResolvers<void>();
  w.model(async (turn) => {
    if (turn.triggeringReply) await late.promise;
    return judgment(turn);
  });
  try {
    w.post('CASK', 2_000, 'Five customers', viewer, 1_000);
    await timers(1);
    expect(w.read(address)).toMatchObject({ checking: true });
    expect(w.calls.at(-1)?.triggeringReply).toBeTruthy();
    w.post('CASK', 2_000, '', viewer, 1_000, { kind: 'deleted' });
    expect(w.read(address)).toMatchObject({ checking: false, value: [first] });
    late.resolve();
    await timers();
    expect(w.read(address)).toMatchObject({
      state: 'set',
      checking: false,
      value: [first],
    });
    expect(
      w.calls.at(-1)?.messages.find(({ deleted }) => deleted),
    ).toMatchObject({ text: null });
  } finally {
    late.resolve();
  }
});

test('a newer own reply supersedes a running check without clearing its marker', async () => {
  const w = fixture();
  const { address, first } = await seedRow(w);
  const release = Promise.withResolvers<void>();
  let oldReply: string;
  w.model(async (turn) => {
    if (turn.triggeringReply === oldReply) await release.promise;
    return judgment(turn);
  });
  try {
    oldReply = w.post('CASK', 2_000, 'Five customers', viewer, 1_000);
    await timers(1);
    expect(w.calls.at(-1)?.triggeringReply).toBe(oldReply);
    const newer = w.post('CASK', 3_000, 'Which customer group?', viewer, 1_000);
    expect(w.inspect()).toMatchObject([
      { pending_generation: 2, trigger_id: newer },
    ]);
    expect(w.read(address)).toMatchObject({ checking: true, value: [first] });
    release.resolve();
    await timers(2);
    expect(w.calls.at(-1)?.triggeringReply).toBe(newer);
    expect(w.read(address)).toMatchObject({
      state: 'set',
      checking: false,
      value: [first],
      handled: [],
    });
  } finally {
    release.resolve();
  }
});

test('setup blocks pending results; a terminal check failure only clears its own marker', async () => {
  const w = fixture();
  w.setup(true);
  w.place('CASK');
  const id = w.post('CASK', 1_000, 'Request: Pick the rollout size');
  await timers();
  const address = w.address(id);
  expect(w.read(address)).toEqual(pending);
  expect(
    w.askJobs().find(({ type }) => type === 'attention.asks.generate'),
  ).toMatchObject({
    state: 'blocked',
    attempts: 0,
    blocked_reason: 'fixture-ai-needs-setup:attention',
  });
  const parked = w.askJobs();
  const head = w.head();
  await timers(30_000);
  expect(w.askJobs()).toEqual(parked);
  expect(w.head()).toBe(head);
  expect(w.calls).toEqual([]);
  w.setup(false);
  await timers(1);
  const before = w.read(address);
  expect(before.state).toBe('set');
  w.model((turn) => {
    if (turn.triggeringReply) throw new Error('fake provider unavailable');
    return judgment(turn);
  });
  w.post('CASK', 2_000, 'On it', viewer, 1_000);
  await timers(7_100);
  expect(
    w.askJobs().find(({ type }) => type === 'attention.asks.check'),
  ).toMatchObject({ state: 'dead', attempts: 4 });
  expect(w.read(address)).toEqual({ ...before, stale: true, checking: false });
});

test('separate asks remain stable through clarification, reminders, selective handling and restoration', async () => {
  const w = fixture();
  w.place('CTICKET');
  const id = w.post(
    'CTICKET',
    1_000,
    'Request: Explain the error; Choose when to update customers',
    'UBOSS',
  );
  await timers();
  const address = w.address(id);
  const original = w.read(address);
  if (original.state !== 'set') throw new Error('Expected two asks');
  const [explain, timing] = original.value;
  expect(explain?.id).not.toBe(timing?.id);
  expect(explain?.asker).toEqual(timing?.asker);
  expect(w.calls[0]?.manager).toBe(explain?.asker.itemId);
  expect(original.headlineAskId).toBe(explain?.id);

  w.post('CTICKET', 2_000, 'Which customer group?', viewer, 1_000);
  expect(w.read(address)).toMatchObject({
    checking: true,
    value: [explain, timing],
  });
  await timers(1);
  expect(w.read(address)).toMatchObject({
    checking: false,
    value: [explain, timing],
  });
  w.post('CTICKET', 3_000, 'I am looking into it', 'UCOLLEAGUE', 1_000);
  w.post('CTICKET', 4_000, 'Any update?', 'UBOSS', 1_000);
  await timers();
  expect(w.read(address)).toEqual(original);
  w.post('CTICKET', 5_000, 'Handled: Explain the error', 'UCOLLEAGUE', 1_000);
  await timers();
  expect(w.read(address)).toEqual({
    ...original,
    value: [timing],
    headlineAskId: timing?.id,
    handled: [
      { ...explain, status: 'handled', handledReason: 'answered-by-other' },
    ],
  });
  w.post('CTICKET', 6_000, 'Reopened: Explain the error', 'UBOSS', 1_000);
  w.post('CTICKET', 7_000, 'Request: Send the link', 'UBOSS', 1_000);
  await timers();
  const restored = w.read(address);
  expect(restored).toMatchObject({
    state: 'set',
    checking: false,
    headlineAskId: explain?.id,
    handled: [],
    value: [
      { ...explain, restored: true },
      timing,
      { text: 'Send the link', since: epoch + 7_000 },
    ],
  });
});

test('a revoked private cohort fences an already admitted check before public regeneration', async () => {
  const w = fixture();
  const { first } = await seedRow(w);
  const root = w.post('CASK', 1_000, 'Request: Pick the rollout size');
  w.place('CPRIVATE', true);
  const privateRoot = w.post(
    'CPRIVATE',
    1_100,
    'Request: Pick the private incident owner',
  );
  await timers();
  w.merge(root, privateRoot);
  await timers();

  const check = Promise.withResolvers<void>();
  const regenerate = Promise.withResolvers<void>();
  w.model(async (turn) => {
    await (turn.triggeringReply ? check.promise : regenerate.promise);
    return judgment(turn);
  });
  try {
    w.post('CASK', 2_000, 'Five customers', viewer, 1_000);
    await timers(1);
    expect(w.read(w.address(root))).toMatchObject({
      checking: true,
      value: [{}, {}],
    });
    expect(w.calls.at(-1)?.triggeringReply).toBeTruthy();
    w.gate(true);
    w.access('CPRIVATE', false, 2);
    expect(w.read(w.address(root))).toEqual(pending);
    w.gate(false);
    await timers();
    expect(JSON.stringify(w.calls.at(-1))).not.toContain(
      'private incident owner',
    );
    expect(w.calls.at(-1)?.triggeringReply).toBeNull();

    check.resolve();
    await timers(1);
    expect(w.read(w.address(root))).toEqual(pending);
    expect(
      w.askJobs().filter(({ type }) => type === 'attention.asks.check'),
    ).toEqual([expect.objectContaining({ state: 'done' })]);
    regenerate.resolve();
    await timers(1);
    expect(w.read(w.address(root))).toMatchObject({
      state: 'set',
      checking: false,
      value: [first],
    });
    const changes = w.db.read((db) =>
      db.all(
        sql`SELECT data FROM change_log WHERE kind = 'attention.ask.changed'`,
      ),
    );
    expect(JSON.stringify(changes)).not.toContain('private incident owner');
  } finally {
    check.resolve();
    regenerate.resolve();
  }
});

test('deleting one of two handling witnesses requires fresh evidence, not a restored status', async () => {
  const w = fixture();
  const { address, first } = await seedRow(w);
  const text = 'Handled: Pick the rollout size';
  const removed = w.post('CASK', 2_000, text, viewer, 1_000);
  const remaining = w.post('CASK', 3_000, text, viewer, 1_000);
  await timers();
  expect(w.read(address)).toMatchObject({
    state: 'empty',
    handled: [
      { ...first, status: 'handled', handledReason: 'answered-by-user' },
    ],
  });
  w.post('CASK', 2_000, '', viewer, 1_000, { kind: 'deleted' });
  expect(w.read(address)).toEqual(pending);
  await timers();
  expect(w.read(address)).toMatchObject({
    state: 'empty',
    handled: [
      {
        id: first.id,
        since: first.since,
        restored: false,
        status: 'handled',
        handledReason: 'answered-by-user',
      },
    ],
  });
  expect(
    w.calls
      .at(-1)
      ?.messages.filter(({ text: body }) => body === text)
      .map(({ id }) => id),
  ).toEqual([remaining]);
  expect(
    w.calls.at(-1)?.messages.find(({ id }) => id === removed),
  ).toMatchObject({ deleted: true, text: null });
});

test('a stream of accepted reminders coalesces but does not postpone normal work beyond 30 seconds', async () => {
  const w = fixture();
  const { address, first } = await seedRow(w);
  for (let i = 0; i < 8; i++) {
    w.post('CASK', 2_000 + i, 'Any update?', asker, 1_000);
    if (i < 7) await timers(4_000);
    expect(w.calls).toHaveLength(1);
  }
  expect(w.read(address)).toMatchObject({
    state: 'set',
    stale: true,
    value: [first],
  });
  await timers(2_010);
  expect(w.calls).toHaveLength(2);
  expect(w.read(address)).toMatchObject({
    state: 'set',
    stale: false,
    value: [first],
  });
});

test('restart resumes an existing parked check and keeps its original generation', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'accomplice-asks-'));
  cleanup.push(async () => rmSync(folder, { recursive: true, force: true }));
  const filename = join(folder, 'personal.sqlite');
  const before = fixture(filename);
  const { address, first } = await seedRow(before);
  before.gate(true);
  before.post('CASK', 2_000, 'Five customers', viewer, 1_000);
  await timers(1);
  const parked = before
    .askJobs()
    .find(({ type }) => type === 'attention.asks.check');
  expect(parked).toMatchObject({ state: 'blocked', attempts: 0 });
  await before.shutdown();

  const after = fixture(filename, before.people);
  await timers(1);
  expect(after.calls).toHaveLength(0);
  expect(after.read(address)).toMatchObject({
    state: 'set',
    checking: true,
    value: [first],
  });
  expect(after.inspect()).toMatchObject([
    { pending_generation: 1, trigger_job_id: parked!.id },
  ]);
  after.gate(false);
  await timers(1);
  expect(after.calls).toHaveLength(1);
  expect(after.read(address)).toMatchObject({
    state: 'empty',
    checking: false,
    handled: [{ id: first.id, handledReason: 'answered-by-user' }],
  });
});

test('merge and split transfer identities by introduction; first discovery after a merge is not a new arrival', async () => {
  const w = fixture();
  const { first } = await seedRow(w);
  const root = w.post('CASK', 1_000, 'Request: Pick the rollout size');
  w.place('COTHER');
  const second = w.post('COTHER', 1_500, 'Request: Pick the release day');
  // The second row has not run generation yet.
  w.merge(root, second);
  await timers();
  const merged = w.read(w.address(root));
  if (merged.state !== 'set') throw new Error('Expected a settled merge');
  const release = merged.value.find(
    ({ text }) => text === 'Pick the release day',
  )!;
  expect(merged.value).toContainEqual(first);
  expect(release).toMatchObject({ since: epoch + 1_500, mergeOrigin: true });

  const beforeSplit = w.calls.length;
  w.split(root, second);
  await timers();
  expect(w.address(root)).not.toBe(w.address(second));
  expect(w.read(w.address(root))).toMatchObject({ value: [first] });
  expect(w.read(w.address(second))).toMatchObject({ value: [release] });
  // Each prompt must stay on one side of the split; either side can run last.
  const afterSplit = w.calls.slice(beforeSplit);
  expect(afterSplit.length).toBeGreaterThan(0);
  for (const { messages } of afterSplit)
    expect([[root], [second]]).toContainEqual(messages.map(({ id }) => id));
});

test('formal manager DM leaves To do only after admitted clearance; no policy model is configured', async () => {
  const w = fixture(':memory:', undefined, false, true, true);
  w.place('DM', 'dm');
  await timers(20);
  const checkpoint = w.db.read(readLogHead);
  const root = w.post('DM', 1_000, 'Request: Pick the rollout size', 'UBOSS');
  const acceptedHead = checkpoint.head;
  const acceptedAt = Date.now();
  await timers();
  const address = w.address(root);
  const members = () =>
    w.db.read((db) => viewMembers(db, viewIds[0]!)).map(({ itemId }) => itemId);
  const initial = w.detail(address);
  expect(members()).toEqual([rowItemId(address)]);
  const enter = w.db.changeLog
    .readAfter(acceptedHead, 1000)
    .find(
      (change) =>
        change.kind === viewChange &&
        change.subjectId === rowItemId(address) &&
        change.data.event === 'enter' &&
        change.data.view === viewIds[0],
    );
  const evidence = w.db.changeLog
    .readAfter(acceptedHead, 1000)
    .find(
      (change) =>
        change.subjectId === rowItemId(address) &&
        change.kind === 'attention.ask.changed',
    );
  expect(evidence).toBeDefined();
  expect(enter?.committedAt).toBeLessThanOrEqual(
    (evidence?.committedAt ?? acceptedAt) + 5000,
  );
  const batch = w.db.read((db) =>
    renderBatch(
      db,
      new LiveProviders([attentionLive]),
      new Set([viewIds[0]!]),
      { databaseId: checkpoint.databaseId, position: checkpoint.head },
      true,
      1000,
      () => {},
    ),
  );
  expect(batch.reason).toBeUndefined();
  expect(batch.data).toContain('"type":"view-entered"');
  expect(initial).toMatchObject({
    state: 'set',
    attention: 'input',
    importance: 'high',
    headline: 'Manager asks you',
    checking: false,
    why: {
      model: expect.arrayContaining([
        { ruleId: 'question-back', state: 'waiting for AI setup' },
      ]),
    },
  });
  expect(
    initial &&
      initial.state !== 'pending' &&
      initial.why.matches.map(({ name }) => name),
  ).toEqual([
    'Manager asks you',
    'Your manager is part of it',
    'A message from a person',
  ]);
  expect(w.todo()?.items).toMatchObject([
    {
      itemId: rowItemId(address),
      attention: 'input',
      topAsk: { text: 'Pick the rollout size' },
      oldestAskSince: epoch + 1_000,
    },
  ]);
  w.post('DM', 1_500, 'Which launch date should I use?', viewer, 1_000);
  expect(w.detail(address)).toMatchObject({
    attention: 'input',
    checking: true,
  });
  await timers(100);
  expect(w.detail(address)).toMatchObject({
    attention: 'input',
    checking: false,
  });
  const checked = Promise.withResolvers<unknown>();
  w.model((input) =>
    input.triggeringReply
      ? checked.promise.then(() => judgment(input))
      : judgment(input),
  );
  const incoming = w.db.read(browseInputRevision)!;
  w.post('DM', 2_000, 'Five customers', viewer, 1_000);
  const incomingKeys = w.db.read((db) => browseKeyKinds(db, incoming));
  expect(incomingKeys.message).toBeGreaterThan(0);
  expect(w.detail(address)).toMatchObject({
    attention: 'input',
    importance: 'high',
    checking: true,
  });
  expect(w.todo()?.items).toMatchObject([{ checking: true }]);
  await timers(100);
  const checkResult = w.db.read(browseInputRevision)!;
  checked.resolve(null);
  await timers(100);
  console.info('Synthetic Browse input trace', {
    incoming: incomingKeys,
    aiResult: w.db.read((db) => browseKeyKinds(db, checkResult)),
  });
  expect(w.detail(address)).toMatchObject({
    state: 'set',
    attention: 'watch',
    importance: 'high',
    checking: false,
    topAsk: null,
  });
  expect(w.todo()).toEqual({ items: [] });
  expect(members()).toEqual([]);
  // Loss is observed before the scheduler has advanced.
  w.access('DM', false, 2);
  expect(w.db.read((db) => viewSettled(db, viewOwner))).toBe(false);
  expect(w.todo()).toEqual({ items: [] });
  expect(w.detail(address)).toBeUndefined();
});

function browseKeyKinds(db: ReadDatabase, start: bigint) {
  const end = browseInputRevision(db)!;
  const kinds = new Map<string, number>();
  for (let at = start; at < end;) {
    const page = browseInputPage(db, at, end);
    if (!page?.length) throw new Error('Synthetic input trace lost its range');
    for (const { kind } of page) kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
    at += BigInt(page.length);
  }
  return Object.fromEntries(kinds);
}

test('Catch up distinguishes opening from Done, and Undo follows qualifying activity', async () => {
  const w = fixture(':memory:', undefined, true, true, true);
  w.place('DM', 'dm');
  await timers();
  const root = w.post('DM', 1_000, 'Status update');
  await timers();
  const address = w.address(root);
  const itemId = rowItemId(address);
  const params = { id: itemId };
  const body = () => ({ scopeVersion: w.extended(address).scopeVersion });
  const [todo, catchUp, all] = viewIds as [string, string, string];
  const members = (view: string) =>
    w.db.read((db) => viewMembers(db, view).map((row) => row.itemId));
  const react = (emoji: string) =>
    w.db.transaction((tx) =>
      w.records.reaction(
        tx,
        identity('DM/' + timestamp(epoch + 1_000)),
        emoji,
        asker,
        timestamp(Date.now() + 100),
        Date.now(),
        true,
        Date.now(),
        viewer,
      ),
    );
  const done = () =>
    attentionActionResult.parse(
      w.action({ route: 'markItemDone', params, body: body() })?.body,
    ).actionId;
  const undo = (actionId: string) =>
    w.action({
      route: 'undoAttentionChoice',
      params: { actionId },
      body: {},
    });
  expect(members(todo)).toEqual([]);
  expect(members(catchUp)).toEqual([itemId]);
  const atOpen = w.head();
  const openInputs = w.db.read(browseInputRevision)!;
  expect(
    w.action({
      route: 'openItem',
      params,
      body: { ...body(), reason: 'opened' },
    })?.status,
  ).toBe(200);
  await timers();
  expect(members(catchUp)).toEqual([]);
  const openKeys = w.db.read((db) => browseKeyKinds(db, openInputs));
  console.info('Synthetic Browse input trace', { open: openKeys });
  expect(openKeys.row).toBeUndefined();
  expect(openKeys.grant).toBeUndefined();
  expect(w.db.changeLog.readAfter(atOpen, 1000)).toContainEqual(
    expect.objectContaining({
      kind: viewChange,
      subjectId: itemId,
      data: expect.objectContaining({ view: catchUp, event: 'opened' }),
    }),
  );
  react('thumbsup');
  await timers();
  expect(members(catchUp)).toEqual([itemId]);

  const atDone = w.head();
  const first = done();
  await timers();
  expect(members(catchUp)).toEqual([]);
  expect(w.db.changeLog.readAfter(atDone, 1000)).toContainEqual(
    expect.objectContaining({
      kind: viewChange,
      subjectId: itemId,
      data: expect.objectContaining({ view: catchUp, event: 'leave' }),
    }),
  );
  expect(undo(first)?.status).toBe(200);
  await timers();
  expect(members(all)).toEqual([itemId]);
  expect(members(catchUp)).toEqual([]);

  const second = done();
  await timers();
  react('eyes');
  await timers();
  expect(members(catchUp)).toEqual([]);
  expect(undo(second)?.status).toBe(200);
  await timers();
  expect(members(catchUp)).toEqual([itemId]);
});

test('one Conversation decision removes both authorized reference occurrences and replays the final groups', async () => {
  const w = fixture(':memory:', undefined, true, true, true);
  w.place('Launch');
  w.place('Docs', true);
  const launch = w.post('Launch', 1000, 'Release discussion');
  const docs = w.post('Docs', 2000, 'Documentation discussion');
  await timers();
  w.merge(launch, docs);
  await timers();
  const viewId = viewIds[2]!;
  const patch = w.db.transaction((tx) =>
    w.viewWriter!.patch(tx, viewId, { group: 'places', pinned: true }),
  );
  expect(patch.kind).toBe('saved');
  await timers();
  const providers = new LiveProviders([attentionLive]);
  const current = () =>
    w.db.read((db) => {
      const scope = providers.read(db, () => {});
      return {
        rows: scope.snapshot(viewId),
        groups: scope.groups(viewId),
        entry: providers
          .directory(db, () => {})
          ?.views.find((view) => view.definition.id === viewId),
      };
    });
  const original = current();
  expect(original.rows).toHaveLength(1);
  const [row] = original.rows;
  expect(w.property(row!.itemRef.id.slice(2), 'places').state).toBe('set');
  expect(original.groups).toMatchObject([
    { label: '#Docs', count: 1, items: [row!.itemRef] },
    { label: '#Launch', count: 1, items: [row!.itemRef] },
  ]);
  expect(original.entry?.counts.total).toBe(1);
  const head = w.db.read(readLogHead);
  expect(
    w.action({
      route: 'markItemDone',
      params: { id: row!.itemRef.id },
      body: { scopeVersion: w.extended(row!.itemRef.id.slice(2)).scopeVersion },
    })?.status,
  ).toBe(200);
  await timers();
  const latest = current();
  expect(latest.rows).toEqual([]);
  expect(latest.groups).toEqual([]);
  expect(latest.entry?.counts.total).toBe(0);
  const replay = w.db.read((db) =>
    renderBatch(
      db,
      providers,
      new Set([viewId]),
      { databaseId: head.databaseId, position: head.head },
      true,
      1000,
      () => {},
    ),
  );
  expect(replay.reason).toBeUndefined();
  const edits = replay.data
    .trim()
    .split('\n\n')
    .map((line) =>
      routes.stream.responses[200].schema.parse(JSON.parse(line.slice(6))),
    );
  expect(edits.filter((event) => event.type === 'view-left')).toHaveLength(1);
  expect(edits.find((event) => event.type === 'view-groups')).toMatchObject({
    order: [],
    replacements: [],
  });
});

test('a visible consolidation and split publish one transition each with committed counts', async () => {
  const w = fixture(':memory:', undefined, true, true, true);
  w.place('LEFT');
  w.place('RIGHT');
  const left = w.post('LEFT', 1000, 'Left discussion');
  const right = w.post('RIGHT', 2000, 'Right discussion');
  await timers();
  const viewId = viewIds[2]!;
  const providers = new LiveProviders([attentionLive]);
  const checkpoint = () => w.db.read(readLogHead);
  const replay = (after: ReturnType<typeof checkpoint>) => {
    const batch = w.db.read((db) =>
      renderBatch(
        db,
        providers,
        new Set([viewId]),
        { databaseId: after.databaseId, position: after.head },
        false,
        1000,
        () => {},
      ),
    );
    expect(
      batch.reason,
      JSON.stringify(
        w.db.changeLog
          .readAfter(after.head, 1000)
          .map(
            ({
              position,
              kind,
              subjectId,
              data,
              withdrawal,
              requiresResnapshot,
            }) => ({
              position,
              kind,
              subjectId,
              data,
              withdrawal,
              requiresResnapshot,
            }),
          ),
      ),
    ).toBeUndefined();
    return batch.data
      .trim()
      .split('\n\n')
      .map((line) => JSON.parse(line.slice(6)));
  };
  const before = checkpoint();
  expect(w.db.read((db) => viewMembers(db, viewId))).toHaveLength(2);
  w.merge(left, right);
  await timers();
  const merged = replay(before);
  expect(merged.filter((event) => event.type === 'view-transition')).toEqual([
    expect.objectContaining({
      transition: 'merge',
      related: [expect.objectContaining({ kind: 'conversation' })],
    }),
  ]);
  expect(w.db.read((db) => viewMembers(db, viewId))).toHaveLength(1);
  const combined = checkpoint();
  w.split(left, right);
  await timers();
  expect(
    replay(combined).filter((event) => event.type === 'view-transition'),
  ).toEqual([
    expect.objectContaining({
      transition: 'split',
      related: [expect.objectContaining({ kind: 'conversation' })],
    }),
  ]);
  expect(w.db.read((db) => viewMembers(db, viewId))).toHaveLength(2);
});

test('important-channel edits and their formal jobs commit or roll back together', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'attention-policy-test-'));
  const filename = join(folder, 'db.sqlite');
  cleanup.push(async () => rmSync(folder, { recursive: true, force: true }));
  const w = fixture(filename, undefined, false, true);
  w.place('CIMPORTANT');
  w.place('CUNRELATED');
  w.place('DPRIVATE', 'dm');
  const root = w.post('CIMPORTANT', 1_000, 'Routine status');
  const other = w.post('CUNRELATED', 2_000, 'Other status');
  await timers();
  const address = w.address(root);
  const unaffected = w.detail(w.address(other));
  const initial = w.detail(address);
  const obligations = () =>
    w.db.read((db) =>
      db.all(
        sql`SELECT id, state FROM jobs WHERE type='attention.judge.drain'`,
      ),
    );
  const before = obligations();
  expect(initial).toMatchObject({
    state: 'set',
    attention: 'none',
    importance: 'low',
  });
  expect(w.important('DPRIVATE', true)).toBe(false);
  expect(() => w.important('CIMPORTANT', true, true)).toThrow(
    'fixture rollback',
  );
  expect(obligations()).toEqual(before);
  expect(w.detail(address)).toEqual(initial);
  expect(w.important('CIMPORTANT', true)).toBe(true);
  expect(w.important('CIMPORTANT', true)).toBe(false);
  expect(
    obligations().some((job) => (job as { state: string }).state === 'pending'),
  ).toBe(true);
  await w.shutdown();

  const recovered = fixture(filename, w.people, false, true);
  await timers(100);
  expect(recovered.detail(address)).toMatchObject({
    importance: 'medium',
    attention: 'none',
    headline: 'Important place',
  });
  expect(recovered.detail(recovered.address(other))).toEqual(unaffected);
  expect(recovered.important('CIMPORTANT', false)).toBe(true);
  await timers(100);
  expect(recovered.detail(address)).toMatchObject({
    importance: 'low',
    attention: 'none',
  });
});

test('profile discovery deduplicates addresses and drains the high tier before remaining rows', async () => {
  const w = fixture(':memory:', undefined, false, true);
  w.place('CSCOPE');
  w.place('COTHER');
  const places = Array.from({ length: 10 }, (_, i) => 'CPROFILE' + i);
  for (const place of places) w.place(place);
  await timers(20);
  const low = places.map((place, i) =>
    w.post(place, 1000 + i * 1000, 'Status ' + i),
  );
  const high = w.post('CSCOPE', 12_000, 'Manager status', 'UBOSS');
  w.post('COTHER', 13_000, 'Outside the profile impact');
  await timers();
  const addresses = low.map((id) => w.address(id)).sort();
  const highAddress = w.address(high);
  expect(w.detail(highAddress)).toMatchObject({ importance: 'high' });
  const before = w.db.read(
    (db) => db.get<{ id: number }>(sql`SELECT max(id) AS id FROM jobs`)!.id,
  );
  const batches: number[] = [];
  expect(w.important('CSCOPE', true)).toBe(true);
  for (const place of places) expect(w.important(place, true)).toBe(true);
  expect(w.important('CSCOPE', false)).toBe(true);
  expect(w.important('CSCOPE', true)).toBe(true);
  w.onJudgment((outcome) => {
    if (outcome !== 'backlog-drained') return;
    batches.push(
      w.db.read(
        (db) =>
          db.get<{ n: number }>(sql`
      SELECT count(*) AS n FROM jobs WHERE id > ${before} AND type = 'attention.judge.background'
      AND state IN ('pending', 'running')
    `)!.n,
      ),
    );
  });
  try {
    await timers();
    const scheduled = w.db
      .read((db) =>
        db.all<{ address: string }>(sql`
      SELECT json_extract(payload, '$.address') AS address FROM jobs
      WHERE id > ${before} AND type = 'attention.judge.background' ORDER BY id
    `),
      )
      .map(({ address }) => address);
    expect(scheduled).toEqual([highAddress, ...addresses]);
    expect(batches).toEqual([8, 3]);
  } finally {
    w.onJudgment(undefined);
  }
});

test('private evidence withdrawal beats the check hold and recomputes the surviving row', async () => {
  const w = fixture(':memory:', undefined, false, true);
  w.place('CPUBLIC');
  w.place('CPRIVATE', true);
  const publicId = w.post('CPUBLIC', 1_000, 'General status');
  const privateId = w.post(
    'CPRIVATE',
    1_100,
    'Request: Decide the private rollout',
    'UBOSS',
  );
  await timers();
  w.merge(publicId, privateId);
  await timers();
  const merged = w.address(publicId);
  expect(w.detail(merged)).toMatchObject({
    attention: 'input',
    importance: 'high',
    headline: 'Manager asks you',
  });

  w.gate(true);
  w.post('CPUBLIC', 2_000, 'Five customers', viewer, 1_000);
  await timers(1);
  expect(w.detail(merged)).toMatchObject({
    attention: 'input',
    checking: true,
  });
  w.access('CPRIVATE', false, 2);
  const surviving = w.address(publicId);
  expect(w.detail(surviving)).toMatchObject({
    state: 'pending',
    checking: false,
  });
  expect(w.todo()).toEqual({ items: [] });
  expect(
    w.db.read((db) =>
      db.all(sql`SELECT 1 FROM attention_judgments
    WHERE why IS NOT NULL AND instr(why, ${privateId}) > 0`),
    ),
  ).toEqual([]);

  w.gate(false);
  await timers();
  const refreshed = w.detail(surviving);
  expect(refreshed).toMatchObject({
    state: 'set',
    attention: 'watch',
    importance: 'medium',
    topAsk: null,
  });
  expect(JSON.stringify(refreshed)).not.toContain(privateId);
  expect(JSON.stringify(refreshed)).not.toContain('manager-asks');
});

async function settlePolicy(w: ReturnType<typeof fixture>, place = 'CASK') {
  w.place(place, true);
  const root = w.post(place, 1_000, 'Request: Pick the rollout size');
  const address = w.address(root);
  await timers(11_000);
  expect(w.detail(address)).toMatchObject({
    state: 'set',
    attention: 'input',
    headline: 'Question back to you',
  });
  expect(w.policyCalls).toHaveLength(1);
  expect(w.policyResults()).toHaveLength(1);
  return { root, address };
}

test('settled policy ignores Slack hold, heartbeat expiry and reopen; real loss still withdraws during a hold', async () => {
  const w = fixture(':memory:', undefined, false, 'scripted');
  const { address } = await settlePolicy(w);
  const before = w.detail(address);
  const model = w.policyResults();
  const jobs = w.policyJobs();
  const position = w.head();
  w.gate(true);
  expect(w.detail(address)).toEqual(before);
  w.gate(false, true);
  expect(w.gateOpen()).toBe(true);
  await timers(21_000);
  expect(w.gateOpen()).toBe(false);
  expect(w.detail(address)).toEqual(before);
  w.gate(false);
  await timers();
  expect(w.detail(address)).toEqual(before);
  expect(w.policyResults()).toEqual(model);
  expect(w.policyJobs()).toEqual(jobs);
  expect(w.head()).toBe(position);
  expect(w.policyCalls).toHaveLength(1);

  w.gate(true);
  w.access('CASK', false, 2);
  expect(w.detail(address)).toBeUndefined();
  expect(w.todo()).toEqual({ items: [] });
  expect(w.policyResults()).toEqual([]);
  expect(w.policyCalls).toHaveLength(1);
});

test('unrelated record edits and a writer restart do not repeat a settled policy recipe', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'attention-policy-restart-'));
  cleanup.push(async () => rmSync(folder, { recursive: true, force: true }));
  const filename = join(folder, 'db.sqlite');
  const w = fixture(filename, undefined, false, 'scripted');
  const { address } = await settlePolicy(w);
  const before = w.detail(address);
  const model = w.policyResults();
  w.db.transaction((tx) =>
    w.records.place(
      tx,
      {
        ...identity('CASK'),
        type: 'private-channel',
        link: null,
        name: 'Renamed',
        sourceVersion: { kind: 'snapshot', sequence: 2 },
      },
      Date.now(),
      viewer,
    ),
  );
  for (const sequence of [1, 2])
    w.db.transaction((tx) =>
      w.records.workItem(
        tx,
        {
          ...identity('unrelated-ticket'),
          title: 'Unrelated ticket ' + sequence,
          state: 'open',
          assignee: null,
          requestedActors: [],
          link: null,
          visibility: { viewer },
          sourceVersion: { kind: 'snapshot', sequence },
        },
        Date.now(),
      ),
    );
  await timers(11_000);
  expect(w.detail(address)).toEqual(before);
  expect(w.policyResults()).toEqual(model);
  expect(w.policyCalls).toHaveLength(1);
  await w.shutdown();

  const restarted = fixture(filename, w.people, false, 'scripted');
  await timers(40_000);
  expect(restarted.detail(address)).toEqual(before);
  expect(restarted.policyResults()).toEqual(model);
  expect(restarted.policyCalls).toEqual([]);
});

test('a temporarily unavailable credential parks dispatch without invalidating the settled route', async () => {
  const w = fixture(':memory:', undefined, false, 'scripted');
  const { address } = await settlePolicy(w);
  const before = w.detail(address);
  const model = w.policyResults();
  const jobs = w.policyJobs();
  w.credential('unavailable');
  await timers(11_000);
  expect(w.detail(address)).toEqual(before);
  expect(w.policyResults()).toEqual(model);
  expect(w.policyJobs()).toEqual(jobs);
  expect(w.policyCalls).toHaveLength(1);
  w.credential('present');
  await timers(11_000);
  expect(w.detail(address)).toEqual(before);
  expect(w.policyJobs()).toEqual(jobs);
  expect(w.policyCalls).toHaveLength(1);

  // Losing the key stops new checks. What was settled stays shown.
  w.credential('absent');
  await timers(11_000);
  expect(w.detail(address)).toEqual(before);
  expect(w.policyJobs()).toEqual(jobs);
  expect(w.policyCalls).toHaveLength(1);
});

test('activity and message witness edits preserve stale values; only recipe changes buy a new call', async () => {
  const w = fixture(':memory:', undefined, false, 'scripted');
  w.place('CASK', true);
  const root = w.post('CASK', 1_000, 'Request: Pick the rollout size');
  w.post('CASK', 1_020, 'Detail: Initial rollout note', asker, 1_000);
  const address = w.address(root);
  await timers(11_000);
  expect(w.detail(address)).toMatchObject({ state: 'set', attention: 'input' });
  expect(w.policyCalls).toHaveLength(1);
  const activity = (sequence: number, text: string) =>
    w.db.transaction((tx) =>
      w.records.activity(
        tx,
        {
          ...identity('membership'),
          link: null,
          sourceVersion: { kind: 'snapshot', sequence },
          affectedKind: 'message',
          affected: identity('CASK/' + timestamp(epoch + 1_000)),
          actor: identity('UBOSS'),
          sourceTime: epoch + 1_050,
          visibility: { viewer, place: identity('CASK') },
          type: text,
          result: {
            kind: 'membership',
            member: identity(viewer),
            joined: true,
          },
        },
        Date.now(),
        viewer,
      ),
    );
  activity(1, 'Member added');
  await timers();
  expect(w.detail(address)).toMatchObject({ importance: 'high' });
  const model = w.policyResults();
  expect(w.policyCalls).toHaveLength(1);

  activity(2, 'Membership updated');
  expect(w.detail(address)).toMatchObject({
    state: 'stale',
    attention: 'input',
  });
  expect(w.policyResults()).toEqual(model);
  expect(w.todo()?.items).toMatchObject([
    { itemId: rowItemId(address), state: 'stale' },
  ]);
  await timers(11_000);
  expect(w.policyResults()).toEqual(model);
  expect(w.policyCalls).toHaveLength(1);
  expect(w.detail(address)).toMatchObject({ state: 'set', attention: 'input' });

  w.post('CASK', 1_020, 'Detail: Revised rollout note', asker, 1_000, {
    kind: 'edited',
    edited: timestamp(epoch + 3_000),
  });
  expect(w.detail(address)).toMatchObject({
    state: 'stale',
    attention: 'input',
  });
  expect(w.detail(address)).not.toMatchObject({
    why: {
      matches: expect.arrayContaining([
        expect.objectContaining({ ruleId: 'question-back' }),
      ]),
    },
  });
  expect(w.policyResults()).toEqual(model);
  expect(w.todo()?.items).toMatchObject([
    { itemId: rowItemId(address), state: 'stale' },
  ]);
  await timers(16_000);
  expect(w.policyCalls).toHaveLength(2);
  expect(w.detail(address)).toMatchObject({ state: 'set', attention: 'input' });
});

test('a live reply judgment runs while bulk history and model work are in the background lane', async () => {
  const w = fixture(':memory:', undefined, false, 'scripted');
  const { address } = await settlePolicy(w);
  expect(w.policyJobs()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'attention.unstructured.background',
        priority_class: 'background',
        state: 'done',
      }),
    ]),
  );
  w.occupyShared();
  await timers(1);
  w.db.transaction((tx) =>
    tx.db
      .insert(slackHistoryRuns)
      .values({
        id: 'active-import',
        sourceId,
        from: epoch,
        to: epoch + 1,
        depth: 1,
        phase: 'history',
        window: 1,
        windowTo: epoch + 1,
        discoveryComplete: true,
      })
      .run(),
  );
  w.post('CASK', 2_000, 'Five customers', viewer, 1_000);
  expect(w.detail(address)).toMatchObject({
    attention: 'input',
    checking: true,
  });
  await timers(100);
  expect(w.detail(address)).toMatchObject({
    attention: 'watch',
    checking: false,
    topAsk: null,
  });
  expect(w.todo()).toEqual({ items: [] });
  expect(w.policyJobs()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'attention.judge',
        priority_class: 'live',
        state: 'done',
      }),
    ]),
  );
  expect(
    w.db.read(
      (db) =>
        db.get<{ count: number }>(sql`SELECT count(*) AS count
    FROM jobs WHERE type='fixture.shared' AND state='running'`)?.count,
    ),
  ).toBeGreaterThan(0);
});

test('choice snapshots, dwell, rollback, durable replay and undo leave an open on a watch item', async () => {
  const w = fixture(':memory:', undefined, false, true);
  w.place('DM', 'dm');
  const root = w.post('DM', 1_000, 'Status update');
  const address = w.address(root);
  await timers();
  const before = w.extended(address);
  expect(before).toMatchObject({
    attention: 'watch',
    lastOpenedAt: null,
    activeChoice: null,
  });
  const params = { id: rowItemId(address) };
  const done = {
    route: 'markItemDone',
    params,
    body: { scopeVersion: before.scopeVersion },
  } as const;
  const head = w.head();
  expect(() => w.action(done, 'done', true)).toThrow('choice commit failed');
  expect(w.head()).toBe(head);
  expect(w.extended(address)).toEqual(before);
  expect(w.history(address)).toEqual([]);
  expect(
    w.action({
      route: 'openItem',
      params,
      body: {
        scopeVersion: before.scopeVersion,
        reason: 'dwell',
        dwellMs: 499,
      },
    })?.status,
  ).toBe(400);
  const choice = attentionActionResult.parse(w.action(done, 'done')?.body);
  expect(choice.items).toMatchObject([
    {
      attention: 'none',
      importance: before.state === 'pending' ? null : before.importance,
      suppressed: true,
      lastOpenedAt: Date.now(),
    },
  ]);
  const committed = w.head();
  w.db.transaction((tx) => pruneActionReceipts(tx, Date.now() + 1, 100));
  expect(w.action(done, 'done')?.body).toEqual(choice);
  expect(
    w.action({ ...done, body: { ...done.body, via: 'preview' } }, 'done'),
  ).toBeUndefined();
  expect(w.head()).toBe(committed);
  const mute = attentionActionResult.parse(
    w.action({ ...done, route: 'muteItem' })?.body,
  );
  const undo = (actionId: string) =>
    w.action({ route: 'undoAttentionChoice', params: { actionId }, body: {} });
  expect(undo(choice.actionId)?.status).toBe(409);
  expect(
    attentionActionResult.parse(undo(mute.actionId)?.body).items,
  ).toMatchObject([
    {
      activeChoice: { kind: 'done', actionId: choice.actionId },
      suppressed: true,
    },
  ]);
  expect(
    attentionActionResult.parse(undo(choice.actionId)?.body).items,
  ).toMatchObject([
    {
      activeChoice: null,
      attention: 'watch',
      lastOpenedAt: choice.items[0]!.lastOpenedAt,
    },
  ]);
  expect(w.history(address).map(({ kind, method }) => [kind, method])).toEqual([
    ['done', 'direct'],
    ['open', 'companion'],
    ['mute', 'direct'],
    ['open', 'companion'],
    ['undo', 'direct'],
    ['undo', 'direct'],
  ]);
  expect(w.history(address)[0]?.parts[0]?.detail).toEqual(choice.items[0]);
  await timers(1);
  expect(
    w.action({
      route: 'openItem',
      params,
      body: {
        scopeVersion: before.scopeVersion,
        reason: 'dwell',
        dwellMs: 500,
      },
    })?.status,
  ).toBe(200);
  w.access('DM', false, 2);
  expect(w.db.read((db) => attentionActionReadable(db, choice.actionId))).toBe(
    false,
  );
  expect(w.history(address)).toEqual([]);
});

test('choice boundary accepts ordinary growth, ignores delayed detection and reopens restored done', async () => {
  const w = fixture(':memory:', undefined, true, true);
  w.place('DM', 'dm');
  const root = w.post('DM', 1_000, 'Status update', 'UBOSS');
  const address = w.address(root);
  await timers();
  const assertLifecycle = () => {
    expect(w.property(address, 'lifecycleState')).toMatchObject({
      state: 'set',
      value: 'active',
    });
    expect(w.property(address, 'outcomeStatus')).toMatchObject({
      state: 'set',
      value: 'unachieved',
    });
  };
  assertLifecycle();
  const before = w.extended(address);
  const at = () => Date.now() - epoch;
  const earlyAt = at();
  const early = w.post(
    'DM',
    earlyAt,
    'Request: Earlier decison',
    'UBOSS',
    1_000,
  );
  const params = { id: rowItemId(address) };
  const body = { scopeVersion: before.scopeVersion };
  const done = attentionActionResult.parse(
    w.action({ route: 'markItemDone', params, body })?.body,
  );
  assertLifecycle();
  expect(w.history(address)[0]?.parts[0]?.members).toEqual(
    expect.arrayContaining([root, early]),
  );
  const mute = attentionActionResult.parse(
    w.action({ route: 'muteItem', params, body })?.body,
  );
  assertLifecycle();
  w.post('DM', earlyAt, 'Request: Earlier decision', 'UBOSS', 1_000, {
    kind: 'edited',
    edited: timestamp(Date.now() + 1),
  });
  await timers();
  expect(w.extended(address)).toMatchObject({
    suppressed: true,
    breakthrough: null,
    topAsk: { text: 'Earlier decision' },
  });
  expect(w.todo()?.items).toEqual([]);
  const newAt = at();
  w.post('DM', newAt, 'Request: New decison', 'UBOSS', 1_000);
  w.post('DM', newAt, 'Request: New decision', 'UBOSS', 1_000, {
    kind: 'edited',
    edited: timestamp(Date.now() + 1),
  });
  expect(w.extended(address).suppressed).toBe(true);
  await timers();
  expect(w.extended(address)).toMatchObject({
    suppressed: false,
    breakthrough: 'muted · asked you',
    attention: 'input',
    topAsk: { text: 'New decision' },
    why: { importanceMatches: expect.any(Array) },
  });
  assertLifecycle();
  expect(w.todo()?.items).toMatchObject([
    { topAsk: { text: 'New decision' }, oldestAskSince: expect.any(Number) },
  ]);
  const undo = attentionActionResult.parse(
    w.action({
      route: 'undoAttentionChoice',
      params: { actionId: mute.actionId },
      body: {},
    })?.body,
  );
  assertLifecycle();
  expect(undo.items).toMatchObject([
    {
      activeChoice: null,
      suppressed: false,
      attention: 'input',
      lastOpenedAt: mute.items[0]!.lastOpenedAt,
    },
  ]);
  expect(
    w.db.read((db) =>
      db.all(
        sql`select action_id, status from attention_choices order by sequence`,
      ),
    ),
  ).toEqual([
    { action_id: done.actionId, status: 'reopened' },
    { action_id: mute.actionId, status: 'undone' },
  ]);
  expect(w.history(address).at(-1)?.parts[0]?.detail).toEqual(undo.items[0]);
});

test.each(['indexed', 'full'] as const)(
  'choices and the pinned view survive both ends of a run on %s placement',
  async (path) => {
    const w = fixture(':memory:', undefined, false, true, true, true);
    const wake = vi.spyOn(w.grouping!, 'sourceMessageChanged');
    const place = 'LONG';
    const minute = 60_000;
    w.place(place);
    const survivor = w.post(place, -24 * minute, 'Routine update');
    for (let i = -23; i < 0; i++) w.post(place, i * minute, 'Routine update');
    // Keep the source clock ahead of the choice clock so that it is the
    // introduction position, not source time alone, that excludes this ask.
    const intro = w.post(place, minute, 'Request: Old decision', 'UBOSS');
    const address = w.address(intro);
    const itemId = rowItemId(address);
    const introduction = () =>
      w.db.read((db) => conversationIntroductionPosition(db, intro));
    const initialPosition = introduction();
    expect(initialPosition).toEqual(expect.any(Number));
    await timers();
    const oldAsk = w.extended(address).topAsk!;
    expect(oldAsk.text).toBe('Old decision');

    const all = 'local-all';
    expect(
      w.db.transaction((tx) => w.viewWriter!.patch(tx, all, { pinned: true }))
        .kind,
    ).toBe('saved');
    const providers = new LiveProviders([attentionLive]);
    const settlePin = async (...items: string[]) => {
      await timers();
      w.db.read((db) => {
        const entry = providers
          .directory(db, () => {})
          ?.views.find(({ definition }) => definition.id === all);
        expect(entry).toMatchObject({
          definition: { pinned: true },
          counts: { total: items.length },
        });
        expect(
          viewMembers(db, all)
            .map(({ itemId }) => itemId)
            .sort(),
        ).toEqual(items.sort());
      });
    };
    const mark = (route: 'markItemDone' | 'muteItem') => {
      const scopeVersion = w.extended(address).scopeVersion;
      const result = w.action({
        route,
        params: { id: itemId },
        body: { scopeVersion },
      });
      expect(result?.status).toBe(200);
      const choice = attentionActionResult.parse(result?.body);
      expect(choice.items[0]!.lastOpenedAt!).toBeLessThan(epoch + minute);
      return choice.actionId;
    };
    const undo = (actionId: string) =>
      w.action({
        route: 'undoAttentionChoice',
        params: { actionId },
        body: {},
      });
    const grow = (offset: number, text = 'Routine update') => {
      if (path === 'full') {
        // A stale neighborhood takes normal placement without changing gaps
        // or the source facts. Full placement refreshes its revision.
        w.db.transaction(({ db }) =>
          db.run(sql`
            UPDATE conversation_neighborhoods SET revision = revision + 1
            WHERE source_id = ${sourceId} AND place_id = ${place}
          `),
        );
      }
      wake.mockClear();
      const id = w.post(place, offset, text, 'UBOSS');
      expect(w.address(id)).toBe(address);
      expect(wake).toHaveBeenCalledTimes(1);
      const knownPart = wake.mock.calls[0]![4];
      if (path === 'indexed') expect(knownPart).toEqual(expect.any(String));
      else expect(knownPart).toBeUndefined();
    };
    const suppressedAfterGrowth = async (
      actionId: string,
      ...ends: number[]
    ) => {
      for (const offset of ends) {
        grow(offset);
        await settlePin();
        expect(w.extended(address)).toMatchObject({
          activeChoice: { actionId },
          suppressed: true,
          breakthrough: null,
          topAsk: { id: oldAsk.id },
        });
        expect(introduction()).toBe(initialPosition);
      }
    };

    await settlePin(itemId);
    const done = mark('markItemDone');
    await suppressedAfterGrowth(done, -25 * minute, 2 * minute);
    grow(3 * minute, 'Request: Reopen Done');
    await settlePin(itemId);
    expect(w.extended(address)).toMatchObject({
      suppressed: false,
      activeChoice: null,
      attention: 'input',
    });
    expect(w.read(address)).toMatchObject({
      state: 'set',
      value: expect.arrayContaining([
        expect.objectContaining({ text: 'Reopen Done' }),
      ]),
    });
    const mute = mark('muteItem');
    await suppressedAfterGrowth(mute, -26 * minute, 4 * minute);
    grow(5 * minute, 'Request: Break through Mute');
    await settlePin(itemId);
    expect(w.extended(address)).toMatchObject({
      activeChoice: { actionId: mute },
      suppressed: false,
      breakthrough: 'muted · asked you',
      attention: 'input',
      topAsk: { text: 'Break through Mute' },
    });

    w.split(survivor, intro);
    const moved = w.address(intro);
    expect(moved).not.toBe(address);
    await settlePin(itemId);
    expect(w.address(survivor)).toBe(address);
    expect(introduction()).toBe(initialPosition);
    expect(w.extended(moved)).toMatchObject({
      activeChoice: { actionId: mute },
      suppressed: true,
      breakthrough: null,
      topAsk: { id: oldAsk.id, text: 'Old decision' },
    });
    expect(w.extended(address)).toMatchObject({
      activeChoice: { actionId: mute },
      breakthrough: 'muted · asked you',
      topAsk: { text: 'Break through Mute' },
    });
    const afterSplit = w.head();
    expect(undo(done)).toMatchObject({
      status: 409,
      body: { error: { code: 'attention_undo_conflict' } },
    });
    expect(w.head()).toBe(afterSplit);

    w.access(place, false, 2);
    await settlePin();
    expect(w.address(intro)).toBeUndefined();
    expect(w.address(survivor)).toBeUndefined();
    const withdrawn = w.head();
    expect(undo(mute)).toMatchObject({
      status: 404,
      body: { error: { code: 'not_found' } },
    });
    expect(w.head()).toBe(withdrawn);
    w.access(place, true, 3);
    await settlePin(itemId);
    const result = undo(mute);
    expect(result?.status).toBe(200);
    expect(
      attentionActionResult.parse(result?.body).items.map((item) => ({
        id: item.itemId,
        choice: item.activeChoice,
        suppressed: item.suppressed,
      })),
    ).toEqual(
      [itemId, rowItemId(moved)]
        .sort()
        .map((id) => ({ id, choice: null, suppressed: false })),
    );
    await settlePin(itemId, rowItemId(moved));
  },
);

test('coverage selects the newest complete choice, leaves partial rows unsuppressed and follows a split', async () => {
  const w = fixture(':memory:', undefined, false, true);
  for (const place of ['CA', 'CB', 'CC']) w.place(place);
  const a = w.post('CA', 1_000, 'A');
  const b = w.post('CB', 2_000, 'B');
  const c = w.post('CC', 3_000, 'C');
  const aRow = w.address(a);
  const mark = (root: string, route: 'markItemDone' | 'muteItem') => {
    const address = w.address(root);
    return attentionActionResult.parse(
      w.action({
        route,
        params: { id: rowItemId(address) },
        body: { scopeVersion: w.extended(address).scopeVersion },
      })?.body,
    );
  };
  const done = mark(a, 'markItemDone');
  await timers(1);
  const mute = mark(b, 'muteItem');
  const grown = w.post('CA', 1_500, 'A update', asker, 1_000);
  expect(w.extended(aRow).activeChoice?.actionId).toBe(done.actionId);
  w.merge(a, b);
  const merged = w.address(a);
  expect(w.extended(merged)).toMatchObject({
    activeChoice: { actionId: mute.actionId },
    lastOpenedAt: mute.items[0]!.lastOpenedAt,
  });
  expect(
    w.action({
      route: 'openItem',
      params: { id: rowItemId(aRow) },
      body: { scopeVersion: done.items[0]!.scopeVersion, reason: 'opened' },
    })?.status,
  ).toBe(409);
  w.merge(a, c);
  expect(w.extended(w.address(a))).toMatchObject({
    activeChoice: null,
    suppressed: false,
    partsMarkedEarlier: 'parts marked done or muted earlier',
  });
  w.split(a, c);
  expect(w.extended(w.address(a))).toMatchObject({
    activeChoice: { actionId: mute.actionId },
  });
  expect(w.extended(w.address(c))).toMatchObject({
    activeChoice: null,
    lastOpenedAt: null,
  });
  expect(w.address(grown)).toBe(w.address(a));
});

test('a private join cannot widen choices, replay or last open when access is lost again', async () => {
  const w = fixture(':memory:', undefined, false, true);
  w.place('A');
  w.place('B');
  w.place('PRIVATE', true);
  const a = w.post('A', 1_000, 'A');
  const b = w.post('B', 2_000, 'B');
  const witness = w.post('PRIVATE', 3_000, 'Private bridge');
  const addressA = w.address(a);
  const addressB = w.address(b);
  const firstToken = w.extended(addressA).scopeVersion;
  w.joinWith(a, b, witness);
  const joined = w.address(a);
  const joinedVersion = w.extended(joined).scopeVersion;
  w.access('PRIVATE', false, 2);
  expect(w.address(a)).toBe(addressA);
  expect(w.address(b)).toBe(addressB);
  const aDetail = w.extended(addressA);
  expect(aDetail.scopeVersion).not.toBe(firstToken);
  expect(aDetail).toMatchObject({
    activeChoice: null,
    partsMarkedEarlier: null,
    lastOpenedAt: null,
  });

  const mute = attentionActionResult.parse(
    w.action({
      route: 'muteItem',
      params: { id: rowItemId(addressA) },
      body: { scopeVersion: aDetail.scopeVersion },
    })?.body,
  );
  expect(w.extended(addressB)).toMatchObject({
    activeChoice: null,
    partsMarkedEarlier: null,
    lastOpenedAt: null,
  });
  w.access('PRIVATE', true, 3);
  expect(w.extended(w.address(a))).toMatchObject({
    activeChoice: null,
    partsMarkedEarlier: 'parts marked done or muted earlier',
    lastOpenedAt: mute.items[0]!.lastOpenedAt,
  });
  expect(w.extended(w.address(a)).scopeVersion).not.toBe(joinedVersion);
  const joinedAction = attentionActionResult.parse(
    w.action({
      route: 'openItem',
      params: { id: rowItemId(w.address(a)) },
      body: {
        scopeVersion: w.extended(w.address(a)).scopeVersion,
        reason: 'opened',
      },
    })?.body,
  );
  w.access('PRIVATE', false, 4);
  expect(
    w.db.read((db) => attentionActionReadable(db, joinedAction.actionId)),
  ).toBe(false);
  expect(w.extended(addressA)).toMatchObject({
    activeChoice: { actionId: mute.actionId },
    suppressed: true,
    partsMarkedEarlier: null,
  });
  // This row was not covered by the separately scoped mute. The explicit
  // combined open still overlaps it, but its historical why is inaccessible.
  expect(w.extended(addressB)).toMatchObject({
    activeChoice: null,
    partsMarkedEarlier: null,
    lastOpenedAt: joinedAction.items[0]!.lastOpenedAt,
  });
});

test('held import restores exact Browse rows and previews when its only readable proof is withdrawn', async () => {
  const w = fixture(':memory:', undefined, false, true, true);
  const all = viewIds[2]!;
  function read(view?: string, preview?: string, catchingUp = false) {
    return w.db.read((scope) => {
      const { databaseId, head } = readLogHead(scope);
      const body = new RestBody();
      const prepared = prepareConversationRead(
        () => scope,
        body,
        view,
        encodeMarker(databaseId, head),
        catchingUp,
        preview,
      );
      while (!prepared.steps.next().done) {
        // A single committed scope is sufficient in this deterministic test.
      }
      const assembly = body.assemble();
      for (;;) {
        const step = assembly.next();
        if (step.done)
          return {
            status: prepared.status?.(),
            data: JSON.parse(step.value.toString()) as unknown,
          };
      }
    });
  }
  w.place('A');
  w.place('B');
  w.place('PRIVATE', true);
  const a = w.post('A', 1_000, 'Public A');
  const b = w.post('B', 2_000, 'Public B');
  const witness = w.post('PRIVATE', 3_000, 'Private bridge');
  const aRef = rowItemId(w.address(a));
  const bRef = rowItemId(w.address(b));
  await timers();
  const open = w.action({
    route: 'openItem',
    params: { id: aRef },
    body: {
      scopeVersion: w.extended(w.address(a)).scopeVersion,
      reason: 'opened',
    },
  });
  expect(open?.status).toBe(200);
  w.joinWith(a, b, witness);
  const winner = rowItemId(w.address(a));
  expect(winner).toBe(aRef);
  await timers();
  expect(
    routes.getViewSnapshot.responses[200].schema.parse(read(all).data).count,
  ).toBe(1);
  w.db.transaction((tx) =>
    tx.db
      .insert(slackHistoryRuns)
      .values({
        id: 'prefix-rebuild-probe',
        sourceId,
        from: 0,
        to: 10,
        depth: 30,
        phase: 'history',
        window: 0,
        windowTo: 10,
        discoveryComplete: true,
      })
      .run(),
  );
  const published = w.db.read(currentConversationPublication);
  w.access('PRIVATE', false, 2);
  await timers();
  expect(w.db.read((db) => viewSettled(db, viewOwner))).toBe(true);
  expect(w.db.read(currentConversationPublication)).toBe(published);
  expect(
    w.db.read((db) =>
      db.get(sql`
    SELECT state, blocked_reason FROM jobs WHERE type = 'conversations.refresh' ORDER BY id DESC LIMIT 1
  `),
    ),
  ).toEqual({
    state: 'blocked',
    blocked_reason: 'conversations-history-import',
  });

  // No foreground detail, writer replay, or prior Browse request resolves the
  // restored alias; both previews authorize the exact requested cohort.
  const pa = read(all, aRef);
  const pb = read(all, bRef);
  for (const [response, ref, id, title] of [
    [pa, aRef, a, 'Public A'],
    [pb, bRef, b, 'Public B'],
  ] as const) {
    expect(response.status).toBe(200);
    const body = routes.getItemPreview.responses[200].schema.parse(
      response.data,
    );
    expect(body.itemRef.id).toBe(ref);
    expect(body.title).toBe(title);
    expect(body.messages.map((message) => message.id)).toEqual([id]);
    expect(body.messages.map((message) => message.text)).toEqual([title]);
  }
  const directory = routes.listViews.responses[200].schema.parse(read().data);
  const snapshot = routes.getViewSnapshot.responses[200].schema.parse(
    read(all, undefined, true).data,
  );
  expect(snapshot.catchingUp).toBe(true);
  expect(snapshot.count).toBe(2);
  expect(snapshot.items.map((row) => row.itemRef.id).sort()).toEqual(
    [aRef, bRef].sort(),
  );
  expect(snapshot.items.map((row) => row.occurrenceId).sort()).toEqual(
    [aRef, bRef].sort(),
  );
  expect(
    directory.views.map(({ key, counts }) => [
      key,
      counts.total,
      counts.unread,
    ]),
  ).toEqual([
    ['todo', 0, 0],
    ['catch-up', 0, 0],
    ['all', 2, 1],
  ]);
  expect(
    snapshot.items.find(({ itemRef }) => itemRef.id === aRef)?.unread,
  ).toBe(false);
  expect(
    snapshot.items.find(({ itemRef }) => itemRef.id === bRef)?.unread,
  ).toBe(true);
  expect(snapshot.directory).toEqual(directory);
  for (const response of [pa.data, pb.data, directory, snapshot]) {
    const content = JSON.stringify(response);
    for (const revoked of [
      witness,
      'Private bridge',
      'PRIVATE',
      'materialRef',
      'explanations',
    ])
      expect(content).not.toContain(revoked);
  }
  const providers = new LiveProviders([attentionLive]);
  function delta(event: 'settled' | 'move') {
    const before = w.db.read(readLogHead);
    w.db.transaction((tx) =>
      tx.recordChange({
        kind: viewChange,
        subjectKind: 'conversation',
        subjectId: winner,
        viewHints: [all],
        data: { view: all, after: 'start', event },
      }),
    );
    return w.db.read((db) =>
      renderBatch(
        db,
        providers,
        new Set([all]),
        {
          databaseId: before.databaseId,
          position: before.head,
        },
        true,
        100,
        () => {},
      ),
    );
  }
  const settled = delta('settled');
  expect(settled.reason).toBeUndefined();
  expect(settled.data).toContain('caught-up');
  for (let attempt = 0; attempt < 3; attempt++) {
    const stale = delta('move');
    expect(stale.reason).toBe('not-replayable');
    expect(stale.data).not.toContain('view-moved');
    const replacement = routes.getViewSnapshot.responses[200].schema.parse(
      read(all, undefined, true).data,
    );
    expect(replacement.items).toEqual(snapshot.items);
  }

  const oracleRoot = mkdtempSync(join(tmpdir(), 'browse-oracle-'));
  cleanup.push(async () =>
    rmSync(oracleRoot, { recursive: true, force: true }),
  );
  const oraclePath = join(oracleRoot, 'replay.sqlite');
  await w.db.backup(oraclePath);
  const oracle = fixture(oraclePath, new Map(), false, true);
  // Foreground replay on the copy is the oracle, never the Browse response path.
  expect(rowItemId(oracle.address(a))).toBe(aRef);
  expect(rowItemId(oracle.address(b))).toBe(bRef);
  expect(w.db.read(currentConversationPublication)).toBe(published);
});

test('a readable independent bundle keeps its edge without importing a witness-only place', async () => {
  const w = fixture(':memory:', undefined, false, true, true);
  w.place('LEFT');
  w.place('RIGHT');
  w.place('PRIVATE', true);
  const left = w.post('LEFT', 1000, 'Public left');
  const right = w.post('RIGHT', 2000, 'Public right');
  const witness = w.post('PRIVATE', 3000, 'Private alternative');
  w.joinBundles(left, right, [witness, left]);
  const expected = rowItemId(w.address(left));
  expect(w.address(left)).toBe(w.address(right));
  await timers();
  w.db.transaction((tx) =>
    tx.db
      .insert(slackHistoryRuns)
      .values({
        id: 'held-bundle-test',
        sourceId,
        from: 0,
        to: 10,
        depth: 30,
        phase: 'history',
        window: 0,
        windowTo: 10,
        discoveryComplete: true,
      })
      .run(),
  );
  const p = w.db.read(currentConversationPublication);
  w.access('PRIVATE', false, 2);
  await timers();
  const body = new RestBody();
  w.db.read((scope) => {
    expect(viewSettled(scope, viewOwner)).toBe(true);
    const { databaseId, head } = readLogHead(scope);
    const read = prepareConversationRead(
      () => scope,
      body,
      viewIds[2],
      encodeMarker(databaseId, head),
      true,
    );
    while (!read.steps.next().done) {
      /* drive the bounded reader */
    }
  });
  const assembled = body.assemble();
  let data = assembled.next();
  while (!data.done) data = assembled.next();
  const snapshot = routes.getViewSnapshot.responses[200].schema.parse(
    JSON.parse(data.value.toString()),
  );
  expect(snapshot.items.map(({ itemRef }) => itemRef.id)).toEqual([expected]);
  expect(data.value.toString()).not.toContain(witness);
  expect(w.db.read(currentConversationPublication)).toBe(p);
});

test('undo after a split returns every affected part, or none when a later replacement wins one', async () => {
  const w = fixture(':memory:', undefined, false, true);
  w.place('LEFT');
  w.place('RIGHT');
  const a = w.post('LEFT', 1_000, 'Left');
  const b = w.post('RIGHT', 2_000, 'Right');
  const mark = (root: string, route: 'markItemDone' | 'muteItem') => {
    const address = w.address(root);
    return attentionActionResult.parse(
      w.action({
        route,
        params: { id: rowItemId(address) },
        body: { scopeVersion: w.extended(address).scopeVersion },
      })?.body,
    );
  };
  const undo = (actionId: string) =>
    w.action({ route: 'undoAttentionChoice', params: { actionId }, body: {} });
  w.merge(a, b);
  const choice = mark(a, 'muteItem');
  w.split(a, b);
  const parts = [w.address(a), w.address(b)].map(rowItemId).sort();
  expect(w.extended(w.address(a)).suppressed).toBe(true);
  expect(w.extended(w.address(b)).suppressed).toBe(true);
  w.access('RIGHT', false, 2);
  const revoked = w.head();
  expect(undo(choice.actionId)?.status).toBe(404);
  expect(w.head()).toBe(revoked);
  expect(w.extended(w.address(a)).activeChoice?.actionId).toBe(choice.actionId);
  w.access('RIGHT', true, 3);
  expect(w.extended(w.address(b)).activeChoice?.actionId).toBe(choice.actionId);
  const bDone = mark(b, 'markItemDone');
  const head = w.head();
  expect(undo(choice.actionId)?.status).toBe(409);
  expect(w.head()).toBe(head);
  expect(w.extended(w.address(a)).activeChoice?.actionId).toBe(choice.actionId);
  expect(w.extended(w.address(b)).activeChoice?.actionId).toBe(bDone.actionId);
  expect(
    attentionActionResult.parse(undo(bDone.actionId)?.body).items,
  ).toMatchObject([
    {
      itemId: rowItemId(w.address(b)),
      activeChoice: { kind: 'mute', actionId: choice.actionId },
      lastOpenedAt: bDone.items[0]!.lastOpenedAt,
    },
  ]);
  const restored = attentionActionResult.parse(undo(choice.actionId)?.body);
  expect(restored.items.map(({ itemId }) => itemId)).toEqual(parts);
  expect(
    restored.items.every(
      ({ suppressed, lastOpenedAt }) => !suppressed && lastOpenedAt !== null,
    ),
  ).toBe(true);
});

test('undo uses surviving parts after a captured message and an ordinary addition are deleted', async () => {
  const w = fixture(':memory:', undefined, false, true);
  w.place('DM', 'dm');
  const root = w.post('DM', 1_000, 'Status update');
  const removed = w.post('DM', 2_000, 'First note', asker, 1_000);
  await timers();
  const address = w.address(root);
  const itemId = rowItemId(address);
  const mute = attentionActionResult.parse(
    w.action({
      route: 'muteItem',
      params: { id: itemId },
      body: { scopeVersion: w.extended(address).scopeVersion },
    })?.body,
  );
  const grown = w.post('DM', 3_000, 'Second note', asker, 1_000);
  w.post('DM', 2_000, '', asker, 1_000, { kind: 'deleted' });
  w.post('DM', 3_000, '', asker, 1_000, {
    kind: 'inferred-deleted',
    observation: 1,
  });
  await timers();
  expect(w.extended(address)).toMatchObject({
    activeChoice: { actionId: mute.actionId },
    suppressed: true,
  });
  expect(
    w.db.read((db) =>
      db.all(
        sql`SELECT message_id FROM attention_choice_coverage WHERE action_id = ${mute.actionId}`,
      ),
    ),
  ).toEqual(
    expect.arrayContaining([{ message_id: removed }, { message_id: grown }]),
  );
  const command = {
    route: 'undoAttentionChoice',
    params: { actionId: mute.actionId },
    body: {},
  } as const;
  const accepted = w.action(command, 'undo-deleted');
  expect(accepted?.status).toBe(200);
  const response = attentionActionResult.parse(accepted?.body);
  expect(response.items).toMatchObject([
    {
      itemId,
      activeChoice: null,
      suppressed: false,
      attention: 'watch',
      lastOpenedAt: mute.items[0]!.lastOpenedAt,
    },
  ]);
  expect(w.history(address).at(-1)?.parts[0]?.members).toEqual([root]);
  expect(w.action(command, 'undo-deleted')?.body).toEqual(response);
  expect(w.action(command)?.status).toBe(409);
  w.post('DM', 3_000, 'Second note restored', asker, 1_000, {
    kind: 'original',
    observation: 2,
  });
  expect(w.extended(w.address(root))).toMatchObject({
    activeChoice: null,
    partsMarkedEarlier: null,
  });
});

test.each([
  ['markItemDone', 'muteItem'],
  ['muteItem', 'muteItem'],
  ['muteItem', 'markItemDone'],
] as const)(
  'merged coverage checks the losing %s choice under %s',
  async (left, right) => {
    const w = fixture(':memory:', undefined, false, true);
    w.place('A');
    w.place('B');
    const a = w.post('A', 1_000, 'A update');
    const b = w.post('B', 2_000, 'B update');
    await timers();
    const mark = (id: string, route: typeof left) => {
      const address = w.address(id);
      return attentionActionResult.parse(
        w.action({
          route,
          params: { id: rowItemId(address) },
          body: { scopeVersion: w.extended(address).scopeVersion },
        })?.body,
      );
    };
    const older = mark(a, left);
    const winner = mark(b, right);
    w.merge(a, b);
    const merged = w.address(a);
    expect(w.extended(merged)).toMatchObject({
      suppressed: true,
      activeChoice: { actionId: winner.actionId },
    });
    w.post(
      'A',
      Date.now() - epoch + 1,
      'Request: Choose a date',
      'UBOSS',
      1_000,
    );
    await timers();
    const doneReopened = left === 'markItemDone';
    expect(w.extended(merged)).toMatchObject({
      attention: 'input',
      suppressed: false,
      activeChoice: doneReopened ? null : { actionId: winner.actionId },
      breakthrough: doneReopened ? null : 'muted · asked you',
      partsMarkedEarlier: doneReopened
        ? 'parts marked done or muted earlier'
        : null,
      why: {
        choice: doneReopened
          ? null
          : { kind: 'mute', actionId: older.actionId, effect: 'breakthrough' },
      },
    });
    expect(w.todo()?.items).toMatchObject([
      { itemId: rowItemId(merged), topAsk: { text: 'Choose a date' } },
    ]);
    expect(
      w.db.read((db) =>
        db.all(
          sql`SELECT action_id,status FROM attention_choices ORDER BY sequence`,
        ),
      ),
    ).toEqual([
      {
        action_id: older.actionId,
        status: doneReopened ? 'reopened' : 'active',
      },
      { action_id: winner.actionId, status: 'active' },
    ]);
  },
);

test('Properties keep suppression and last open while a sweep is pending', async () => {
  const w = fixture(':memory:', undefined, false, 'scripted');
  // This input is formal, so the old raw input remains readable after a
  // generation bump. The personal overlay must still win that race.
  w.place('DM', 'dm');
  const root = w.post('DM', 1_000, 'Request: Pick a date', 'UBOSS');
  const address = w.address(root);
  await timers();
  expect(w.property(address, 'attention')).toMatchObject({
    state: 'set',
    value: 'input',
  });
  const muted = attentionActionResult.parse(
    w.action({
      route: 'muteItem',
      params: { id: rowItemId(address) },
      body: { scopeVersion: w.extended(address).scopeVersion },
    })?.body,
  );
  expect(w.property(address, 'attention')).toMatchObject({
    state: 'set',
    value: 'none',
    stale: false,
  });
  const generation = () =>
    w.db.read(
      (db) =>
        db.get<{ route_generation: number }>(
          sql`SELECT route_generation FROM attention_refresh`,
        )!.route_generation,
    );
  const prior = generation();
  // An older policy starts a sweep of every row.
  w.db.transaction((tx) => {
    tx.db.run(
      sql`UPDATE attention_user_policies SET policy_version = 'earlier'`,
    );
    w.judgments!.seed(tx);
  });
  expect(generation()).toBeGreaterThan(prior);
  // No timers and no attention detail read: neither the sweep nor a
  // writer-side repair can run before these Properties reads.
  expect(w.property(address, 'attention')).toMatchObject({
    state: 'set',
    value: 'none',
    stale: true,
  });
  expect(w.property(address, 'importance')).toMatchObject({
    state: 'set',
    value: 'high',
    stale: true,
  });
  expect(w.property(address, 'lastOpenedAt')).toMatchObject({
    state: 'set',
    value: muted.items[0]!.lastOpenedAt,
    stale: false,
  });
  await timers(11_000);
  expect(w.property(address, 'attention')).toMatchObject({
    state: 'set',
    value: 'none',
    stale: false,
  });
});

test('choices, opens, and a muted gate cycle do not queue or dispatch model work', async () => {
  const w = fixture(':memory:', undefined, false, 'scripted');
  const { address } = await settlePolicy(w);
  const ticket = (sequence: number, title: string) =>
    w.db.transaction((tx) =>
      w.records.workItem(
        tx,
        {
          ...identity('unrelated-ticket'),
          title,
          state: 'open',
          assignee: null,
          requestedActors: [],
          link: null,
          visibility: { viewer },
          sourceVersion: { kind: 'snapshot', sequence },
        },
        Date.now(),
      ),
    );
  ticket(1, 'Separate ticket');
  await timers(11_000);

  const modelWork = () => ({
    calls: [w.calls.length, w.policyCalls.length, w.sharedCalls.length],
    jobs: w.db.read((db) =>
      db.all(
        sql`SELECT id,type,state,attempts,last_trigger_seq FROM jobs ORDER BY id`,
      ),
    ),
  });
  const before = modelWork();
  const initial = w.extended(address);
  const params = { id: rowItemId(address) };
  const body = { scopeVersion: initial.scopeVersion };
  const mute = () =>
    attentionActionResult.parse(
      w.action({ route: 'muteItem', params, body })?.body,
    );
  const first = mute();
  expect(modelWork()).toEqual(before);
  expect(
    w.action({
      route: 'undoAttentionChoice',
      params: { actionId: first.actionId },
      body: {},
    })?.status,
  ).toBe(200);
  expect(modelWork()).toEqual(before);
  expect(
    w.action({ route: 'openItem', params, body: { ...body, reason: 'opened' } })
      ?.status,
  ).toBe(200);
  expect(modelWork()).toEqual(before);

  mute();
  const muted = w.extended(address);
  expect(muted).toMatchObject({ suppressed: true, attention: 'none' });
  const head = w.head();
  w.gate(true);
  await timers();
  expect(w.extended(address)).toEqual(muted);
  w.gate(false, true);
  expect(w.gateOpen()).toBe(true);
  await timers();
  expect(w.extended(address)).toEqual(muted);
  expect(w.head()).toBe(head);
  expect(modelWork()).toEqual(before);

  // A revision-only update carries no source material change.
  ticket(2, 'Separate ticket');
  await timers();
  expect(w.extended(address)).toEqual(muted);
  expect(w.head()).toBe(head);
  expect(modelWork()).toEqual(before);

  // A material edit publishes its own source value, not an Attention or
  // conversation invalidation.
  ticket(3, 'Renamed separate ticket');
  await timers();
  expect(w.extended(address)).toEqual(muted);
  const changes = w.db.read((db) =>
    db.all<{ kind: string; subject_kind: string }>(
      sql`SELECT kind,subject_kind FROM change_log WHERE position > ${head} ORDER BY position`,
    ),
  );
  expect(changes).toContainEqual({
    kind: 'source-work-item.edited',
    subject_kind: 'source-work-item',
  });
  expect(
    changes.every(({ subject_kind }) => subject_kind === 'source-work-item'),
  ).toBe(true);
  expect(modelWork()).toEqual(before);
});

test.each(['next-day', 'stopped'] as const)(
  'Done stays closed after a %s reply check and Thanks, then reopens for a valid new request',
  async (failure) => {
    const w = fixture(':memory:', undefined, true, true, false, false, failure);
    w.place('DM', 'dm');
    const root = w.post('DM', 1000, 'Request: Pick the rollout size', 'UBOSS');
    const address = w.address(root);
    await timers();
    const params = { id: rowItemId(address) };
    attentionActionResult.parse(
      w.action({
        route: 'markItemDone',
        params,
        body: { scopeVersion: w.extended(address).scopeVersion },
      })?.body,
    );
    w.post('DM', Date.now() - epoch, 'I will look into it', viewer, 1000);
    // The existing delay for detection allows observing the reply disposition
    // before the covering generation commits.
    await timers(10);
    expect(w.calls.filter((input) => input.triggeringReply)).toHaveLength(1);
    expect(w.read(address)).toMatchObject({ checking: false });
    const settings = () =>
      w.db.read((r) => readIncompleteChecks(r, Buffer.alloc(32), 25).body);
    expect(settings()).toMatchObject({
      items: [
        {
          check: 'answered-requests',
          condition: failure === 'stopped' ? 'stopped' : 'dated',
        },
      ],
    });
    w.post('DM', Date.now() - epoch, 'Thanks!', 'UBOSS', 1000);
    await timers();
    expect(w.extended(address)).toMatchObject({
      suppressed: true,
      activeChoice: { kind: 'done' },
    });
    expect(settings()).toMatchObject({ items: [] });

    w.post(
      'DM',
      Date.now() - epoch,
      'Request: Choose a backup rollout date',
      'UBOSS',
      1000,
    );
    await timers();
    expect(w.extended(address)).toMatchObject({
      suppressed: false,
      activeChoice: null,
    });
    expect(w.read(address)).toMatchObject({
      value: expect.arrayContaining([
        expect.objectContaining({ text: 'Choose a backup rollout date' }),
      ]),
    });
    await timers(24 * 3600_000);
    expect(w.calls.filter((input) => input.triggeringReply)).toHaveLength(1);
  },
);
