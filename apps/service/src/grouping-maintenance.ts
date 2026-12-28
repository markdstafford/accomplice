import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, realpathSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  blockedCheck,
  checkSteps,
  claudeKind,
  resolveCheck,
  type AiFetch,
  type InvalidOutputReason,
} from '@accomplice/ai';
import {
  buildPairPrompt,
  groupingRepairSuffix,
  type ComparisonAnswer,
  type groupingComparison,
  type GroupingTurn,
  pairAnswer,
  validatePair,
  type GroupingEvalCase,
} from '@accomplice/conversations';
import { Jobs } from '@accomplice/jobs';
import {
  ApplicationDatabase,
  KeychainSecretStore,
  SecretMetadata,
  type SecretStore,
} from '@accomplice/store';
import { apiAdapter, claudeAdapter, type Adapters } from './ai-adapters.js';
import { broker } from './ai-broker.js';
import { dailyLimitWait } from './ai-daily-limit.js';
import { AiDispatchWriter, type CallRequest } from './ai-jobs.js';
import { unansweredUntil } from './ai-send-ledger.js';
import { SendPermits } from './ai-send-permits.js';
import { unblockCheck } from './ai-writer.js';
import { installedClaude, type ClaudeRuntime } from './claude-runtime.js';
import { StorageUnavailable } from './database-client.js';
import { acquireLocks, LockContended } from './lock.js';
import { readManagedAi } from './managed-secrets.js';
import { canonicalDirectory, readSettings } from './settings.js';

type Relation = 'same' | 'related' | 'unrelated';
export type MaintenanceResult =
  Relation | 'witness_budget' | 'needs_setup' | 'held_daily_limit' | 'failed';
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

function relationOf(
  body: string | null,
  prompt: NonNullable<ReturnType<typeof buildPairPrompt>>,
): Relation | undefined {
  try {
    const parsed = pairAnswer.safeParse(JSON.parse(body ?? 'null'));
    if (
      !parsed.success ||
      !validatePair(parsed.data, prompt.left, prompt.right)
    )
      return;
    const { relation, confidence } = parsed.data;
    if (relation === 'neither') return 'unrelated';
    return relation === 'same' && confidence === 'high' ? 'same' : 'related';
  } catch {
    // Invalid responses are counted, never printed.
  }
}

type MaintenanceOptions = {
  env?: NodeJS.ProcessEnv;
  accountHome?: string;
  slots?: Pick<SecretStore, 'get'>;
  fetch?: AiFetch;
  claudeRuntime?: ClaudeRuntime;
  wait?: (ms: number) => Promise<unknown>;
};
type NonAnswer = 'needs_setup' | 'held_daily_limit' | 'failed';
type Ask = <T>(
  turn: Pick<GroupingTurn, 'recipe' | 'prompt' | 'schema'>,
  repair: boolean,
  parse: (body: string | null) => T | undefined,
) => Promise<T | NonAnswer | undefined>;

export function runGroupingMaintenance(
  inputs: readonly GroupingEvalCase[],
  options: MaintenanceOptions = {},
): Promise<MaintenanceResult[]> {
  return maintain(options, false, async (ask) => {
    const results: MaintenanceResult[] = [];
    const schema = z.toJSONSchema(pairAnswer, { target: 'draft-7' });
    delete schema.$schema;
    for (const input of inputs) {
      if (results.at(-1) === 'held_daily_limit') {
        results.push('held_daily_limit');
        continue;
      }
      const prompt =
        input.admitted.length > 0 &&
        buildPairPrompt(input.left, input.right, input.admitted, input.budget);
      if (!prompt) {
        results.push(input.admitted.length ? 'witness_budget' : 'failed');
        continue;
      }
      const turn = {
        recipe: 'grouping-pair',
        prompt: prompt.input,
        schema,
      } as const;
      const parse = (body: string | null) => relationOf(body, prompt);
      results.push(
        (await ask(turn, false, parse)) ??
          (await ask(turn, true, parse)) ??
          'failed',
      );
    }
    return results;
  });
}

export function runGroupingComparison(
  comparison: ReturnType<typeof groupingComparison>,
  options: MaintenanceOptions = {},
) {
  return maintain(options, true, (ask) =>
    comparison.run(async (turn, repair) => {
      let verdict: ComparisonAnswer | undefined;
      const answer = await ask(turn, repair, (body) => {
        verdict = turn.parse(body);
        return verdict.kind === 'pair' || verdict.kind === 'split'
          ? verdict
          : undefined;
      });
      if (answer === 'needs_setup')
        throw new GroupingMaintenanceError('maintenance_unavailable');
      return answer ?? verdict ?? 'failed';
    }),
  );
}

async function maintain<T>(
  options: MaintenanceOptions,
  comparison: boolean,
  run: (ask: Ask) => Promise<T>,
): Promise<T> {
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
    const metadata = new SecretMetadata(db);
    // Made only when a key is read. Only macOS has a Keychain.
    const keySlots = () =>
      options.slots ??
      (settings.secretStore === 'keychain'
        ? KeychainSecretStore.privateSlots(join(account, 'keychain-slots.lock'))
        : undefined);
    const claude =
      options.claudeRuntime ??
      (settings.secretStore === 'keychain'
        ? installedClaude(home, data)
        : undefined);
    const adapters: Adapters = {
      api: apiAdapter(
        {
          async readAi(name) {
            try {
              const slots = keySlots();
              if (!slots) throw new StorageUnavailable();
              return await readManagedAi(
                { locateSecret: async (key) => metadata.locate(key) },
                slots,
                name,
              );
            } catch {
              throw new StorageUnavailable();
            }
          },
        },
        options.fetch,
      ),
      ...(claude && { [claudeKind]: claudeAdapter(claude) }),
    };
    // The installation lock keeps the service away, so this queue never runs.
    // It only saves the connection test that a failure leaves behind.
    const jobs = new Jobs(db);
    const dispatch = new AiDispatchWriter(db, jobs, unblockCheck(jobs));
    const { runtime } = dispatch;
    runtime.register(async () => {});
    db.transaction((tx) => runtime.settleUnowned(tx));
    const call = broker(
      {
        aiInspect: async (request) => dispatch.inspect(request),
        aiBegin: async (request) => dispatch.begin(request),
        aiObserveConnection: async (seen) =>
          db.transaction((tx) => runtime.observed(tx, seen)),
      },
      adapters,
      new SendPermits(),
    );
    const attemptId = randomUUID();
    const wait = options.wait ?? delay;
    const keep = () => true;
    const guards = {
      accessIntact: keep,
      notSuperseded: keep,
      inputsUnchanged: keep,
    };
    let waitMs = 0;
    /** Ask once. Undefined means that the answer cannot be used. */
    const ask: Ask = async (turn, repair, parse) => {
      const { recipe } = turn;
      const { status, selected } = db.readCommitted((r) =>
        resolveCheck(r, recipe),
      );
      if (status !== 'ready' || !selected) return 'needs_setup';
      if (
        comparison &&
        (selected.connection.kind !== claudeKind ||
          selected.connection.billing !== 'subscription' ||
          selected.revision.model !== 'claude-haiku-5-5')
      )
        return 'needs_setup';
      const input = createHash('sha256')
        .update(JSON.stringify([recipe, turn.prompt, turn.schema]))
        .digest('base64url');
      if (db.readCommitted((r) => unansweredUntil(r, input)) > Date.now())
        return 'failed';
      if (waitMs > 0) await wait(waitMs);
      waitMs = 500; // Serial calls, no faster than the service's default steady rate.
      let answer: ReturnType<typeof parse>;
      let final = false;
      const request: CallRequest = {
        id: randomUUID(),
        job: { id: 0, key: 'maintenance', attemptId, lastTriggerSeq: 0 },
        task: checkSteps[recipe].task,
        recipe,
        revisionId: selected.revision.id,
        maintenance: { input },
        inference: {
          kind: 'language',
          prompt: turn.prompt + (repair ? groupingRepairSuffix : ''),
          jsonSchema: turn.schema,
        },
      };
      const result = await dispatch.dispatch(
        request,
        AbortSignal.timeout(110_000),
        guards,
        call,
        (result, admission) => {
          let invalid: InvalidOutputReason | undefined;
          if (result.status === 'response') {
            answer = parse(result.body);
            if (!answer)
              invalid =
                result.diagnostics?.invalidOutputReason ?? 'schema-mismatch';
          }
          final =
            result.status === 'failure' ||
            invalid === 'refusal' ||
            invalid === 'truncated';
          db.transaction((tx) =>
            dispatch.settle(tx, admission, request, result, {
              usable: !!answer,
              invalid,
              obsolete: false,
              current: true,
            }),
          );
        },
      );
      if (answer) return answer;
      if (result.status === 'credential-unavailable') return 'needs_setup';
      if (result.status === 'blocked' && result.reason === dailyLimitWait)
        return 'held_daily_limit';
      if (result.status === 'blocked')
        return result.reason === blockedCheck(recipe)
          ? 'needs_setup'
          : 'failed';
      return result.status === 'response' && !final ? undefined : 'failed';
    };
    return await run(ask);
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
