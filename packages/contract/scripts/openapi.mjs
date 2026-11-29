import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { projectOpenApi } from '../dist/openapi.js';
import { checkCompatibility } from '../dist/compatibility.js';

const artifact = new URL('../openapi/v1.json', import.meta.url);
const baseline = new URL('../openapi/baseline/v1.json', import.meta.url);
const encode = (doc) => JSON.stringify(doc, null, 2) + '\n';
const mode = process.argv[2];

if (mode === '--released') {
  // Only a deliberate release step can install this output as the baseline.
  process.stdout.write(encode(projectOpenApi('released')));
} else if (mode === '--check') {
  const generated = encode(projectOpenApi('full'));
  if (readFileSync(artifact, 'utf8') !== generated) {
    console.error(
      'OpenAPI artifact is stale. Run pnpm nx run contract:openapi.',
    );
    process.exitCode = 1;
  }
  const prior = process.argv[3];
  for (const file of [baseline, ...(prior ? [prior] : [])]) {
    if (!existsSync(file)) continue; // No release yet.
    const failures = checkCompatibility(
      JSON.parse(readFileSync(file, 'utf8')),
      projectOpenApi('released'),
    );
    if (failures.length) {
      console.error(failures.join('\n'));
      process.exitCode = 1;
    }
  }
} else if (!mode) {
  writeFileSync(artifact, encode(projectOpenApi('full')));
} else {
  throw new Error('Unknown OpenAPI command');
}
