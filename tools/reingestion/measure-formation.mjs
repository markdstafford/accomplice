// Isolated CommonRecords measurement. No service, Slack, providers, or jobs
// dispatch; the production formation and grouping wake hooks are installed.
import { mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  Conversations,
  registerConversationTuning,
} from '../../packages/conversations/dist/index.js';
import { Jobs } from '../../packages/jobs/dist/index.js';
import { projectModelBody } from '../../packages/markdown/dist/index.js';
import { Properties } from '../../packages/properties/dist/index.js';
import {
  CommonRecords,
  initialHealth,
  registerSourceChanges,
  readModelBodies,
  writeSlackConnection,
  writeSourceHealth,
} from '../../packages/sources/dist/index.js';
import {
  ApplicationDatabase,
  ConfigurationStore,
  NamespaceRegistry,
} from '../../packages/store/dist/index.js';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    order: { type: 'string' },
    messages: { type: 'string' },
  },
});
const count = Number(values.messages);
if (
  positionals.length !== 1 ||
  !['oldest', 'newest'].includes(values.order) ||
  !Number.isSafeInteger(count) ||
  count <= 0
)
  throw new Error(
    'Usage: node tools/reingestion/measure-formation.mjs <new-folder> --order oldest|newest --messages N',
  );
// Exclusive mkdir: never open or write to an existing profile or rehearsal.
const folder = resolve(positionals[0]);
mkdirSync(folder, { mode: 0o700 });
const file = join(folder, 'synthetic.sqlite');
const now = 1_795_000_000_000;
const db = new ApplicationDatabase(file, () => now);
const sourceId = 'synthetic-formation';
const viewer = 'U1';
const place = { sourceId, identifier: 'C1' };
const sourceVersion = { kind: 'snapshot', sequence: 1 };

let report;
try {
  db.migrate();
  registerSourceChanges(db);
  const jobs = new Jobs(db);
  const properties = new Properties(db, jobs);
  const records = new CommonRecords(db, properties, jobs);
  properties.registerItemKind(
    'participant',
    ({ itemId }) => `source-account:${itemId}`,
  );
  const namespaces = new NamespaceRegistry();
  registerConversationTuning(namespaces);
  const conversations = new Conversations(
    db,
    jobs,
    records,
    properties,
    new ConfigurationStore(db, namespaces),
    () => undefined,
    () => now,
    {
      judge: () => {
        throw new Error('Model dispatch is not part of controlled intake');
      },
    },
  );
  conversations.initialize();
  properties.seal();
  db.transaction((tx) => {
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
      now,
      false,
    );
    writeSourceHealth(tx, sourceId, initialHealth(now), now);
    records.access(tx, { place, viewer, visible: true, sourceVersion }, now);
    records.place(
      tx,
      {
        ...place,
        type: 'channel',
        link: null,
        name: 'synthetic',
        sourceVersion,
      },
      now,
      viewer,
    );
  });

  const cpu = process.cpuUsage();
  for (let i = 0; i < count; i++) {
    const offset = values.order === 'newest' ? count - i : i + 1;
    const seconds = 1_790_000_000 + offset * 60;
    const timestamp = seconds + '.000000';
    db.transaction((tx) => {
      if (values.order === 'newest') records.markHistoryPage(tx);
      records.message(
        tx,
        {
          sourceId,
          identifier: timestamp,
          link: null,
          place,
          timestamp,
          sourceTime: seconds * 1000,
          parent: null,
          sourceVersion: { kind: 'original', observation: 1 },
          markup: {
            text: 'synthetic ' + offset,
            mentions: [],
            links: [],
            references: [],
          },
          body: {
            original: {},
            normalize: ({ text }) => ({
              markdown: text ?? '',
              context: {},
              translation: { occurrences: [] },
            }),
          },
        },
        now,
        viewer,
      );
    });
  }
  const { user, system } = process.cpuUsage(cpu);
  report = db.read((reader) => {
    const ids = reader
      .all(
        'SELECT message_id AS id FROM conversation_membership ORDER BY message_id',
      )
      .map(({ id }) => id);
    const seen = new Map();
    const measures = [];
    for (const phase of ['cold', 'warm']) {
      const started = process.cpuUsage();
      const bodies = readModelBodies(reader, ids);
      let misses = 0;
      for (const markdown of bodies.values()) {
        const value = projectModelBody(markdown);
        if (seen.get(markdown) !== value) misses++;
        seen.set(markdown, value);
      }
      const delta = process.cpuUsage(started);
      measures.push({
        phase,
        bodyReads: bodies.size,
        bodyReadBatches: Math.ceil(ids.length / 128),
        markdownParses: misses,
        cacheMisses: misses,
        cpuSeconds: (delta.user + delta.system) / 1e6,
      });
    }
    // Use public read methods and constant SQL; no synthetic source rows are
    // seeded directly. These counts are outside the timed intake.
    const total = (table) => reader.get('SELECT COUNT(*) AS n FROM ' + table).n;
    return {
      order: values.order,
      messages: total('conversation_membership'),
      units: total('conversation_units'),
      historyMembers: total('conversation_history_members'),
      projection: measures,
      paidCalls: 0,
      cpuSeconds: (user + system) / 1e6,
    };
  });
  if (report.messages !== count || report.units !== 1)
    throw new Error('Measurement must form exactly one complete unit');
} finally {
  db.close();
}
console.log(JSON.stringify({ ...report, bytes: statSync(file).size }));
