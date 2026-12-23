import { join } from 'node:path';
import { checkExperiment9 } from '../dist/archive/experiment9/experiment9.js';
import { managedArtifact } from '../dist/runtime/default-artifact.js';

const digest = managedArtifact?.sha256 ?? '';
const model =
  process.env.ACCOMPLICE_EXPERIMENT9_MODEL ??
  (digest ? join('data', 'models', digest + '.gguf') : '');
try {
  const summary = await checkExperiment9({ lab: 'data/lab', digest, model });
  console.log(JSON.stringify(summary));
  if (!summary.pass) {
    console.error(
      'Experiment 9 failed. Review local pooling and end-of-text handling; see data/lab/experiment9-check.json.',
    );
    process.exitCode = 1;
  }
} catch (error) {
  // Only explicitly sanitized fixture/setup diagnostics can reach the console.
  const message = error instanceof Error ? error.message : '';
  console.error(
    /^(Missing Experiment 9|Invalid data\/lab|Provide a valid data\/lab|Duplicate identifier in data\/lab|data\/lab\/experiment9-rules\.json|Verify the pinned Qwen3)/.test(
      message,
    )
      ? message
      : 'Experiment 9 could not complete; check local inputs and runtime.',
  );
  process.exitCode = 1;
}
