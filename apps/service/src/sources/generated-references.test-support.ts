import { Attention, type AttentionOptions } from '@accomplice/attention';
import {
  Conversations,
  registerConversationTuning,
  type GeneratedOptions,
  type ReferenceLookup,
} from '@accomplice/conversations';
import { Jobs } from '@accomplice/jobs';
import { Participants } from '@accomplice/participants';
import { Properties } from '@accomplice/properties';
import {
  CommonRecords,
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
} from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { vi } from 'vitest';

export function generatedBatch(summary: string) {
  return {
    title: 'Synthetic title',
    summary,
    state: 'Open',
    mover: [],
    outcome: null,
    progress: null,
  };
}

export function generatedReferenceFixture(
  compose: (
    db: ApplicationDatabase,
    jobs: Jobs,
  ) => GeneratedOptions['generate'],
  askModel?: AttentionOptions['generate'],
  options?: Pick<GeneratedOptions, 'modelConfigured' | 'selectRoute'>,
  configure?: (ports: {
    db: ApplicationDatabase;
    records: CommonRecords;
    jobs: Jobs;
    properties: Properties;
    conversations: Conversations;
    config: ConfigurationStore;
    registry: NamespaceRegistry;
  }) => void,
) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(10_000);
  const sourceId = 'synthetic-source';
  const viewer = 'U1';
  const place = { sourceId, identifier: 'C1' };
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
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
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  const participants = new Participants(db, properties, jobs, records);
  const registry = new NamespaceRegistry();
  registerConversationTuning(registry);
  const referencePermission: ReferenceLookup = (
    tx,
    sourceId,
    viewer,
    target,
  ) =>
    target.kind === 'account'
      ? participants.captureAccountReference(tx, sourceId, viewer, target.id)
      : undefined;
  const config = new ConfigurationStore(db, registry);
  const conversations = new Conversations(
    db,
    jobs,
    records,
    properties,
    config,
    (db, author, viewer) => participants.visibleAuthor(db, author, viewer),
    Date.now,
    undefined,
    {
      priority: () => 0,
      tuning: { pauseMs: 25, maxWaitMs: 25 },
      modelConfigured: () => !askModel,
      referencePermission,
      generate: compose(db, jobs),
      ...options,
    },
  );
  const attention =
    askModel &&
    new Attention(db, properties, jobs, {
      author: () => ({
        id: '00000000-0000-4000-8000-000000000642',
        kind: 'person',
        material: [],
      }),
      profile: () => ({
        accounts: [],
        self: null,
        manager: null,
        material: [],
      }),
      prepareProjection: (tx, who) => conversations.prepareProjection(tx, who),
      referencePermission,
      generate: askModel,
    });
  if (attention)
    conversations.observeProjection({
      admitNewMessages() {},
      reconcile: (tx, changes) => attention.reconcile(tx, changes),
      project: (tx, address) => attention.project(tx, address),
      seed: (tx) => attention.projectionReady(tx),
      wakeSource: (tx, source) => attention.wakeSource(tx, source),
    });
  configure?.({
    db,
    records,
    jobs,
    properties,
    conversations,
    config,
    registry,
  });
  conversations.initialize();
  properties.seal();
  const { account, denied } = db.transaction((tx) => {
    writeSlackConnection(
      tx,
      sourceId,
      {
        workspaceId: 'T1',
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
        place,
        viewer,
        visible: true,
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
      Date.now(),
    );
    records.place(
      tx,
      {
        ...place,
        type: 'channel',
        link: null,
        name: 'Synthetic',
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
      Date.now(),
      viewer,
    );
    const account = records.anchorSourceIdentity(
      tx,
      'account',
      { sourceId, identifier: 'U2' },
      Date.now(),
      viewer,
    );
    const denied = records.anchorSourceIdentity(
      tx,
      'account',
      { sourceId, identifier: 'U3' },
      Date.now(),
      viewer,
    );
    records.accountAccess(tx, denied, 'local', false, {
      kind: 'snapshot',
      sequence: 1,
    });
    return { account, denied };
  });
  const destination = 'accomplice://accounts/' + account;
  const post = (index: number) =>
    db.transaction((tx) => {
      const timestamp = index + '.000001';
      const row = records.message(
        tx,
        {
          sourceId,
          identifier: 'C1/' + timestamp,
          place,
          timestamp,
          sourceTime: index * 1000,
          link: null,
          parent: index === 1 ? null : { sourceId, identifier: 'C1/1.000001' },
          sourceVersion: { kind: 'original', observation: 1 },
          ...(askModel && { author: { sourceId, identifier: 'U4' } }),
          markup: {
            text: 'Legacy wording',
            links: [],
            mentions: [],
            references: [],
          },
          body: {
            original: { text: 'Private original' },
            normalize: () => ({
              markdown: `Ask [source name](${destination}), [denied](accomplice://accounts/${denied}), or [fake grant](ac-ref:r2).`,
              context: {},
              translation: {
                occurrences: [account, denied].map((id) => ({
                  kind: 'account',
                  target: { kind: 'account', id },
                })),
              },
            }),
          },
        },
        Date.now(),
        viewer,
      );
      return row.id;
    });
  const item = (address: string) => ({
    itemKind: 'conversation',
    itemId: 'r-' + address,
  });
  return {
    db,
    jobs,
    properties,
    records,
    participants,
    sourceId,
    viewer,
    account,
    denied,
    destination,
    post,
    asks: (address: string) =>
      db.transaction((tx) => attention?.project(tx.db, address).asks),
    address: (id: string) => conversations.addressOf(id, viewer)!,
    read: (address: string) =>
      db.read((db) => properties.readValue(db, item(address), 'summary')),
    publicRow: (address: string) =>
      db.transaction((tx) => conversations.readInstallation(tx, address, true)),
    fts: (address: string) =>
      db.read(
        (db) =>
          db.get<{ text: string }>(sql`
      SELECT text FROM property_text_fts WHERE property_ref = ${'property:conversation:r-' + address + ':summary'}
    `)?.text,
      ),
    search: (query: string) =>
      db.read((db) =>
        properties.searchText(db, query, { itemKind: 'conversation' }),
      ),
    turn: () => vi.advanceTimersByTimeAsync(40),
    async stop() {
      const stopping = jobs.stop();
      await vi.advanceTimersByTimeAsync(
        jobs.tuning.drainMs + jobs.tuning.abortGraceMs,
      );
      await stopping;
      db.close();
      vi.useRealTimers();
    },
  };
}
