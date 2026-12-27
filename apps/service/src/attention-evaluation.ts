import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { userInfo } from 'node:os';
import { z } from 'zod';
import {
  checkSteps,
  claudeKind,
  modelReadiness,
  resolveCheck,
  type Recipe,
} from '@accomplice/ai';
import {
  ApplicationDatabase,
  KeychainSecretStore,
  SecretMetadata,
} from '@accomplice/store';
import {
  assignmentTuning,
  topicAssignmentPrompt,
  topicAssignmentSchema,
  validateTopicAssignment,
} from '@accomplice/topics';
import type {
  EvaluationCall,
  ItemSignals,
  SignalTopic,
} from '@accomplice/attention';
import {
  apiAdapter,
  claudeAdapter,
  tooLarge,
  type Adapters,
  type Ready,
} from './ai-adapters.js';
import type { Inference } from './ai-jobs.js';
import { sendTarget, type SendTarget } from './ai-send-target.js';
import { installedClaude } from './claude-runtime.js';
import { readManagedAi } from './managed-secrets.js';
import { canonicalDirectory, readSettings, type Settings } from './settings.js';

const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

function installedAdapters(
  db: ApplicationDatabase,
  home: string,
  settings: Settings,
): Adapters {
  const slots = KeychainSecretStore.privateSlots(
    join(canonicalDirectory(home), 'keychain-slots.lock'),
  );
  const secrets = new SecretMetadata(db);
  return {
    api: apiAdapter({
      readAi: (name) =>
        readManagedAi(
          { locateSecret: async (key) => secrets.locate(key) },
          slots,
          name,
        ),
    }),
    [claudeKind]: claudeAdapter(installedClaude(home, settings.dataDirectory)),
  };
}

/** The lab scores a model whether or not AI is turned on for the service. */
function resolve(db: ApplicationDatabase, recipe: Recipe) {
  return db.readCommitted((reader) => {
    const { selected } = resolveCheck(reader, recipe);
    if (
      !selected ||
      selected.connection.pause ||
      modelReadiness(reader, selected).status !== 'ready'
    )
      return;
    const { revision, connection, credential } = selected;
    return {
      target: sendTarget(reader, selected),
      identity: digest([
        recipe,
        checkSteps[recipe].task,
        revision.id,
        connection.activeBinding,
        connection.generation,
        credential?.version,
      ]),
    };
  });
}

/** The lab reads only provider configuration; result artifacts belong to the lab. */
export async function openAttentionEvaluation(
  options: {
    env?: NodeJS.ProcessEnv;
    accountHome?: string;
    adapters?: Adapters;
  } = {},
) {
  let database: ApplicationDatabase | undefined;
  try {
    const home = options.accountHome ?? userInfo().homedir;
    const settings = readSettings(options.env ?? process.env, home);
    if (settings.secretStore !== 'keychain' && !options.adapters) return;
    const db = (database = new ApplicationDatabase(
      join(settings.dataDirectory, 'accomplice.sqlite'),
      Date.now,
      { readonly: true, fileMustExist: true },
    ));
    db.assertCurrentSchema();
    const adapters = options.adapters ?? installedAdapters(db, home, settings);
    async function prepare(
      target: SendTarget,
      recipe: Recipe,
      inference: Inference,
    ): Promise<Ready | undefined> {
      const prepared = await adapters[target.connection.kind]?.prepare(
        target,
        { recipe, task: checkSteps[recipe].task, inference },
        AbortSignal.timeout(110_000),
      );
      if (!prepared || 'status' in prepared) return;
      if (prepared.keyPresent && !tooLarge(prepared)) return prepared;
      prepared.close();
    }
    const available = new Map<
      Recipe,
      NonNullable<ReturnType<typeof resolve>>
    >();
    for (const recipe of [
      'ask-generation',
      'unstructured-rules',
      'topic-assignment',
    ] as const) {
      const target = resolve(db, recipe);
      if (!target) continue;
      // Preparing sends nothing. It shows that the key or account still works.
      const ready = await prepare(target.target, recipe, {
        kind: 'language',
        prompt: '',
        jsonSchema: {},
      });
      ready?.close();
      if (ready) available.set(recipe, target);
    }
    if (!available.size) {
      db.close();
      return;
    }
    let nextCall = 0;
    const broker: EvaluationCall = {
      identity(recipe) {
        return available.get(recipe)?.identity;
      },
      async run(recipe, prompt, schema, validate) {
        const captured = available.get(recipe);
        if (!captured) return;
        if (nextCall > Date.now()) await delay(nextCall - Date.now());
        const { target, identity } = captured;
        const unchanged = () => resolve(db, recipe)?.identity === identity;
        const jsonSchema = z.toJSONSchema(schema, { target: 'draft-7' });
        delete jsonSchema.$schema;
        let ready: Ready | undefined;
        try {
          ready = await prepare(target, recipe, {
            kind: 'language',
            prompt,
            jsonSchema,
          });
          if (!ready) return;
          nextCall = Date.now() + 500;
          let used = false;
          const result = await ready.send({
            use: () => !used && (used = unchanged()),
          });
          if (result.status !== 'response' || !unchanged()) return;
          const parsed =
            result.body && schema.safeParse(JSON.parse(result.body));
          if (parsed && parsed.success && validate(parsed.data))
            return parsed.data;
        } catch {
          // A failed case is unscored; never print source, prompt or provider text.
        } finally {
          ready?.close();
        }
      },
    };
    const topicId = (value: unknown) => {
      const hex = digest(value);
      return (
        hex.slice(0, 8) +
        '-' +
        hex.slice(8, 12) +
        '-4' +
        hex.slice(13, 16) +
        '-8' +
        hex.slice(17, 20) +
        '-' +
        hex.slice(20, 32)
      );
    };
    async function topics(
      caseId: string,
      signals: ItemSignals,
      roster: SignalTopic[],
    ) {
      const ids = signals.messages.map(({ id }) => topicId([caseId, id]));
      const content = signals.messages
        .map(({ text }, i) => JSON.stringify({ id: ids[i], text }))
        .join('\n');
      const assigned: SignalTopic[] = [];
      for (
        let index = 0;
        index < roster.length;
        index += assignmentTuning.candidateCap
      ) {
        const page = roster.slice(index, index + assignmentTuning.candidateCap);
        const request = page.map(({ id, name, description }) => ({
          topicId: topicId(id),
          name,
          description,
        }));
        const outcome = await broker.run(
          'topic-assignment',
          topicAssignmentPrompt(request, content, ids),
          topicAssignmentSchema,
          (value) =>
            validateTopicAssignment(
              value,
              request.map(({ topicId }) => topicId),
              ids,
            ),
        );
        if (!outcome) return;
        assigned.push(
          ...page.filter(({ id }) =>
            outcome.judgments.some(
              ({ topicId: key, belongs }) => belongs && key === topicId(id),
            ),
          ),
        );
      }
      return assigned;
    }
    return { broker, topics, close: () => db.close() };
  } catch {
    database?.close();
    return;
  }
}
