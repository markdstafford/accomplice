import { randomUUID } from 'node:crypto';
import { readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  adaptReview,
  evaluateDefaults,
  hasNormalizedInputs,
  evaluateCase,
  evaluationCacheValue,
  type EvaluatedCase,
} from '../dist/index.js';
import { openAttentionEvaluation } from '../../../apps/service/dist/attention-evaluation.js';

const directory = join('data', 'lab');
async function read(file: string, optional = false): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(directory, file), 'utf8')) as unknown;
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new Error('lab-input-unavailable');
  }
}

async function write(file: string, value: unknown) {
  const destination = join(directory, file);
  const temporary = destination + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

try {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== '--formal-only'))
    throw new Error('unsupported-option');
  if (
    (await realpath(directory)) !==
    join(await realpath(process.cwd()), directory)
  )
    throw new Error('lab-alias-not-allowed');
  const input = adaptReview(
    await read('attention_review.json'),
    await read('attention_answers.json'),
    await read('conversations.json', true),
    await read('attention_policy.json', true),
  );
  const model = args.includes('--formal-only')
    ? undefined
    : await openAttentionEvaluation();
  let outputs: Map<string, EvaluatedCase | null> | undefined;
  if (model) {
    try {
      const previous = evaluationCacheValue.safeParse(
        await read('attention_eval_cache.json', true),
      );
      const cache = previous.success ? previous.data : {};
      outputs = new Map();
      for (const entry of input.cases.filter(hasNormalizedInputs))
        outputs.set(
          entry.id,
          await evaluateCase(entry, model.broker, model.topics, cache),
        );
      await write('attention_eval_cache.json', cache);
    } finally {
      model.close();
    }
  }
  const report = evaluateDefaults(input, outputs);
  await write('attention_eval_report.json', report);
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error(
    'Attention evaluation unavailable. Check data/lab input files and options.',
  );
  process.exitCode = 1;
}
