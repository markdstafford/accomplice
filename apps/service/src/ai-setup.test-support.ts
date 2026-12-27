import {
  applyEdit,
  connectionForEndpoint,
  languageSettingsRow,
  planEdit,
  type Edit,
  type EndpointInput,
  type Recipe,
} from '@accomplice/ai';
import type { ApplicationDatabase } from '@accomplice/store';

const address: EndpointInput = {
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
      edit({
        kind: 'profile',
        id,
        value: {
          name: 'Scripted',
          kind: 'language',
          model,
          target: { kind: 'remote', connectionId: connection(id).id },
          settings: {},
        },
      });
    },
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
