import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { checkExperiment9, missingExperimentPrimary } from './experiment9.js';
import { managedArtifact } from '../../runtime/default-artifact.js';
import { sha256File } from '../../runtime/download.js';

const digest = managedArtifact?.sha256 ?? '';
const lab = resolve('../../data/lab');
const model =
  process.env.ACCOMPLICE_EXPERIMENT9_MODEL ??
  (digest ? resolve('../../data/models', digest + '.gguf') : '');
const config = { lab, model, digest };
const verified =
  !process.env.CI &&
  !missingExperimentPrimary(config).length &&
  (await sha256File(model).then(
    (hash) => hash === digest,
    () => false,
  ));

describe.skipIf(!verified)('local-model: Experiment 9 release gate', () => {
  test(
    'matches the archived embeddings and owner decisions',
    { timeout: 600_000 },
    async () => {
      const result = await checkExperiment9(config);
      console.log(JSON.stringify(result));
      expect(result.pass).toBe(true);
    },
  );
});
