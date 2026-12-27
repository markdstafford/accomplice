import { referenceAddress, type ReferenceTarget } from '@accomplice/markdown';
import { eq } from 'drizzle-orm';
import {
  applyEdit,
  connectionForEndpoint,
  languageSettingsRow,
  planEdit,
  readinessChange,
  type Edit,
} from '@accomplice/ai';
import {
  Conversations,
  registerConversationTuning,
  type ReferenceLookup,
} from '@accomplice/conversations';
import { Jobs, type Disposition, type JobContext } from '@accomplice/jobs';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  registerSourceChanges,
  sourceMessageBodies,
  sourcePlaces,
  writeSlackConnection,
  writeSourceHealth,
  type MessageVersion,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
  type DatabaseTransaction,
} from '@accomplice/store';
import { vi } from 'vitest';
import { Attention, type AttentionOptions } from './asks/coordinator.js';
import type { RecipeInput } from './asks/recipe.js';
import { AttentionJudgments } from './judgments.js';
import {
  attentionJudgments,
  attentionRefresh,
  attentionUnstructuredResults,
} from './storage/schema.js';
import type { recipeInput } from './policy/unstructured/recipe.js';

const sourceId = 'test-source';
export const viewer = 'U1';
const self = '00000000-0000-4000-8000-000000000001';
const peer = '00000000-0000-4000-8000-000000000002';
const identity = (identifier: string) => ({ sourceId, identifier });
const provenance = {
  task: 'asks',
  provider: 'fake',
  model: 'fake',
  profileId: 'fixture',
  profileRevision: 1,
};
type RulesInput = ReturnType<typeof recipeInput>;
type Occurrences = { kind: string; target: ReferenceTarget }[];

/** Settings as an owner changes them, with a made-up provider that always answers. */
function settings(
  db: ApplicationDatabase,
  changed: (tx: DatabaseTransaction) => void,
) {
  db.changeLog.registerKind('ai.readiness.changed', readinessChange);
  let edits = 0;
  const edit = (value: Edit) =>
    db.transaction((tx) => {
      const id = 'edit-' + ++edits;
      const plan = planEdit(tx.db, value, id, Date.now());
      const checked = plan.checks.map(({ endpoint }) => ({
        endpointId: endpoint.id,
        checkedAt: Date.now(),
        connection: {
          status: 'valid' as const,
          auth: 'not-applicable' as const,
          reason: null,
          checkedAt: Date.now(),
        },
        models: ['fake', 'other'].map((id) => ({
          id,
          type: 'language' as const,
          capabilities: {},
        })),
      }));
      applyEdit(tx, plan, checked, id, Date.now(), () => {});
      changed(tx);
    });
  const connection = (id: string) =>
    db.read((r) => connectionForEndpoint(r, id))!;
  return {
    /** Connect a provider and use one of its models for every check. */
    choose(id: string, model: string) {
      edit({
        kind: 'endpoint',
        id,
        value: {
          name: 'Fixture',
          protocol: 'openai-compatible',
          baseAddress: 'http://127.0.0.1:8000',
          credentialId: null,
          allowInsecureLoopback: true,
        },
      });
      edit({
        kind: 'profile',
        id,
        value: {
          name: 'Fixture',
          kind: 'language',
          model,
          target: { kind: 'remote', connectionId: connection(id).id },
          settings: {},
        },
      });
      edit({
        kind: 'configuration',
        expectedVersion: db.read(languageSettingsRow).version,
        main: id,
        enabled: true,
      });
    },
    disconnect: (id: string) =>
      edit({
        kind: 'disconnect',
        id: connection(id).id,
        expectedVersion: connection(id).version,
      }),
  };
}

export function modelFixture(
  options: {
    ask?: (input: RecipeInput) => unknown | Promise<unknown>;
    rule?: (input: RulesInput) => unknown | Promise<unknown>;
    rules?: boolean;
    /** Null starts without a provider. */
    model?: null;
    referencePermission?: ReferenceLookup;
    replyWait?: (
      job: JobContext,
      input: RecipeInput,
    ) => Disposition | undefined;
    retry?: Pick<AttentionOptions, 'retireReplyRetry' | 'stoppedReplyRetry'>;
  } = {},
) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(100_000);
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  const ai = settings(db, (tx) => judgments?.configured(tx));
  registerSourceChanges(db);
  const jobs = new Jobs(db, {
    clock: {
      now: Date.now,
      timer(ms, fn) {
        const handle = setTimeout(fn, ms);
        return () => clearTimeout(handle);
      },
    },
  });
  const properties = new Properties(db, jobs, {
    onMaterialLost(tx, refs, deletion) {
      attention.materialLost(tx, refs, deletion);
      judgments?.materialLost(tx, refs);
    },
    onMaterialChanged: (tx, ref) => judgments?.materialChanged(tx, ref),
  });
  properties.registerItemKind(
    'participant',
    ({ itemId }) => 'participant:' + itemId,
  );
  const records = new CommonRecords(db, properties, jobs);
  const accountId = '00000000-0000-4000-8000-000000000027';
  const accountProof = 'fixture-account-access:' + accountId;
  // Fake the Participants lookup, but use the real Properties access epoch.
  let accountVisible = false;
  const referencePermission: ReferenceLookup =
    options.referencePermission ??
    ((tx, source, who, target) =>
      accountVisible &&
      source === sourceId &&
      who === viewer &&
      target.kind === 'account' &&
      target.id === accountId
        ? [properties.captureLastKnownMaterial(tx, accountProof)]
        : undefined);
  const registry = new NamespaceRegistry();
  registerConversationTuning(registry);
  const author = (_db: unknown, account: { identifier: string }) => ({
    id: account.identifier === viewer ? self : peer,
    kind: 'person' as const,
    material: [],
  });
  const profile = () => ({
    accounts: [identity(viewer)],
    self,
    manager: null,
    material: [],
  });
  const formation = new Conversations(
    db,
    jobs,
    records,
    properties,
    new ConfigurationStore(db, registry),
    author,
    Date.now,
    undefined,
    {
      priority: () => 0,
      modelConfigured: () => false,
      generate: async () => {
        throw new Error('Unexpected conversation model');
      },
    },
  );
  const asks = vi.fn(async (input: RecipeInput) => {
    if (options.ask) return options.ask(input);
    if (input.triggeringReply)
      return {
        decisions: input.prior
          .filter(({ status }) => status === 'outstanding')
          .map(({ id }) => ({ status: 'kept', askId: id })),
      };
    const before = input.prior[0];
    const intro = before
      ? input.messages.find(({ id }) => id === before.introducingMessageId)
      : input.messages.find(
          ({ own, text }) => !own && text?.startsWith('Request'),
        );
    return {
      outstanding:
        intro && intro.author
          ? [
              {
                kind: 'decision',
                askerId: intro.author,
                introducingMessageId: intro.id,
                supportingMessageIds: intro.text ? [intro.id] : [],
                text: 'Choose the launch date',
                existingAskId: before?.id ?? null,
              },
            ]
          : [],
      handled: [],
    };
  });
  const rules = vi.fn(async (input: RulesInput) =>
    options.rule
      ? options.rule(input)
      : {
          decisions: input.rules.flatMap(({ id, askIds }) =>
            askIds.map((askId) => ({
              ruleId: id,
              askId,
              matched: id === 'question-back',
              messageIds:
                id === 'question-back'
                  ? input.messages
                      .filter(({ text }) => text)
                      .slice(0, 1)
                      .map(({ id }) => id)
                  : [],
            })),
          ),
        },
  );
  const prepare = (
    tx: Parameters<Conversations['prepareProjection']>[0],
    subject: string,
  ) => formation.prepareProjection(tx, subject);
  const attention = new Attention(db, properties, jobs, {
    author,
    profile,
    prepareProjection: prepare,
    referencePermission,
    ...options.retry,
    async generate(job, prompt, schema) {
      const input = JSON.parse(prompt.split('\n').at(-1)!) as RecipeInput;
      const wait = input.triggeringReply && options.replyWait?.(job, input);
      if (wait) return wait;
      return {
        kind: 'result',
        value: schema.parse(await asks(input)),
        provenance,
      };
    },
  });
  const judgments: AttentionJudgments | undefined = options.rules
    ? new AttentionJudgments(db, properties, jobs, attention, {
        author,
        profile,
        prepare,
        now: Date.now,
        placeRows: () => [],
        referencePermission,
        activities: () => ({ values: [], support: [] }),
        topics: () => ({ values: [], material: [], revision: 0 }),
        async generate(_job, prompt, schema) {
          const input = JSON.parse(prompt.split('\n').at(-1)!) as RulesInput;
          return {
            kind: 'result',
            value: schema.parse(await rules(input)),
            provenance,
          };
        },
      })
    : undefined;
  formation.observeProjection({
    admitNewMessages() {},
    reconcile: (tx, changes) => attention.reconcile(tx, changes),
    seed: (tx) => attention.projectionReady(tx),
    project: (tx, address) => attention.project(tx, address),
    wakeSource: (tx, source) => attention.wakeSource(tx, source),
  });
  if (judgments) formation.observeProjection(judgments);
  formation.initialize();
  properties.seal();
  if (options.rules && options.model !== null) ai.choose('fixture', 'fake');
  db.transaction((tx) => {
    writeSlackConnection(
      tx,
      sourceId,
      {
        workspaceId: 'W1',
        workspaceName: 'Synthetic',
        workspaceDomain: 'synthetic',
        slackUserId: viewer,
        slackUserDisplayName: null,
        appId: 'A1',
        grantedScopes: [],
      },
      Date.now(),
      false,
    );
    writeSourceHealth(tx, sourceId, initialHealth(Date.now()), Date.now());
    records.access(
      tx,
      {
        place: identity('C1'),
        viewer,
        visible: true,
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
      Date.now(),
    );
    records.place(
      tx,
      {
        ...identity('C1'),
        type: 'channel',
        link: null,
        name: 'Synthetic',
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
      Date.now(),
      viewer,
    );
    // Formation now publishes Participants eagerly. The fake author lookup
    // names these people, so give their reference targets current fixture proof.
    for (const id of [self, peer]) {
      const material = 'participant:' + id;
      properties.materialAccessGained(tx, [material]);
      properties.materialChanged(tx, material, 1);
    }
    judgments?.seed(tx);
  });
  const version = { kind: 'original', observation: 1 } as const;
  const timestamp = (n: number) => n + '.000001';
  const post = (
    n: number,
    markdown?: string,
    own = false,
    mention = false,
    revision: MessageVersion = version,
  ) =>
    db.transaction(
      (tx) =>
        records.message(
          tx,
          {
            ...identity('C1/' + timestamp(n)),
            place: identity('C1'),
            link: null,
            timestamp: timestamp(n),
            sourceTime: n * 1000,
            parent: n === 1 ? null : identity('C1/' + timestamp(1)),
            sourceVersion: revision,
            author: identity(own ? viewer : 'U2'),
            markup: {
              text:
                'Legacy sentinel ' +
                n +
                (revision.kind === 'edited' ? ' at ' + revision.edited : ''),
              mentions: mention
                ? [{ kind: 'user', identifier: viewer, label: 'Viewer' }]
                : [],
              links: [],
              references: [],
            },
            ...(markdown !== undefined &&
              revision.kind !== 'deleted' && {
                body: {
                  original: {},
                  normalize: () => ({
                    markdown,
                    context: {},
                    translation: { occurrences: [] },
                  }),
                },
              }),
          },
          Date.now(),
          viewer,
        ).id,
    );
  const body = (
    id: string,
    markdown?: string,
    notify = true,
    occurrences: Occurrences = [],
  ) =>
    db.transaction((tx) => {
      if (markdown === undefined)
        tx.db
          .delete(sourceMessageBodies)
          .where(eq(sourceMessageBodies.messageId, id))
          .run();
      else {
        const values = {
          markdown,
          evidence: {
            original: {},
            context: {},
            revision: version,
            translation: { occurrences },
          },
        };
        tx.db
          .insert(sourceMessageBodies)
          .values({ messageId: id, ...values })
          .onConflictDoUpdate({
            target: sourceMessageBodies.messageId,
            set: values,
          })
          .run();
      }
      if (notify) formation.messageBodyChanged(tx, id);
    });
  const linkedPlace = identity('C2');
  const reference = (kind: 'account' | 'place') => {
    if (kind === 'account') {
      const setAccess = (visible: boolean) =>
        db.transaction((tx) => {
          accountVisible = visible;
          if (visible) {
            properties.materialAccessGained(tx, [accountProof]);
            properties.materialChanged(tx, accountProof, 1);
          } else properties.materialAccessLost(tx, [accountProof]);
        });
      setAccess(true);
      return { target: { kind, id: accountId }, setAccess } as const;
    }
    let sequence = 0;
    const setAccess = (visible: boolean) =>
      db.transaction((tx) =>
        records.access(
          tx,
          {
            place: linkedPlace,
            viewer,
            visible,
            sourceVersion: { kind: 'snapshot', sequence: ++sequence },
          },
          Date.now(),
        ),
      );
    setAccess(true);
    const place = db.transaction((tx) =>
      records.place(
        tx,
        {
          ...linkedPlace,
          type: 'channel',
          link: null,
          name: 'Linked channel',
          sourceVersion: { kind: 'snapshot', sequence: 1 },
        },
        Date.now(),
        viewer,
      ),
    );
    return { target: { kind, id: place.id }, setAccess } as const;
  };
  const item = (address: string) => ({
    itemKind: 'conversation',
    itemId: 'r-' + address,
  });
  return {
    db,
    jobs,
    ai,
    body,
    post,
    reference,
    asks,
    rules,
    judgments,
    attention,
    properties,
    formation,
    placeId: () =>
      db.read(
        (db) => db.select({ id: sourcePlaces.id }).from(sourcePlaces).get()!.id,
      ),
    address: (id: string) => formation.addressOf(id, viewer)!,
    slot: (address: string) =>
      db.read((db) => properties.readValue(db, item(address), 'asks')),
    ledger: (address: string) =>
      db.transaction((tx) => attention.project(tx.db, address).asks),
    matrix: () =>
      db.read((db) => db.select().from(attentionUnstructuredResults).get()),
    judged: () => db.read((db) => db.select().from(attentionJudgments).get()),
    route: () => db.read((db) => db.select().from(attentionRefresh).get()),
    advance: (ms = 16_000) => vi.advanceTimersByTimeAsync(ms),
    async stop() {
      const stopping = jobs.stop();
      await vi.advanceTimersByTimeAsync(1);
      await stopping;
      db.close();
      vi.useRealTimers();
    },
  };
}

export function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export const evidenceChanges = [
  'edit',
  'clear body',
  'blank body',
  'delete message',
  'revoke and regain account access',
  'revoke and regain place access',
] as const;

export function lateEvidence(
  f: ReturnType<typeof modelFixture>,
  change: (typeof evidenceChanges)[number],
) {
  const text = 'Evidence from the followup';
  const id = f.post(2, text);
  if (
    change === 'revoke and regain account access' ||
    change === 'revoke and regain place access'
  ) {
    const { target, setAccess } = f.reference(
      change === 'revoke and regain account access' ? 'account' : 'place',
    );
    f.body(
      id,
      `Evidence from [the target](${referenceAddress(target)})`,
      true,
      [{ kind: target.kind, target }],
    );
    return {
      id,
      text: `Evidence from [${target.kind === 'place' ? '#channel' : 'account'}](ac-ref:r1)`,
      revoke: () => setAccess(false),
      regain: () => setAccess(true),
    };
  }
  return {
    id,
    text,
    revoke() {
      switch (change) {
        case 'edit':
          f.post(2, 'Edited followup', false, false, {
            kind: 'edited',
            edited: '4.000001',
          });
          break;
        case 'clear body':
          // Exercise the exact body fence even without an input notification.
          f.body(id, undefined, false);
          break;
        case 'blank body':
          f.body(id, '', false);
          break;
        case 'delete message':
          f.post(2, undefined, false, false, { kind: 'deleted' });
          break;
      }
    },
    regain() {},
  };
}
