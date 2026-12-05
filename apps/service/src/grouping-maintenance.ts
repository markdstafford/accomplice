import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  dispatchTarget,
  finishCall,
  languageCall,
  ProviderFailure,
  languageOutputNeeds,
  recoverMaintenanceCalls,
  resolveTask,
  startCall,
  type AiFetch,
  type UsageCall,
} from '@accomplice/ai';
import {
  buildPairPrompt,
  pairDecision,
  validatePair,
  type GroupingEvalCase,
} from '@accomplice/conversations';
import {
  ApplicationDatabase,
  KeychainSecretStore,
  SecretMetadata,
  type SecretStore,
} from '@accomplice/store';
import { safeBody } from './ai-broker.js';
import { acquireLocks, LockContended } from './lock.js';
import { readManagedAi } from './managed-secrets.js';
import { canonicalDirectory, readSettings } from './settings.js';

const task = 'grouping-judge' as const;
type Relation = 'same' | 'related' | 'unrelated';
export type MaintenanceResult =
  Relation | 'witness_budget' | 'needs_setup' | 'failed';
export class GroupingMaintenanceError extends Error {
  constructor(
    readonly code:
      'service_running' | 'incompatible_store' | 'maintenance_unavailable',
  ) {
    super(code);
  }
}
function existingDirectory(name: string) {
  const path = realpathSync(name);
  const stat = statSync(path);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o777) !== 0o700
  )
    throw new Error('Expected an existing private installation directory');
  return path;
}

export async function runGroupingMaintenance(
  inputs: readonly GroupingEvalCase[],
  options: {
    env?: NodeJS.ProcessEnv;
    accountHome?: string;
    slots?: Pick<SecretStore, 'get'>;
    fetch?: AiFetch;
    wait?: (ms: number) => Promise<unknown>;
  } = {},
): Promise<MaintenanceResult[]> {
  let unlock: (() => void) | undefined;
  let database: ApplicationDatabase | undefined;
  try {
    const home = options.accountHome ?? userInfo().homedir;
    const settings = readSettings(options.env ?? process.env, home);
    const account = existingDirectory(canonicalDirectory(home));
    const data = existingDirectory(settings.dataDirectory);
    unlock = acquireLocks(account, data);
    const filename = join(data, 'accomplice.sqlite');
    try {
      const stat = lstatSync(filename);
      if (!stat.isFile() || stat.uid !== process.getuid?.())
        throw new Error('Missing installation');
      const reader = new ApplicationDatabase(filename, Date.now, {
        readonly: true,
        fileMustExist: true,
      });
      try {
        reader.assertCurrentSchema();
      } finally {
        reader.close();
      }
      database = new ApplicationDatabase(filename, Date.now, {
        fileMustExist: true,
      });
    } catch {
      throw new GroupingMaintenanceError('incompatible_store');
    }
    const db = database;
    db.transaction((tx) => recoverMaintenanceCalls(tx.db));
    const results: MaintenanceResult[] = [];
    const resolution = db.readCommitted((r) => resolveTask(r, task));
    const revision = resolution.revision;
    const target =
      revision && db.readCommitted((r) => dispatchTarget(r, revision));
    let credential: string | null = null;
    let usable = !!target && target.kind === 'remote';
    if (target?.kind === 'remote' && target.credential) {
      try {
        const metadata = new SecretMetadata(db);
        const slots =
          options.slots ??
          (settings.secretStore === 'keychain'
            ? KeychainSecretStore.privateSlots(
                join(account, 'keychain-slots.lock'),
              )
            : undefined);
        if (!slots) usable = false;
        else {
          credential = await readManagedAi(
            { locateSecret: async (name) => metadata.locate(name) },
            slots,
            target.credential.secretRef,
          );
          if (!credential) usable = false;
        }
      } catch {
        usable = false;
      }
    }
    if (
      target?.kind === 'remote' &&
      !target.endpoint.allowInsecureLoopback &&
      !credential
    )
      usable = false;
    const schema = z.toJSONSchema(pairDecision, { target: 'draft-7' });
    delete schema.$schema;
    const attemptId = randomUUID();
    const wait = options.wait ?? delay;
    let waitMs = 0;
    for (const input of inputs) {
      if (!input.admitted.length) {
        results.push('failed');
        continue;
      }
      const prompt = buildPairPrompt(
        input.left,
        input.right,
        input.admitted,
        input.budget,
      );
      if (!prompt) {
        results.push('witness_budget');
        continue;
      }
      if (!usable || !revision || target?.kind !== 'remote') {
        results.push('needs_setup');
        continue;
      }
      let relation: MaintenanceResult = 'failed';
      for (let repair = 0; repair < 2; repair++) {
        if (waitMs > 0) await wait(waitMs);
        waitMs = 500; // Serial calls, no faster than the service's default steady rate.
        const reservation: UsageCall = {
          id: randomUUID(),
          jobId: null,
          attemptKind: 'maintenance',
          attemptId,
          task,
          revision,
        };
        db.transaction((tx) => startCall(tx.db, reservation, Date.now()));
        try {
          const effective =
            target.endpoint.protocol === 'openai-compatible' &&
            !('dimension' in revision.settings) &&
            revision.settings.maxOutputTokens === undefined
              ? {
                  ...revision,
                  settings: {
                    ...revision.settings,
                    maxOutputTokens: languageOutputNeeds[task],
                  },
                }
              : revision;
          const response = await languageCall(
            effective,
            credential,
            prompt.input +
              (repair
                ? '\nReturn only complete JSON matching the schema.'
                : ''),
            schema,
            AbortSignal.timeout(60_000),
            options.fetch,
            target.nativeSchema,
          );
          let value: 'same' | 'related' | 'unrelated' | undefined;
          const body = safeBody(response.text, credential);
          try {
            const parsed = body && pairDecision.safeParse(JSON.parse(body));
            if (
              parsed &&
              parsed.success &&
              validatePair(parsed.data, prompt.left, prompt.right)
            )
              value =
                parsed.data.relation === 'neither'
                  ? 'unrelated'
                  : parsed.data.relation === 'same' &&
                      parsed.data.confidence === 'high'
                    ? 'same'
                    : 'related';
          } catch {
            /* Invalid responses are counted, never printed. */
          }
          const invalid = value
            ? null
            : (response.diagnostics.invalidOutputReason ?? 'schema-mismatch');
          db.transaction((tx) =>
            finishCall(
              tx.db,
              reservation,
              Date.now(),
              value ? 'success' : 'invalid-output',
              response.tokens,
              response.reported &&
                !(credential && response.reported.currency.includes(credential))
                ? response.reported
                : undefined,
              { ...response.diagnostics, invalidOutputReason: invalid },
            ),
          );
          if (value) {
            relation = value;
            break;
          }
          if (invalid === 'refusal' || invalid === 'truncated') break;
        } catch (error) {
          db.transaction((tx) =>
            finishCall(
              tx.db,
              reservation,
              Date.now(),
              'failed',
              undefined,
              undefined,
              error instanceof ProviderFailure ? error.diagnostics : undefined,
            ),
          );
          if (error instanceof ProviderFailure) {
            if (error.configuration || (error.retryAfterMs ?? 0) > 60_000)
              usable = false;
            else waitMs = Math.max(waitMs, error.retryAfterMs ?? 0);
          }
          break;
        }
      }
      results.push(relation);
    }
    return results;
  } catch (error) {
    if (error instanceof GroupingMaintenanceError) throw error;
    throw new GroupingMaintenanceError(
      error instanceof LockContended
        ? 'service_running'
        : 'maintenance_unavailable',
    );
  } finally {
    try {
      database?.close();
    } finally {
      unlock?.();
    }
  }
}
