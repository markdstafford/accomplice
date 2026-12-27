import {
  applyEdit,
  connectionForEndpoint,
  languageSettingsRow,
  finishSignIn,
  planEdit,
  type AiFetch,
  type Edit,
  type EndpointInput,
  type Recipe,
} from '@accomplice/ai';
import type { createClient } from '@accomplice/sdk';
import type { ApplicationDatabase } from '@accomplice/store';
import { apiAdapter, type Adapters } from './ai-adapters.js';
import { broker } from './ai-broker.js';
import type { AiDispatchWriter } from './ai-jobs.js';
import { SendPermits } from './ai-send-permits.js';

export const address: EndpointInput = {
  name: 'Scripted provider',
  protocol: 'openai-compatible',
  baseAddress: 'http://127.0.0.1:9999/v1',
  credentialId: null,
  allowInsecureLoopback: true,
};

/** Set AI up with the owner's edits, answering each provider check locally. */
export function aiSetup(
  db: ApplicationDatabase,
  known = ['scripted-model', 'other-model'],
) {
  let edits = 0;
  const edit = (value: Edit, models = known) =>
    db.transaction((tx) => {
      const id = 'setup-' + ++edits;
      const plan = planEdit(tx.db, value, id, 1);
      const results = plan.checks.map(({ endpoint, credential }) => ({
        endpointId: endpoint.id,
        checkedAt: 1,
        connection: {
          status: 'valid' as const,
          auth: credential
            ? ('verified' as const)
            : ('not-applicable' as const),
          reason: null,
          checkedAt: 1,
        },
        models: models.map((id) => ({
          id,
          type: 'language' as const,
          capabilities: {},
        })),
      }));
      // The service registers readiness changes only once it is running.
      const quiet = { db: tx.db, recordChange: () => 0 };
      applyEdit(quiet, plan, results, id, 1, () => {});
    });
  const connection = (endpoint: string) =>
    db.read((reader) => connectionForEndpoint(reader, endpoint))!;
  const profile = (id: string, connectionId: string, model: string) =>
    edit({
      kind: 'profile',
      id,
      value: {
        name: 'Scripted',
        kind: 'language',
        model,
        target: { kind: 'remote', connectionId },
        settings: {},
      },
    });
  return {
    edit,
    connection,
    /** Save a key as if its slot already holds a made-up value. */
    key: (id: string) =>
      edit({ kind: 'credential', id, name: 'Scripted key', stage: true }),
    /** Connect a provider and save a profile for one of its models. */
    connect(
      id: string,
      model = 'scripted-model',
      value: Partial<EndpointInput> = {},
    ) {
      edit({ kind: 'endpoint', id, value: { ...address, ...value } });
      profile(id, connection(id).id, model);
    },
    profile,
    configure: (
      value: {
        main?: string | null;
        enabled?: boolean;
        checks?: Partial<Record<Recipe, string | null>>;
      } = {},
    ) =>
      edit({
        kind: 'configuration',
        expectedVersion: db.read(languageSettingsRow).version,
        ...value,
      }),
  };
}

/** One provider and model for every check, with AI turned on. */
export function chooseModel(db: ApplicationDatabase, id = 'scripted') {
  const ai = aiSetup(db);
  ai.connect(id);
  ai.configure({ main: id, enabled: true });
  return ai;
}

/** The same, on a made-up Claude account that has just been looked at. */
export function chooseClaude(db: ApplicationDatabase, id = 'claude') {
  const ai = aiSetup(db);
  const model = 'claude-haiku-5-5';
  ai.edit({
    kind: 'subscription',
    id,
    provider: 'claude-subscription',
    label: 'Claude',
  });
  const account = { identity: 'made-up-seat', label: 'Made up' };
  const attempt = 'made-up-sign-in';
  ai.edit({ kind: 'start-sign-in', id, expectedVersion: 1, attempt });
  db.transaction((tx) =>
    finishSignIn(
      tx.db,
      id,
      attempt,
      { kind: 'matching', value: { ...account, models: [model] } },
      1,
    ),
  );
  ai.profile(id, id, model);
  ai.configure({ main: id, enabled: true });
  return { ...account, models: [model], login: attempt };
}

/** Connect a provider through the API, with a profile for each named model. */
export async function connectProvider(
  client: ReturnType<typeof createClient>,
  models: Record<string, string>,
  { secret, ...value }: Partial<EndpointInput> & { secret?: string } = {},
) {
  const credentialId = secret
    ? (await client.createAiCredential({ body: { name: 'Fixture', secret } }))
        .id
    : null;
  const endpoint = await client.createAiEndpoint({
    body: { ...address, credentialId, ...value },
  });
  const connection = (await client.listAiConnections({})).items.find(
    ({ endpointId }) => endpointId === endpoint.id,
  )!;
  const profiles: Record<string, string> = {};
  for (const [name, model] of Object.entries(models))
    profiles[name] = (
      await client.createAiProfile({
        body: {
          name,
          kind: 'language',
          model,
          target: { kind: 'remote', connectionId: connection.id },
          settings: {},
        },
      })
    ).id;
  return { endpoint, connection, profiles, credentialId };
}

/** Change the main model, the checks or the switch through the API. */
export async function configureAi(
  client: ReturnType<typeof createClient>,
  change: Omit<
    Parameters<typeof client.updateAiConfiguration>[0]['body'],
    'expectedVersion'
  >,
) {
  const { version } = await client.getAiConfiguration({});
  return client.updateAiConfiguration({
    body: { ...change, expectedVersion: version },
  });
}

/** The real sender, over a writer in this process instead of its worker. */
export const localSender = (
  database: ApplicationDatabase,
  dispatch: AiDispatchWriter,
  adapters: Adapters,
  permits = new SendPermits(),
) =>
  broker(
    {
      aiInspect: async (request) => dispatch.inspect(request),
      aiBegin: async (request) => dispatch.begin(request),
      aiObserveConnection: async (seen) =>
        database.transaction((tx) => dispatch.runtime.observed(tx, seen)),
    },
    adapters,
    permits,
  );
export const apiSender = (
  database: ApplicationDatabase,
  dispatch: AiDispatchWriter,
  fetch: AiFetch,
  key: string | null = null,
) =>
  localSender(database, dispatch, {
    api: apiAdapter({ readAi: async () => key }, fetch),
  });
