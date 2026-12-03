import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { userInfo } from 'node:os';
import { z } from 'zod';
import {
  dispatchTarget,
  languageCall,
  resolveTask,
  type Task,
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
import { safeBody } from './ai-broker.js';
import { readManagedAi } from './managed-secrets.js';
import { canonicalDirectory, readSettings } from './settings.js';

type LanguageTask = Exclude<Task, 'embedding'>;
const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

function resolve(db: ApplicationDatabase, task: LanguageTask) {
  return db.readCommitted((reader) => {
    const route = resolveTask(reader, task);
    const revision = route.revision;
    const target = revision && dispatchTarget(reader, revision);
    if (!revision || target?.kind !== 'remote' || !target.credential) return;
    return {
      revision,
      target,
      credential: target.credential,
      identity: digest([
        task,
        revision.id,
        revision.profileId,
        revision.model,
        target.endpoint.version,
        target.credential.id,
        target.credential.version,
      ]),
    };
  });
}

/** The lab reads only provider configuration; result artifacts belong to the lab. */
export async function openAttentionEvaluation() {
  let database: ApplicationDatabase | undefined;
  try {
    const home = userInfo().homedir;
    const settings = readSettings(process.env, home);
    if (settings.secretStore !== 'keychain') return;
    const db = (database = new ApplicationDatabase(
      join(settings.dataDirectory, 'accomplice.sqlite'),
      Date.now,
      { readonly: true, fileMustExist: true },
    ));
    db.assertCurrentSchema();
    const slots = KeychainSecretStore.privateSlots(
      join(canonicalDirectory(home), 'keychain-slots.lock'),
    );
    const secrets = new SecretMetadata(db);
    const available = new Map<
      LanguageTask,
      NonNullable<ReturnType<typeof resolve>>
    >();
    const credentialFor = (name: string) =>
      readManagedAi(
        { locateSecret: async (key) => secrets.locate(key) },
        slots,
        name,
      );
    for (const task of ['attention', 'topic-assignment'] as const) {
      const target = resolve(db, task);
      if (target && (await credentialFor(target.credential.secretRef)))
        available.set(task, target);
    }
    if (!available.has('attention')) {
      db.close();
      return;
    }
    let nextCall = 0;
    const broker: EvaluationCall = {
      identity(task) {
        return available.get(task)?.identity;
      },
      async run(task, prompt, schema, validate) {
        const captured = available.get(task);
        if (!captured) return;
        if (nextCall > Date.now()) await delay(nextCall - Date.now());
        try {
          const credential = await credentialFor(captured.credential.secretRef);
          if (!credential || resolve(db, task)?.identity !== captured.identity)
            return;
          nextCall = Date.now() + 500;
          const output = z.toJSONSchema(schema, { target: 'draft-7' });
          delete output.$schema;
          const result = await languageCall(
            captured.revision,
            credential,
            prompt,
            output,
            AbortSignal.timeout(60_000),
            undefined,
            captured.target.nativeSchema,
          );
          if (resolve(db, task)?.identity !== captured.identity) return;
          const safe = safeBody(result.text, credential);
          const parsed = safe && schema.safeParse(JSON.parse(safe));
          if (parsed && parsed.success && validate(parsed.data))
            return parsed.data;
        } catch {
          // A failed case is unscored; never print source, prompt or provider text.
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
          topic: { topicId: topicId(id), name, description },
          names: [],
        }));
        const outcome = await broker.run(
          'topic-assignment',
          topicAssignmentPrompt(request, content, ids),
          topicAssignmentSchema,
          (value) =>
            validateTopicAssignment(
              value,
              request.map(({ topic }) => topic.topicId),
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
