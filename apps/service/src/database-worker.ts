import type { ReferenceLookup } from '@accomplice/conversations';
import { teamSplitPending } from './ai-subscription.js';
import { attachConversationViews } from './view-writer.js';
import { readLogHead } from '@accomplice/store';
import { readViewHandoff, viewOwner, viewSettled } from '@accomplice/views';
import {
  Attention,
  AttentionJudgments,
  asksTiming,
  contributorKind,
  judgmentTiming,
  listImportantPlaceIds,
} from '@accomplice/attention';
import {
  conversationResponseFor,
  routes,
  validateReply,
} from '@accomplice/contract';
import {
  asksRecipe,
  attentionRulesRecipe,
  modelConfigured,
  selectRevision,
  snapshot as aiSnapshot,
} from '@accomplice/ai';
import { Topics, assignmentTuning } from '@accomplice/topics';
import { CoveredWriter } from './covered-writer.js';
import { encodeCoveredReply } from './covered-reply.js';
import {
  Lifecycle,
  activityRowsForActor,
  outcomeEvidenceTask,
  lifecycleDefaults,
} from '@accomplice/lifecycle';
import { componentOf } from '@accomplice/conversations';
import {
  browseCoverage,
  certifyBrowseRouting,
  Conversations,
  ConversationUnavailable,
  conversationOutputBudget,
  currentConversationPublication,
  currentConversationBinding,
  type RebuildWrite,
} from '@accomplice/conversations';
import { Participants } from '@accomplice/participants';
import { performParticipantAction } from './participant-http.js';
import { errorReply } from './actions.js';
import { dirname } from 'node:path';
import { sql } from 'drizzle-orm';
import { composeEmbeddings } from './embeddings-worker.js';
import {
  SlackBackfill,
  SlackReconciliation,
  SlackIntake,
  liveBindingKey,
  SlackConnector,
  SlackDirectory,
  SlackEmojiJob,
  SlackSession,
  backfillDays,
} from '@accomplice/source-slack';
import {
  workerSlackHistory,
  workerPictureFixture,
} from './sources/history-transport.js';
import {
  CommonRecords,
  readSlackSource,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import type { JobContext } from '@accomplice/jobs';
import { AiDispatchWriter, AiJobs } from './ai-jobs.js';
import { registerDeadAudit } from './ai-recover-dead.js';
import { AiWorkerPort } from './ai-worker-port.js';
import { AiWriter } from './ai-writer.js';
import { SourceWriter } from './sources/writer.js';
import { profileInvalidation } from './profile-live.js';
import { ProfileWriter } from './profile-writer.js';
import { SetupWriter } from './onboarding.js';
import { activateSecret, performAction } from './actions.js';
import { registerScratch } from './dev/scratch/actions.js';
import { WriterGateTimeout, writerPermit } from './live/permit.js';
import {
  ConversationReservation,
  conversationNow,
} from './conversation-reservation.js';
import { conversationFixtureClock } from './conversation-clock.js';
import { composeJobs } from './jobs.js';
import { parentPort, workerData } from 'node:worker_threads';
import {
  ApplicationDatabase,
  executeAction,
  ConfigurationStore,
  SecretMetadata,
  type DatabaseTransaction,
  type ReadDatabase,
} from '@accomplice/store';
import { Properties } from '@accomplice/properties';
import type {
  DatabaseStartup,
  Operation,
  Request,
  Response,
} from './database-protocol.js';
import { composeNamespaces } from './namespaces.js';

const port = parentPort;
if (!port) throw new Error('Database worker requires a parent');

function send(message: Response): void {
  port!.postMessage(message);
}

async function start({
  filename,
  composition,
  jobFixture,
  aiFixtureCount,
  jobInventoryFixture,
  publicationGate,
  scratch,
  receiptRetentionMs,
  memorySecretBoot,
  downloadLocalModel,
  slackHistoryPort,
  slackLive,
  slackHistoryTestSpeed,
  slackPictureFixture,
  syntheticParticipantDirectory: directoryFixture,
  conversationFixture,
  conversationFixtureClock: enableFixtureClock,
  reconciliationFixtureStart,
  tracePrefixRebuild,
}: DatabaseStartup): Promise<void> {
  let database: ApplicationDatabase | undefined;
  let stage: 'registry' | 'database' | 'migration' | 'recovery' = 'registry';
  try {
    const registry = composeNamespaces(composition);
    stage = 'database';
    let coveredPermitWait: number | undefined;
    const acquire =
      publicationGate &&
      writerPermit(
        publicationGate,
        (ms) => {
          if (coveredPermitWait !== undefined) coveredPermitWait += ms;
          send({ type: 'writer_wait', ms });
        },
        () => send({ type: 'gate_timeout' }),
      );
    const traceRebuild =
      composition === 'development' &&
      conversationFixture === true &&
      tracePrefixRebuild === true;
    const rebuildReconcileHold = 'fixture-prefix-rebuild-reconcile';
    let armRebuildReconcileHold = false;
    let holdRebuildReconcile = false;
    let awaitingSettlement = false;
    let tagged: RebuildWrite | undefined;
    const monotonicMs = () => Number(process.hrtime.bigint()) / 1_000_000;
    const beforeWrite = traceRebuild
      ? () => {
          const release = acquire?.();
          const acquired = monotonicMs();
          const tag = tagged;
          tagged = undefined;
          return () => {
            release?.();
            const released = monotonicMs();
            if (tag) {
              const terminal =
                tag.phase === 'publish' && tag.nextPhase === null;
              const head = terminal
                ? database?.read(readLogHead).head
                : undefined;
              if (terminal) {
                awaitingSettlement = true;
                // Do not block the separate dirty-ref reconcile from editing
                // the witness. Hold only after a committed, qualified handoff.
                if (
                  armRebuildReconcileHold &&
                  database?.read((db) => {
                    const handoff = readViewHandoff(
                      db,
                      currentConversationPublication,
                    );
                    return (
                      handoff?.state === 'pending' &&
                      handoff.publication === 'p-' + head
                    );
                  })
                ) {
                  armRebuildReconcileHold = false;
                  holdRebuildReconcile = true;
                }
              }
              send({
                type: 'rebuild_trace',
                trace: {
                  kind: 'hold',
                  tag,
                  acquired,
                  released,
                  ...(head !== undefined && { head }),
                },
              });
            }
            if (awaitingSettlement && database) {
              const head = database.read((db) =>
                viewSettled(db, viewOwner) ? readLogHead(db).head : undefined,
              );
              if (head !== undefined) {
                awaitingSettlement = false;
                send({
                  type: 'rebuild_trace',
                  trace: { kind: 'settled', head, acquired, released },
                });
              }
            }
          };
        }
      : acquire;
    const db = (database = new ApplicationDatabase(filename, Date.now, {
      ...(beforeWrite && { beforeWrite }),
      ...(composition === 'development' &&
        conversationFixture && { fixtureRawWrite: true }),
    }));
    stage = 'migration';
    db.migrate();
    const coverage = db.readCommitted(browseCoverage);
    if (coverage?.through === 0 && !coverage.certification && !coverage.pending)
      db.transaction(certifyBrowseRouting);
    stage = 'recovery';
    if (scratch && composition === 'development') registerScratch(db);
    db.changeLog.subscribe(() => send({ type: 'head' }));
    const metadata = new SecretMetadata(db, memorySecretBoot);
    registerSourceChanges(db);
    const aiFixture = jobFixture === 'seed-ai' || jobFixture === 'resume-ai';
    const fixtureClock =
      composition === 'development' &&
      ((enableFixtureClock && (conversationFixture || aiFixture)) ||
        reconciliationFixtureStart !== undefined)
        ? conversationFixtureClock(reconciliationFixtureStart)
        : undefined;
    const jobs = composeJobs(
      db,
      (event) => send({ type: 'job_event', event }),
      jobFixture,
      {
        ...(fixtureClock && { clock: fixtureClock.clock }),
        ...(composition === 'development' &&
          jobInventoryFixture && {
            reportRegistrations: true,
          }),
      },
      receiptRetentionMs,
      (tx, limit) => metadata.pruneRetiredBoots(tx, limit),
    );
    const jobFixtures = jobFixture
      ? await import('./job-fixture.js')
      : undefined;
    if (
      jobFixture === 'seed-pending' ||
      jobFixture === 'seed-running' ||
      jobFixture === 'resume'
    )
      jobFixtures!.registerJobFixture(db, jobs, jobFixture);
    const aiPort = new AiWorkerPort(send);
    let policyJudgments: AttentionJudgments | undefined;
    const generatedTasks = [
      'conversation-properties',
      'conversation-summary',
    ] as const;
    const modelTasks = [
      outcomeEvidenceTask,
      asksRecipe.routingKey,
      ...generatedTasks,
    ] as const;
    type ModelTask = (typeof modelTasks)[number];
    const readConfigured = (reader: ReadDatabase) =>
      new Set(modelTasks.filter((task) => modelConfigured(reader, task)));
    // AiWriter reports readiness during boot too. Compare against the stored
    // routes so ordinary Jobs recovery can keep any pending seed cursor.
    let configured = db.readCommitted(readConfigured);
    const configuring = new WeakMap<DatabaseTransaction, Set<ModelTask>>();
    const canSchedule = (tx: DatabaseTransaction, task: ModelTask) =>
      (configuring.get(tx) ?? configured).has(task);
    const selectRoute = (
      db: ReadDatabase,
      job: JobContext['job'],
      task: ModelTask,
    ) => {
      const revision = selectRevision(db, job, task).revision;
      return (
        revision && {
          profileId: revision.profileId,
          profileRevision: revision.revisionNumber,
        }
      );
    };
    const readiness = (tx: DatabaseTransaction) => {
      policyJudgments?.routeChanged(tx);
      const next = readConfigured(tx.db);
      configuring.set(tx, next);
      const added = (task: ModelTask) =>
        next.has(task) && !configured.has(task);
      if (added(outcomeEvidenceTask)) lifecycle.seed(tx, true);
      if (added(asksRecipe.routingKey)) asks.seed(tx, true);
      if (generatedTasks.some(added)) formation.seedGenerated(tx);
      db.afterCommit(tx, () => {
        configured = next;
      });
    };
    const dispatch = new AiDispatchWriter(
      db,
      jobs,
      readiness,
      fixtureClock?.clock.now,
      () =>
        send({
          type: 'job_event',
          event: {
            event: 'worker',
            type: 'ai.inference',
            outcome: 'team-session-wait',
          },
        }),
    );
    const calls = new AiJobs(
      db,
      jobs,
      aiPort.call,
      dispatch,
      readiness,
      (event) => send({ type: 'job_event', event }),
    );
    let conversations: Conversations | undefined;
    let attention: Attention | undefined;
    let personalTopics: Topics | undefined;
    const vectorWork = composeEmbeddings(
      db,
      jobs,
      calls,
      dirname(filename),
      (outcome) =>
        send({
          type: 'job_event',
          event: { event: 'worker', type: 'embedding-system', outcome },
        }),
      downloadLocalModel === true ? globalThis.fetch : undefined,
      (tx, ref) => {
        if (!ref) conversations?.grouping?.seed(tx);
        else if (ref.kind === 'unit' && !ref.id.startsWith('topics-row:'))
          conversations?.grouping?.vectorChanged(tx, ref.id);
        personalTopics?.vectorPublished(tx, ref);
      },
    );
    const { embeddings } = vectorWork;
    const properties = new Properties(db, jobs, {
      onMaterialLost: (tx, refs, deletion) => {
        conversations?.ruleMaterialLost(tx, refs);
        attention?.materialLost(tx, refs, deletion);
        policyJudgments?.materialLost(tx, refs);
      },
      onMaterialChanged: (tx, ref) => {
        if (!ref.startsWith('source-account:'))
          personalTopics?.materialChanged(tx, ref);
        policyJudgments?.materialChanged(tx, ref);
        if (ref.startsWith('participant-view:'))
          conversations?.groupingMaterialChanged(tx, ref);
        const split = ref.indexOf(':');
        embeddings.materialChanged(
          tx,
          ref.slice(0, split),
          ref.slice(split + 1),
        );
      },
    });
    if (jobFixture === 'seed-properties' || jobFixture === 'resume-properties')
      jobFixtures!.registerPropertyFixture(jobs, properties, jobFixture);
    const config = new ConfigurationStore(db, registry);
    const shutdown = new AbortController();
    const records = new CommonRecords(db, properties, jobs);
    const invalidateProfile = profileInvalidation(db);
    records.onProjectionChange((tx, change) => {
      if (
        change.kind === 'place-access' ||
        change.kind === 'account-access' ||
        (change.kind === 'place' && change.change === 'deleted') ||
        (change.kind === 'evidence' &&
          [
            'participant-vip',
            'participant-manager',
            'participant-manager-field',
          ].includes(change.fact.factKey))
      )
        invalidateProfile(tx);
    });
    const participants = new Participants(db, properties, jobs, records);
    const referencePermission: ReferenceLookup = (
      tx,
      sourceId,
      viewer,
      target,
    ) =>
      target.kind === 'account'
        ? participants.captureAccountReference(tx, sourceId, viewer, target.id)
        : undefined;
    const formation = (conversations = new Conversations(
      db,
      jobs,
      records,
      properties,
      config,
      (snapshot, author, viewer) =>
        participants.visibleAuthor(snapshot, author, viewer),
      Date.now,
      {
        teamSplitPending,
        identityAuthors: (snapshot, author, viewer) =>
          participants.visibleIdentityAuthor(snapshot, author, viewer),
        judge: async (
          ctx,
          input,
          schema,
          guards,
          payload,
          validate,
          recipe,
          onTeamSplitStopped,
        ) => {
          const result = await calls.generateStructured(
            ctx,
            'grouping-judge',
            input,
            schema,
            { ...guards, ...(onTeamSplitStopped && { onTeamSplitStopped }) },
            payload,
            validate,
            undefined,
            recipe,
          );
          return result.kind !== 'result'
            ? result
            : {
                ...result,
                provenance: {
                  ...result.provenance,
                  provider:
                    'provider' in result.provenance
                      ? result.provenance.provider
                      : ('protocol' in result.provenance
                          ? result.provenance.protocol
                          : result.provenance.runtime)!,
                },
              };
        },
        vectors: {
          changed: (tx, id, action) =>
            embeddings.changed(tx, { kind: 'unit', id }, action),
          near: (db, id, others, min) =>
            embeddings.servingUnitsNear(db, id, others, min),
          compare: (db, a, b) => {
            const value = embeddings.compareServingUnits(db, a, b);
            if (value.status !== 'ready') return value;
            return {
              ...value,
              support: value.support.map((s) => ({
                materialRef: s.kind + ':' + s.id,
                observedVersion: s.version,
                accessEpoch: s.accessEpoch,
              })),
            };
          },
        },
      },
      {
        priority: () => jobs.tuning.minBasePriority,
        modelConfigured: canSchedule,
        selectRoute,
        referencePermission,
        onSkip: (task, counts) =>
          send({
            type: 'job_event',
            event: {
              event: 'worker',
              type: task,
              outcome: 'skipped-no-usable-normalized-excerpts',
              counts,
            },
          }),
        async generate(job, task, prompt, schema, guards, payload) {
          const result = await calls.generateStructured(
            job,
            task,
            prompt,
            schema,
            guards,
            payload,
            undefined,
            conversationOutputBudget,
          );
          if (result.kind !== 'result') return result;
          const route = result.provenance;
          const provider =
            'provider' in route
              ? route.provider
              : 'protocol' in route
                ? route.protocol
                : undefined;
          if (!provider)
            throw new Error('Language provider provenance required');
          return {
            ...result,
            provenance: {
              task,
              provider,
              model: route.model,
              profileId: route.profileId,
              profileRevision: route.revisionNumber,
            },
          };
        },
      },
      traceRebuild
        ? (tag, commit) => {
            send({ type: 'rebuild_trace', trace: { kind: 'tag', tag } });
            tagged = tag;
            try {
              commit();
            } finally {
              tagged = undefined;
            }
          }
        : undefined,
    ));
    const lifecycle = new Lifecycle(db, properties, jobs, config, records, {
      now: fixtureClock?.clock.now ?? Date.now,
      priority: () => jobs.tuning.minBasePriority,
      author: (snapshot, author, viewer) =>
        participants.visibleIdentityAuthor(snapshot, author, viewer),
      generatedOutcome: true,
      propertiesOutstanding: (tx, address) =>
        formation.hasGeneratedPropertiesObligation(tx, address),
      selectRoute: (db, job) => selectRoute(db, job, outcomeEvidenceTask),
      modelConfigured: (tx) => canSchedule(tx, outcomeEvidenceTask),
      prepareProjection: (tx, viewer) =>
        formation.prepareProjection(tx, viewer),
      reconsider: (tx, messageId) => {
        const component = componentOf(tx.db, messageId);
        if (component)
          formation.reconsiderAfterOutcome(tx, component, [messageId]);
      },
      onActivitiesChanged: (tx, address) =>
        policyJudgments?.inputsChanged(tx, address),
      onRecovery: (outcome, durationMs) =>
        send({
          type: 'job_event',
          event: {
            event: 'worker',
            type: 'lifecycle.original',
            outcome,
            durationMs,
          },
        }),
      fetchOriginal: (target, stillNeeded, work) =>
        connector
          ? connector.fetchExactOriginal(target, stillNeeded, work)
          : Promise.resolve({ status: 'retryable' }),
      async generate(job, prompt, schema, guards, payload, validate) {
        const result = await calls.generateStructured(
          job,
          outcomeEvidenceTask,
          prompt,
          schema,
          guards,
          payload,
          validate,
          lifecycleDefaults.outputTokens,
        );
        if (result.kind !== 'result') return result;
        const route = result.provenance;
        const provider =
          'provider' in route
            ? route.provider
            : 'protocol' in route
              ? route.protocol
              : undefined;
        if (!provider) throw new Error('Language provider provenance required');
        return {
          ...result,
          provenance: {
            task: outcomeEvidenceTask,
            provider,
            model: route.model,
            profileId: route.profileId,
            profileRevision: route.revisionNumber,
          },
        };
      },
    });
    const asks = (attention = new Attention(db, properties, jobs, {
      referencePermission,
      retireReplyRetry: (tx, key, jobId) =>
        dispatch.runtime.retries.retireCarrier(tx, key, jobId),
      exhaustReplyRetry: (tx, key, job) =>
        dispatch.runtime.retries.executionExhausted(tx, key, job),
      stoppedReplyRetry: (snapshot, key, jobId) =>
        dispatch.runtime.retries.stoppedCarrier(snapshot, key, jobId),
      interruptedReply: (snapshot, key, jobId, trigger) =>
        dispatch.runtime.retries.ownsInterruptedCarrier(
          snapshot,
          key,
          jobId,
          trigger,
        ),
      selectRoute(snapshot) {
        const state = aiSnapshot(snapshot);
        const selected = state.routes.find(
          ({ task }) => task === asksRecipe.routingKey,
        );
        const revision = state.revisions.find(
          ({ profileId }) => profileId === selected?.profileId,
        );
        return (
          revision && {
            profileId: revision.profileId,
            profileRevision: revision.revisionNumber,
          }
        );
      },
      now: fixtureClock?.clock.now ?? Date.now,
      modelConfigured: (tx) => canSchedule(tx, asksRecipe.routingKey),
      prepareProjection: (tx, viewer) =>
        formation.prepareProjection(tx, viewer),
      author: (snapshot, account, viewer) =>
        participants.visibleAuthor(snapshot, account, viewer),
      profile: (snapshot, binding) =>
        participants.askProfile(snapshot, binding.sourceId, binding.viewer),
      onOutcome: (outcome, durationMs) =>
        send({
          type: 'job_event',
          event: {
            event: 'worker',
            type: 'attention.asks',
            outcome,
            ...(durationMs === undefined ? {} : { durationMs }),
          },
        }),
      async generate(job, prompt, schema, guards, payload, validate) {
        const result = await calls.generateStructured(
          job,
          asksRecipe.routingKey,
          prompt,
          schema,
          guards,
          payload,
          validate,
          asksTiming.outputTokens,
          job.job.key.startsWith('attention.asks.check:')
            ? 'ask-reply'
            : 'ask-generation',
        );
        if (result.kind !== 'result') return result;
        const route = result.provenance;
        const provider =
          'provider' in route
            ? route.provider
            : 'protocol' in route
              ? route.protocol
              : undefined;
        if (!provider) throw new Error('Language provider provenance required');
        return {
          ...result,
          provenance: {
            task:
              provider === 'claude-team' &&
              job.job.key.startsWith('attention.asks.check:')
                ? 'asks-reply-check'
                : asksRecipe.task,
            provider,
            model: route.model,
            profileId: route.profileId,
            profileRevision: route.revisionNumber,
          },
        };
      },
    }));
    dispatch.runtime.retries.rebindReply = (tx, key, jobId) =>
      asks.rebindInterruptedReply(tx, key, jobId);
    dispatch.runtime.retries.transferReply = (tx, key, oldJobId, newJobId) =>
      asks.transferReplyCarrier(tx, key, oldJobId, newJobId);
    dispatch.runtime.retries.releaseReply = (tx, key, jobId) =>
      asks.releaseInterruptedReply(tx, key, jobId);
    const topics = (personalTopics = new Topics(db, properties, jobs, {
      embeddings,
      viewer: 'local',
      onMembershipChanged: (tx, address) =>
        policyJudgments?.inputsChanged(tx, address),
      now: fixtureClock?.clock.now ?? Date.now,
      person: (snapshot, id) => participants.visiblePerson(snapshot, id),
      author: (snapshot, author, viewer) =>
        participants.visibleAuthor(snapshot, author, viewer),
      scope: (tx, address, viewer, intent) =>
        formation.currentScope(tx, address, viewer, intent),
      prepare: (tx, viewer) => formation.prepareProjection(tx, viewer),
      async generate(job, prompt, schema, guards, payload, validate) {
        const result = await calls.generateStructured(
          job,
          'topic-assignment',
          prompt,
          schema,
          guards,
          payload,
          validate,
          assignmentTuning.outputTokens,
        );
        if (result.kind !== 'result') return result;
        const route = result.provenance;
        const provider =
          'provider' in route
            ? route.provider
            : 'protocol' in route
              ? route.protocol
              : undefined;
        if (!provider) throw new Error('Language provider provenance required');
        return {
          ...result,
          provenance: {
            task: 'topic-assignment',
            provider,
            model: route.model,
            profileId: route.profileId,
            profileRevision: route.revisionNumber,
          },
        };
      },
    }));
    const judgments = (policyJudgments = new AttentionJudgments(
      db,
      properties,
      jobs,
      asks,
      {
        referencePermission,
        now: fixtureClock?.clock.now ?? Date.now,
        onOutcome: (outcome, durationMs) =>
          send({
            type: 'job_event',
            event: {
              event: 'worker',
              type: 'attention.judge',
              outcome,
              ...(durationMs === undefined ? {} : { durationMs }),
            },
          }),
        prepare: (tx, viewer) => formation.prepareProjection(tx, viewer),
        prepareAction: (tx, viewer) => formation.prepareActionScope(tx, viewer),
        author: (snapshot, author, viewer) =>
          participants.visibleAuthor(snapshot, author, viewer),
        profile: (snapshot, binding) =>
          participants.attentionProfile(
            snapshot,
            binding.sourceId,
            binding.viewer,
          ),
        upstreamSlots: [
          'outcomeStatus',
          'lifecycleState',
          'lastQualifyingActivityAt',
          'fidelity',
          'title',
          'state',
          'mover',
          'outcome',
          'progress',
          'summary',
        ],
        placeRows: (snapshot, binding, identifier, page) =>
          formation.rowsForPlace(
            snapshot,
            binding.viewer,
            { sourceId: binding.sourceId, identifier },
            page,
          ),
        authorRows: (snapshot, binding, identifier, page) =>
          formation.rowsForAuthor(
            snapshot,
            binding.viewer,
            { sourceId: binding.sourceId, identifier },
            page,
          ),
        activityRows: activityRowsForActor,
        topics: (tx, _binding, address) => topics.attentionInputs(tx, address),
        requester: (snapshot, id) => participants.visiblePerson(snapshot, id),
        activities(tx, binding, address) {
          const values = [];
          const support = [];
          for (const [id, event] of lifecycle.visibleActivities(
            tx,
            binding,
            address,
          )) {
            const actor =
              event.actor &&
              participants.visibleAuthor(tx.db, event.actor, binding.viewer);
            values.push({
              id,
              addedViewer: event.addedViewer,
              actor: actor
                ? {
                    id: actor.id,
                    kind: contributorKind(actor.kind),
                    own: event.actor?.identifier === binding.viewer,
                  }
                : null,
            });
            support.push(...event.support);
            for (const ref of actor?.material ?? [])
              support.push(properties.captureLastKnownMaterial(tx, ref));
          }
          return { values, support };
        },
        async generate(job, prompt, schema, guards, payload, validate) {
          const result = await calls.generateStructured(
            job,
            attentionRulesRecipe.routingKey,
            prompt,
            schema,
            guards,
            payload,
            validate,
            judgmentTiming.outputTokens,
            'unstructured-rules',
          );
          if (result.kind !== 'result') return result;
          const route = result.provenance;
          const provider =
            'provider' in route
              ? route.provider
              : 'protocol' in route
                ? route.protocol
                : undefined;
          if (!provider)
            throw new Error('Language provider provenance required');
          return {
            ...result,
            provenance: {
              provider,
              profileId: route.profileId,
              profileRevision: route.revisionNumber,
              model: route.model,
            },
          };
        },
      },
    ));
    dispatch.runtime.retries.rebindProducer = (tx, row) => {
      const { jobKey, address, source, viewer, ownerProof } = row;
      const binding = currentConversationBinding(tx.db);
      if (!binding || binding.viewer !== viewer || binding.sourceId !== source)
        return;
      if (address)
        return (
          asks.rebindInterruptedGeneration(tx, address, jobKey) ??
          judgments.rebindInterrupted(tx, address, jobKey) ??
          topics.rebindInterrupted(tx, address, jobKey) ??
          lifecycle.rebindInterrupted(tx, address, jobKey) ??
          formation.rebindInterruptedGenerated(tx, {
            jobKey,
            address,
            viewer,
            source,
          })
        );
      if (
        !ownerProof?.length ||
        !properties.materialSnapshotAccessible(tx.db, ownerProof, {
          lastKnown: true,
        })
      )
        return;
      return (
        formation.grouping?.rebindInterrupted(tx, jobKey) ??
        embeddings.rebindInterrupted(tx, jobKey)
      );
    };
    formation.observeProjection({
      admitNewMessages: (tx, ids, reshaped) =>
        lifecycle.admitNewMessages(tx, ids, reshaped),
      reconcile(tx, changes) {
        lifecycle.reconcile(tx, changes);
        asks.reconcile(tx, changes);
      },
      project: (tx, address) => lifecycle.project(tx, address),
      projectAsks: (tx, address) => asks.project(tx, address),
      seed(tx) {
        lifecycle.seed(tx);
        asks.projectionReady(tx);
      },
      wakeSource(tx, sourceId) {
        lifecycle.wakeSource(tx, sourceId);
        asks.wakeSource(tx, sourceId);
      },
    });
    records.onProjectionChange((tx, change) => {
      if (change.kind === 'message' && change.change === 'new')
        judgments.actions.acceptMessage(tx, change.id);
      if (change.kind === 'history-finished') {
        asks.historyFinished(tx);
        judgments.historyFinished(tx);
      }
      if (
        change.kind !== 'evidence' ||
        (change.fact.factKey !== 'participant-manager' &&
          change.fact.factKey !== 'participant-manager-field')
      )
        return;
      const binding = readSlackSource(tx.db);
      if (
        binding?.status === 'connected' &&
        change.fact.subject.sourceId === binding.id &&
        change.fact.subject.identifier === binding.identity.slackUserId
      ) {
        const viewer = binding.identity.slackUserId;
        asks.profileChanged(tx, viewer);
        const manager = participants.askProfile(
          tx.db,
          binding.id,
          viewer,
        ).managerAccount;
        const previous = change.previousFact?.assertion;
        const previousManager =
          previous?.state === 'asserted' &&
          previous.value.kind === 'slack-manager'
            ? previous.value.manager
            : null;
        for (const identifier of [previousManager, manager]) {
          if (!identifier) continue;
          for (const address of formation.rowsForAuthor(tx.db, viewer, {
            sourceId: binding.id,
            identifier,
          }))
            judgments.inputsChanged(tx, address);
        }
      }
    });
    formation.observeProjection(topics);
    formation.observeProjection(judgments);
    properties.onValueChanged(
      'participant',
      'relationship',
      (tx, { itemId }) => {
        const source = readSlackSource(tx.db);
        if (source?.status !== 'connected') return;
        for (const ref of participants.relationshipAccounts(tx.db, itemId))
          if (ref.sourceId === source.id)
            judgments.profileScopeChanged(
              tx,
              { sourceId: source.id, viewer: source.identity.slackUserId },
              'author',
              ref.identifier,
            );
        judgments.materialChanged(tx, 'participant-view:' + itemId);
      },
    );

    for (const name of [
      'outcomeStatus',
      'lifecycleState',
      'lastQualifyingActivityAt',
      'fidelity',
      'state',
      'mover',
      'outcome',
      'progress',
    ])
      properties.onValueChanged('conversation', name, (tx, { itemId }) => {
        if (itemId.startsWith('r-'))
          judgments.inputsChanged(tx, itemId.slice(2));
      });
    records.onProjectionChange((tx, change) =>
      topics.recordsChanged(tx, change),
    );
    const grouping = formation.grouping!;
    topics.vectors!.register({
      kind: 'unit',
      changes: {
        upsert: 'conversation-unit.upsert',
        remove: 'conversation-unit.remove',
      },
      page: (db, position, cursor, limit) => {
        const page = grouping.embeddingPage(db, position, cursor, limit);
        return {
          ...page,
          inputs: page.inputs.map((input) => ({
            kind: 'unit' as const,
            ...input,
          })),
        };
      },
      versionAt: (db, id, position) =>
        grouping.embeddingVersionAt(db, id, position),
      read: (db, id) => {
        const input = grouping.embeddingInput(db, id);
        if (input.status !== 'permitted') return input;
        return {
          status: 'permitted',
          version: input.version,
          support: input.support.map((m) => {
            const split = m.materialRef.indexOf(':');
            return {
              kind: m.materialRef.slice(0, split),
              id: m.materialRef.slice(split + 1),
              version: m.observedVersion,
              accessEpoch: m.accessEpoch,
            };
          }),
          fields: {
            kind: 'unit',
            fidelity: 'full',
            places: input.side.places,
            messages: input.side.messages.map((m) => ({ text: m.text })),
          },
        };
      },
    });
    participants.onVisibleAuthorsChanged((tx, refs) => {
      invalidateProfile(tx);
      formation.authorsChanged(tx, refs);
      topics.peopleChanged(tx);
      const binding = readSlackSource(tx.db);
      if (binding?.status !== 'connected') return;
      const viewer = binding.identity.slackUserId;
      const profile = participants.askProfile(tx.db, binding.id, viewer);
      if (
        refs.some(
          ({ sourceId, identifier }) =>
            sourceId === binding.id &&
            (identifier === viewer || identifier === profile.managerAccount),
        )
      )
        asks.profileChanged(tx, viewer);
    });
    const viewWriter = attachConversationViews(db, jobs, formation, records, {
      participants,
      topics,
      ...(traceRebuild && {
        holdReconcile: () =>
          holdRebuildReconcile ? rebuildReconcileHold : undefined,
      }),
    });
    formation.initialize();
    registerDeadAudit(
      db,
      jobs,
      (tx) => formation.resumeProjection(tx),
      (event) => send({ type: 'job_event', event }),
    );
    const session =
      slackHistoryPort &&
      new SlackSession(
        db,
        (snapshot, record) =>
          metadata.readableSlot(
            metadata.privateBinding(snapshot, record.refs[0]),
          ),
        workerSlackHistory(slackHistoryPort),
        Date.now,
        (event) => send({ type: 'slack_history_event', event }),
        (tx) => {
          invalidateProfile(tx);
          participants.bindingChanged(tx, false);
          const source = readSlackSource(tx.db);
          if (source) conversations.bindingChanged(tx, source.id);
        },
      );
    const emoji =
      session &&
      new SlackEmojiJob(
        session,
        jobs,
        composition === 'development' && slackHistoryPort && slackPictureFixture
          ? workerPictureFixture(slackHistoryPort)
          : undefined,
      );
    const fixture =
      directoryFixture && composition === 'development'
        ? (
            await import('./participant-fixture.js')
          ).syntheticParticipantDirectory()
        : undefined;
    const directory =
      session &&
      new SlackDirectory(
        session,
        jobs,
        records,
        (db) => {
          const value = config.get(db, 'slack', 'managerFieldLabel')?.value;
          return typeof value === 'string' ? value : null;
        },
        fixture?.vip,
        fixture?.interval,
      );
    const history =
      session &&
      new SlackBackfill(
        session,
        jobs,
        records,
        (db) => {
          const value = config.get(db, 'slack', 'backfillDays')?.value;
          return value === undefined ? 30 : backfillDays.parse(value);
        },
        slackHistoryTestSpeed,
        directory,
      );
    const intake =
      slackLive &&
      history &&
      new SlackIntake(
        history.session,
        jobs,
        history.records,
        (snapshot, record) => {
          const user = metadata.readableSlot(
            metadata.privateBinding(snapshot, record.refs[0]),
          );
          const app = metadata.readableSlot(
            metadata.privateBinding(snapshot, record.refs[1]),
          );
          return user && app ? liveBindingKey([user, app]) : null;
        },
        undefined,
        slackLive.overlap,
      );
    if (intake && history) {
      intake.onSocketOpened = (tx, reconnect) => {
        if (reconnect) emoji?.configure(tx, 'reconnect');
      };
      intake.onPermissionLost = (tx, sourceId) => {
        invalidateProfile(tx);
        conversations.bindingChanged(tx, sourceId);
      };
      history.session.onCredentialIssue = (tx, record, issue) =>
        intake.credentialIssue(tx, record, issue);
      history.initialDiscovery = (tx, record) =>
        intake.recovery.initial(tx, record);
      db.transaction((tx) => intake.boot(tx));
    }
    const connector = history
      ? new SlackConnector(history, shutdown.signal)
      : undefined;
    const bindingChange = (
      tx: DatabaseTransaction,
      visible: boolean,
      restart: boolean,
      replaced = false,
    ) => {
      invalidateProfile(tx);
      viewWriter.sourceChanged(tx);
      participants.bindingChanged(tx, visible);
      const source = readSlackSource(tx.db);
      if (source) conversations.bindingChanged(tx, source.id, replaced);
      if (visible && directory) directory.configure(tx, restart);
    };
    const reconciliation =
      intake &&
      new SlackReconciliation(
        intake,
        jobs,
        listImportantPlaceIds,
        reconciliationFixtureStart === undefined
          ? undefined
          : fixtureClock?.logicalNow,
      );
    if (reconciliation)
      db.transaction((tx) => reconciliation.request(tx, true));
    const sources = new SourceWriter(
      db,
      metadata,
      history && ((tx, record) => history.seed(tx, record)),
      intake &&
        ((tx, record, kind) => {
          intake.changed(tx, record, kind);
          reconciliation?.changed(tx, record, kind);
        }),
      bindingChange,
      reconciliation || undefined,
      (tx, trigger) => emoji?.configure(tx, trigger),
    );
    const profile = new ProfileWriter(
      db,
      metadata.installationReceipts,
      participants,
      topics,
      judgments,
      invalidateProfile,
      (tx, sourceId, viewer, previous) => {
        const current = participants.askProfile(tx.db, sourceId, viewer);
        if (
          previous.manager === current.manager &&
          previous.managerAccount === current.managerAccount
        )
          return;
        for (const identifier of new Set([
          previous.managerAccount,
          current.managerAccount,
        ])) {
          if (!identifier) continue;
          judgments.profileScopeChanged(
            tx,
            { sourceId, viewer },
            'manager-author',
            identifier,
          );
          judgments.profileScopeChanged(
            tx,
            { sourceId, viewer },
            'activity',
            identifier,
          );
        }
        for (const id of new Set([previous.manager, current.manager]))
          if (id)
            judgments.profileScopeChanged(
              tx,
              { sourceId, viewer },
              'requester',
              id,
            );
      },
      (outcome, durationMs) =>
        send({
          type: 'job_event',
          event: {
            event: 'worker',
            type: 'profile.suggestions',
            outcome,
            durationMs,
          },
        }),
    );
    const setup = new SetupWriter(
      db,
      metadata.installationReceipts,
      (snapshot, now) => sources.liveCurrent(snapshot, now),
    );
    properties.seal();
    const ai = new AiWriter(
      db,
      metadata,
      jobs,
      (reader) => embeddings.status(reader),
      readiness,
      dispatch.runtime,
    );
    if (aiFixture)
      (await import('./ai-fixture.js')).registerAiFixture(
        jobs,
        calls,
        jobFixture === 'seed-ai'
          ? ((composition === 'development' ? aiFixtureCount : undefined) ?? 1)
          : 0,
      );
    if (
      composition === 'development' &&
      conversationFixture === 'pause-seed-after-first-place'
    )
      db.transaction((tx) => {
        // Fail the next seed commit after the first durable checkpoint.
        // This connection-local fixture disappears when the writer restarts.
        tx.db.run(sql`CREATE TEMP TRIGGER pause_conversation_seed
          BEFORE UPDATE ON main.conversation_maintenance
          WHEN OLD.seeded = 0 AND OLD.cursor_place <> ''
          BEGIN SELECT RAISE(ABORT, 'synthetic seed pause'); END`);
      });
    if (traceRebuild)
      db.transaction((tx) => {
        // A process-local fixture hold never survives a restart.
        jobs.unblock(tx, rebuildReconcileHold);
        // The offline fixture starts with settled placement, not computed AI
        // properties. Park unrelated model-owner sweeps so the HTTP probe
        // measures rebuild contention, not their separate view invalidations.
        // Leave the observers and the normal view and refresh jobs enabled.
        const auxiliary = (type: string) => sql`(
          ${sql.raw(type)} LIKE 'attention.%' OR
          ${sql.raw(type)} LIKE 'lifecycle.%' OR
          ${sql.raw(type)} LIKE 'topics.%' OR
          ${sql.raw(type)} LIKE 'conversations.grouping.%' OR
          ${sql.raw(type)} LIKE 'conversations.generated-%' OR
          ${sql.raw(type)} LIKE 'embeddings.%'
        )`;
        tx.db.run(sql`UPDATE jobs SET not_before = 4102444800000
          WHERE state = 'pending' AND ${auxiliary('type')}`);
        tx.db
          .run(sql`CREATE TEMP TRIGGER park_auxiliary_insert AFTER INSERT ON main.jobs
          WHEN NEW.state = 'pending' AND ${auxiliary('NEW.type')}
          BEGIN UPDATE jobs SET not_before = 4102444800000 WHERE id = NEW.id; END`);
        tx.db
          .run(sql`CREATE TEMP TRIGGER park_auxiliary_update AFTER UPDATE ON main.jobs
          WHEN NEW.state = 'pending' AND NEW.not_before < 4102444800000 AND ${auxiliary('NEW.type')}
          BEGIN UPDATE jobs SET not_before = 4102444800000 WHERE id = NEW.id; END`);
      });
    jobs.start();
    let closing = false;
    function readConversation(
      id: number,
      operation: Extract<Operation, { op: 'conversation_read' }>,
    ) {
      const start = conversationNow();
      const reservation = new ConversationReservation(operation.reservation);
      try {
        if (!publicationGate) {
          send({ type: 'storage_unavailable', id });
          return;
        }
        if (!closing && reservation.preparing) {
          let projectionMs = 0;
          const prepared = db.transaction((tx) => {
            const began = conversationNow();
            const prepared = formation.prepareInstallationRead(
              tx,
              operation.address,
            );
            projectionMs = conversationNow() - began;
            return prepared;
          });
          const committed = conversationNow();
          if (reservation.preparing) {
            const selectors = operation.selector?.split(',') ?? [];
            const result = db.readCommitted((reader) => {
              const body = formation.sealInstallationRead(
                reader,
                operation.address,
                prepared,
                selectors.includes('generated'),
                selectors.includes('lifecycle'),
                selectors.includes('asks'),
              );
              const row = body.kind === 'row' ? body.row : undefined;
              return {
                body,
                ...formation.readMeasurements(reader, prepared?.viewer),
                checkingStoredAt:
                  row && selectors.includes('asks')
                    ? asks.checkingStoredAt(reader, row.address)
                    : undefined,
                sourceCommitAt: row
                  ? formation.latestSourceCommit(reader, row.visibleMessageIds)
                  : null,
              };
            });
            const sealed = conversationNow();
            const status = result.body.kind === 'not_found' ? 404 : 200;
            const validated =
              status === 200
                ? conversationResponseFor(operation.selector).parse(result.body)
                : validateReply(routes.getConversation, {
                    status,
                    body: result.body,
                  });
            const body = new TextEncoder().encode(JSON.stringify(validated));
            const encoded = conversationNow();
            const handoffStart = reservation.offer(start, operation.last);
            if (handoffStart !== undefined) {
              const offer: Response = {
                type: 'conversation_offer',
                id,
                read: {
                  status,
                  body,
                  timings: {
                    start,
                    transactionMs: committed - start,
                    projectionMs,
                    sealMs: sealed - committed,
                    encodingMs: encoded - sealed,
                    handoffStart,
                    seedMs: result.seedMs,
                    replayBacklogMs: result.replayBacklogMs,
                    ...(result.checkingStoredAt !== undefined && {
                      checkingStoredAt: result.checkingStoredAt,
                    }),
                    sourceCommitAt: result.sourceCommitAt,
                  },
                },
              };
              port!.postMessage(offer, [body.buffer]);
              reservation.wait();
            }
          }
        }
      } catch (error) {
        if (error instanceof WriterGateTimeout) throw error;
        if (!(error instanceof ConversationUnavailable)) {
          send({
            type: isSqliteFailure(error)
              ? 'storage_unavailable'
              : 'internal_error',
            id,
          });
          return;
        }
        // Unsettled projection: no offer; HTTP may request one fresh turn.
      } finally {
        reservation.cancel();
      }
      send({ type: 'result', id, value: null });
    }

    const covered = new CoveredWriter(
      db,
      formation,
      judgments,
      topics,
      profile,
      metadata.installationReceipts,
    );
    function readCovered(
      id: number,
      operation: Extract<Operation, { op: 'covered_read' }>,
    ) {
      const { postedAt, input } = operation;
      // A preceding writer turn cannot be held by this read. Start when this
      // message actually takes the writer, as for conversation details.
      const start = conversationNow();
      const reservation = new ConversationReservation(operation.reservation);
      let action = operation.action;
      let settled = start;
      let sealed: number | undefined;
      let encoded: number | undefined;
      let offered: number | undefined;
      let failed = false;
      let fatal: WriterGateTimeout | undefined;
      coveredPermitWait = 0;
      try {
        if (!publicationGate) {
          failed = true;
        } else if (!closing && reservation.preparing) {
          const outcome = action
            ? covered.resume(input, action)
            : covered.perform(input);
          if (!action && outcome) action = covered.outcomeRef(input, outcome);
          const preparationError = covered.prepare(input, outcome);
          settled = conversationNow();
          if (reservation.preparing) {
            const result = covered.seal(input, outcome, preparationError);
            sealed = conversationNow();
            const read = encodeCoveredReply(input, result.reply, result.gate);
            encoded = conversationNow();
            const handoffStart = reservation.offer(start, operation.last);
            if (handoffStart !== undefined) {
              offered = handoffStart;
              const message: Response = { type: 'covered_offer', id, read };
              port!.postMessage(message, read.body ? [read.body.buffer] : []);
              reservation.wait();
            }
          }
        }
      } catch (error) {
        if (error instanceof WriterGateTimeout) fatal = error;
        failed = !(error instanceof ConversationUnavailable);
      } finally {
        reservation.cancel();
      }
      const permitMs = coveredPermitWait;
      coveredPermitWait = undefined;
      send({
        type: 'result',
        id,
        value: {
          ...(action && { action }),
          ...(failed && { failed: true }),
          timings: {
            start,
            postedAt,
            permitMs,
            settled,
            sealed: sealed ?? settled,
            encoded: encoded ?? sealed ?? settled,
            offered: offered ?? encoded ?? sealed ?? settled,
            released: conversationNow(),
          },
        },
      });
      if (fatal) throw fatal;
    }

    port!.on('message', (request: Request) => {
      if ('callResult' in request) {
        aiPort.resolve(request.callId, request.callResult);
        return;
      }
      if (closing) return;
      if ('close' in request) {
        closing = true;
        vectorWork.stop();
        shutdown.abort();
        void jobs
          .stop()
          .then(() => vectorWork.dispose())
          .then(() => {
            slackHistoryPort?.close();
            db.close();
            port!.close();
          })
          .catch(() => {
            throw new Error('Database worker failed to drain');
          });
        return;
      }
      if ('startEmbeddings' in request) {
        vectorWork.start(ai);
        return;
      }

      const { id, operation } = request;
      if (operation.op === 'covered_read') {
        readCovered(id, operation);
        return;
      }
      if (operation.op === 'conversation_read') {
        // Yield to normal dispatch (including already-ready saves and jobs)
        // rather than draining a read-only queue on the writer.
        setImmediate(() => readConversation(id, operation));
        return;
      }
      try {
        let value: Extract<Response, { type: 'result' }>['value'];
        switch (operation.op) {
          case 'slack_live':
            if (!intake) throw new Error('Slack intake unavailable');
            value = intake.execute(operation.command);
            break;
          case 'slack_test_fault':
            if (
              composition !== 'development' ||
              !intake ||
              slackLive?.testFaults !== true
            )
              throw new Error('Slack fault injection unavailable');
            // Connection-local, fixed triggers; no fixture SQL enters IPC or
            // changes the database from outside its owning writer.
            db.transaction((tx) => {
              switch (operation.fault) {
                case 'intake-commit':
                  tx.db.run(
                    operation.enabled
                      ? sql`CREATE TEMP TRIGGER fail_intake BEFORE INSERT ON main.change_log
                        WHEN NEW.kind = 'conversation.membership.changed' AND EXISTS (
                          SELECT 1 FROM main.slack_event_receipt WHERE event_id='EvCrash'
                        ) BEGIN SELECT RAISE(ABORT, 'synthetic pre-commit failure'); END`
                      : sql`DROP TRIGGER IF EXISTS temp.fail_intake`,
                  );
                  break;
                case 'gap-disposition':
                  tx.db.run(
                    operation.enabled
                      ? sql`CREATE TEMP TRIGGER hold_gap_disposition BEFORE INSERT ON main.slack_event_receipt
                        WHEN NEW.event_id='EvGapStage'
                        BEGIN SELECT RAISE(ABORT, 'synthetic gap disposition pause'); END`
                      : sql`DROP TRIGGER IF EXISTS temp.hold_gap_disposition`,
                  );
                  break;
                case 'locale-receipt':
                  tx.db.run(
                    operation.enabled
                      ? sql`CREATE TEMP TRIGGER fail_locale_receipt BEFORE INSERT ON main.slack_event_receipt
                        WHEN NEW.event_id='EvLocaleFault'
                        BEGIN SELECT RAISE(ABORT, 'synthetic locale receipt failure'); END`
                      : sql`DROP TRIGGER IF EXISTS temp.fail_locale_receipt`,
                  );
                  break;
                case 'locale-pending':
                  tx.db.run(
                    operation.enabled
                      ? sql`CREATE TEMP TRIGGER fail_locale_pending BEFORE DELETE ON main.slack_live_pending_event
                        WHEN OLD.event_id='EvLocaleTerminal'
                        BEGIN SELECT RAISE(ABORT, 'synthetic locale pending removal failure'); END`
                      : sql`DROP TRIGGER IF EXISTS temp.fail_locale_pending`,
                  );
                  break;
                default:
                  throw new Error('Unknown Slack fault');
              }
            });
            value = true;
            break;
          case 'conversation_fixture': {
            if (composition !== 'development' || !conversationFixture)
              throw new Error('Conversation fixture unavailable');
            const command = operation.command;
            if (command.kind === 'address') {
              const source = db.read(readSlackSource);
              value = source
                ? (formation.addressOf(
                    command.messageId,
                    source.identity.slackUserId,
                  ) ?? null)
                : null;
            } else if (command.kind === 'quiet-author-withdrawal') {
              // Synthetic private transition without observers or a public
              // change. The next read must consult the real serving inputs.
              const before = db.changeLog.head();
              db.transaction((tx) => {
                const material = 'source-account:' + command.accountId;
                if (
                  tx.db.run(sql`UPDATE material_state
                  SET accessible=0, access_epoch=access_epoch+1
                  WHERE material_ref=${material} AND accessible=1`).changes !==
                  1
                )
                  throw new Error(
                    'Expected accessible synthetic author material',
                  );
              });
              value = [String(before), String(db.changeLog.head())];
            } else if (command.kind === 'quiet-profile-access') {
              const before = db.changeLog.head();
              db.fixtureWrite((snapshot) => {
                const source = readSlackSource(snapshot);
                if (!source)
                  throw new Error('Access fixture needs a bound source');
                const change =
                  command.target === 'place'
                    ? snapshot.run(sql`UPDATE source_place_access SET visible=${command.visible ? 1 : 0}
                    WHERE source_id=${source.id} AND viewer=${source.identity.slackUserId} AND place=${command.id}`)
                    : snapshot.run(sql`UPDATE source_account_access SET visible=${command.visible ? 1 : 0}
                    WHERE viewer='local' AND account_id=${command.id}`);
                if (change.changes !== 1)
                  throw new Error('Expected one synthetic access row');
              });
              value = [String(before), String(db.changeLog.head())];
            } else if (command.kind === 'rebuild-reconcile') {
              if (!traceRebuild)
                throw new Error('Rebuild reconcile fixture unavailable');
              armRebuildReconcileHold = command.held;
              if (!command.held) {
                holdRebuildReconcile = false;
                db.transaction((tx) => jobs.unblock(tx, rebuildReconcileHold));
              }
              value = null;
            } else if (command.kind === 'grouping-inputs') {
              value = db.transaction((tx) => {
                if (command.historyPage) {
                  if (!traceRebuild)
                    throw new Error('History page fixture unavailable');
                  records.markHistoryPage(tx);
                }
                const source = readSlackSource(tx.db);
                if (!source)
                  throw new Error('Grouping fixture needs a bound source');
                const viewer = source.identity.slackUserId;
                const now = Date.now();
                for (const account of command.accounts ?? [])
                  records.account(tx, account, now);
                for (const access of command.accountAccess ?? [])
                  records.accountAccess(
                    tx,
                    access.id,
                    'local',
                    access.visible,
                    { kind: 'snapshot', sequence: access.sequence },
                  );
                for (const access of command.access ?? [])
                  records.access(tx, access, now);
                for (const place of command.places ?? [])
                  records.place(tx, place, now, viewer);
                const ids = (command.messages ?? []).map(
                  ({ normalizedMarkdown, ...row }) =>
                    records.message(
                      tx,
                      normalizedMarkdown === undefined
                        ? row
                        : {
                            ...row,
                            body: {
                              original: {},
                              normalize: () => ({
                                markdown: normalizedMarkdown,
                                translation: { occurrences: [] },
                                context: {},
                              }),
                            },
                          },
                      now,
                      viewer,
                    ).id,
                );
                for (const item of command.workItems ?? [])
                  records.workItem(tx, item, now);
                for (const activity of command.activities ?? [])
                  records.activity(tx, activity, now, viewer);
                for (const fact of command.evidence ?? [])
                  records.evidence(tx, fact);
                for (const reaction of command.reactions ?? [])
                  records.reaction(
                    tx,
                    reaction.message,
                    reaction.name,
                    reaction.user,
                    reaction.revision,
                    reaction.sequence,
                    reaction.present,
                    now,
                    viewer,
                  );
                return ids;
              });
            } else if (command.kind === 'topic-signals') {
              value = {
                status: 200,
                body: db.transaction((tx) =>
                  topics.topicsFor(tx, command.address, topics.viewer),
                ),
              };
            } else if (command.kind === 'topic-scan') {
              db.transaction((tx) => {
                if (command.history) records.historyFinished(tx);
                else topics.seed(tx);
              });
              value = null;
            } else if (command.kind === 'topic-retry') {
              db.transaction((tx) =>
                jobs.enqueue(tx, {
                  type: 'topics.assign',
                  key: 'topics.assign:' + topics.viewer + ':' + command.address,
                  payload: { viewer: topics.viewer, address: command.address },
                }),
              );
              value = null;
            } else if (command.kind === 'topic-gate') {
              db.transaction((tx) => {
                const source = readSlackSource(tx.db);
                if (!source)
                  throw new Error('Topic fixture needs a bound source');
                tx.db
                  .run(sql`INSERT INTO slack_live_state(source_id,binding,held)
                  VALUES(${source.id},'topics-fixture',${command.held ? 1 : 0})
                  ON CONFLICT(source_id) DO UPDATE SET held=excluded.held`);
                records.setSourceGate(tx, source.id, command.held, null, null);
                const health = {
                  ...source.health,
                  live: command.held
                    ? {
                        status: 'behind' as const,
                        reason: 'Synthetic reconnect',
                      }
                    : { status: 'current' as const, since: Date.now() },
                };
                writeSourceHealth(tx, source.id, health, Date.now(), {
                  resnapshot: true,
                });
              });
              value = null;
            } else if (command.kind === 'topic-binding') {
              // Synthetic authoritative identity transition. Public Slack setup
              // deliberately rejects changing the identity of a locked source.
              db.transaction((tx) => {
                const source = readSlackSource(tx.db);
                if (!source)
                  throw new Error('Topic fixture needs a source binding');
                const now = Date.now();
                writeSlackConnection(
                  tx,
                  source.id,
                  { ...source.identity, slackUserId: command.viewer },
                  now,
                  true,
                );
                writeSourceHealth(tx, source.id, source.health, now, {
                  connectionChanged: true,
                });
                bindingChange(
                  tx,
                  true,
                  true,
                  source.identity.slackUserId !== command.viewer,
                );
              });
              value = null;
            } else if (command.kind === 'after-outcome') {
              db.transaction((tx) =>
                formation.reconsiderAfterOutcome(
                  tx,
                  command.conversationId,
                  command.messages,
                ),
              );
              value = null;
            } else {
              const proof = db.transaction((tx) => [
                [
                  properties.captureMaterial(
                    tx,
                    `source-message:${command.proof}`,
                  ),
                ],
              ]);
              value =
                command.kind === 'merge'
                  ? formation.merge(
                      [command.left, command.right],
                      [
                        {
                          left: command.left,
                          right: command.right,
                          bundles: proof,
                        },
                      ],
                    )
                  : formation.split(
                      command.conversationId,
                      command.messages,
                      proof,
                    );
            }
            break;
          }
          case 'conversation_clock':
            if (!fixtureClock)
              throw new Error('Conversation fixture clock disabled');
            fixtureClock.advance(operation.ms, operation.reconciliationOnly);
            value = null;
            break;
          case 'participant_list':
            value = {
              status: 200,
              body: participants.list(operation.after, operation.limit),
            };
            break;
          case 'participant_detail': {
            const body = participants.detail(operation.id);
            value = body ? { status: 200, body } : errorReply('not_found');
            break;
          }
          case 'participant_mutate':
            value = performParticipantAction(
              db,
              participants,
              operation.action,
              operation.input,
              operation.now,
              metadata.installationReceipts,
            );
            break;
          case 'slack_originals':
            if (!connector) throw new Error('Slack connector unavailable');
            void connector.fetchOriginals(operation.request).then(
              (result) => send({ type: 'result', id, value: result }),
              () => send({ type: 'internal_error', id }),
            );
            return;
          case 'ai_inspect':
            value = dispatch.inspect(operation.request);
            break;
          case 'ai_begin':
            value = dispatch.begin(operation.request);
            break;
          case 'ai_subscription':
            value =
              operation.phase === 'prepare'
                ? ai.subscription.prepare(operation.input)
                : ai.subscription.commit(operation.input);
            break;
          case 'ai_read':
            value = ai.read(operation.read);
            break;
          case 'ai_prepare':
            value = ai.prepare(operation.request);
            break;
          case 'ai_commit':
            value = ai.commit(operation.commit);
            break;
          case 'ai_observe_credential':
            ai.observeCredential(operation.observation);
            value = true;
            break;
          case 'setup_request':
            value = setup.perform(operation.request);
            break;
          case 'slack_state':
            value = sources.state(operation.now);
            break;
          case 'source_lookup':
            value = sources.lookup(operation.action);
            break;
          case 'source_reserve_pair':
            value = metadata.reservePair();
            break;
          case 'source_commit':
            value = sources.commit(operation.write);
            break;
          case 'probe':
            db.probe();
            value = true;
            break;
          case 'list':
            value = config.list(operation.namespace);
            break;
          case 'view_patch': {
            value =
              executeAction(
                db,
                operation.identity,
                Date.now,
                (tx) => {
                  const result = viewWriter.patch(
                    tx,
                    operation.viewId,
                    operation.patch,
                  );
                  return result.kind === 'saved'
                    ? { status: 200, body: result.definition }
                    : errorReply(
                        result.kind === 'missing'
                          ? 'not_found'
                          : 'invalid_request',
                      );
                },
                (reply) => validateReply(routes.patchView, reply),
                metadata.installationReceipts,
                true,
              ) ?? errorReply('idempotency_key_reused');
            break;
          }
          case 'mutate':
            if (
              operation.mutation.input.route !== 'putConfig' &&
              !(scratch && composition === 'development')
            )
              throw new Error('Scratch composition unavailable');
            value = performAction(
              db,
              config,
              operation.mutation,
              metadata.installationReceipts,
              (tx, namespace, key) => {
                if (namespace === 'slack' && key === 'managerFieldLabel')
                  directory?.configure(tx);
                if (namespace === 'lifecycle' && key === 'inactivityMs')
                  lifecycle.retune(tx);
                if (namespace === 'ui' && key === 'timeZone')
                  viewWriter.zoneChanged(tx);
                if (namespace === 'conversations')
                  formation.tuningChanged(tx, key);
              },
            );
            break;
          case 'locate_secret':
            value = metadata.locate(operation.name);
            break;
          case 'prepare_secret':
            value = metadata.prepare(operation.action, operation.needsSlot);
            break;
          case 'activate_secret':
            value = activateSecret(db, metadata, operation.activation);
            break;
          case 'secret_garbage':
            value = metadata.garbage(operation.kind, operation.after);
            break;
          case 'finish_secret_cleanup':
            metadata.finishCleanup(operation.kind, operation.key);
            value = true;
            break;
        }
        send({ type: 'result', id, value });
      } catch (error) {
        if (error instanceof WriterGateTimeout) {
          throw error;
        }
        send({
          type:
            error instanceof ConversationUnavailable || isSqliteFailure(error)
              ? 'storage_unavailable'
              : 'internal_error',
          id,
        });
      }
    });
    send({ type: 'ready' });
  } catch {
    try {
      slackHistoryPort?.close();
      database?.close();
    } finally {
      send({ type: 'startup_failed', stage });
      port!.close();
    }
  }
}

function isSqliteFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code.startsWith('SQLITE_')
  );
}

await start(workerData as DatabaseStartup);
