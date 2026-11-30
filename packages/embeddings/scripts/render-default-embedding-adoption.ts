import { basename } from 'node:path';
import { stat } from 'node:fs/promises';
import { GgmlType, GgufFileType, readGgufFileInfo } from 'node-llama-cpp';
import type { DefaultEmbeddingModel } from '@accomplice/ai';
import { z } from 'zod';
import { renderDefaultAdoption } from '../dist/runtime/default-adoption.js';
import { fileIdentity, sha256File } from '../dist/runtime/download.js';
import { LlamaRuntime } from '../dist/runtime/llama.js';

const repository = 'Qwen/Qwen3-Embedding-0.6B-GGUF';
const fileName = 'Qwen3-Embedding-0.6B-f16.gguf';
const dimension = 1024;
const commit = z.string().regex(/^[a-f0-9]{40}$/);
const metadata = z.object({
  id: z.literal(repository),
  sha: commit,
  siblings: z.array(
    z.object({
      rfilename: z.string(),
      lfs: z
        .object({
          sha256: z.string().regex(/^[a-f0-9]{64}$/),
          size: z.int().positive(),
        })
        .optional(),
    }),
  ),
});

async function prepare(revision: string, file: string) {
  if (!commit.safeParse(revision).success || basename(file) !== fileName)
    throw new Error(
      'Provide the publisher commit SHA and exact F16 GGUF filename.',
    );
  const response = await fetch(
    'https://huggingface.co/api/models/' +
      repository +
      '/revision/' +
      revision +
      '?blobs=true',
    {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    },
  );
  if (!response.ok)
    throw new Error('Could not get the immutable publisher revision.');
  const details = metadata.parse(await response.json());
  const matches = details.siblings.filter(
    ({ rfilename }) => rfilename === fileName,
  );
  const artifact = matches.length === 1 ? matches[0]?.lfs : undefined;
  if (details.sha !== revision || !artifact)
    throw new Error('Publisher revision or LFS evidence does not match.');
  const identity = await fileIdentity(file);
  if (
    !identity ||
    (await stat(file)).size !== artifact.size ||
    (await sha256File(file)) !== artifact.sha256
  )
    throw new Error('Local bytes do not match the exact publisher artifact.');

  const info = await readGgufFileInfo(file, {
    sourceType: 'filesystem',
    spliceSplitFiles: false,
    logWarnings: false,
  });
  if (
    info.metadata.general?.file_type !== GgufFileType.MOSTLY_F16 ||
    !info.tensorInfo?.length ||
    !info.tensorInfo.some(({ ggmlType }) => ggmlType === GgmlType.F16) ||
    info.tensorInfo.some(
      ({ ggmlType }) => ggmlType !== GgmlType.F16 && ggmlType !== GgmlType.F32,
    )
  )
    throw new Error('Artifact is not the expected F16 file.');
  const runtime = new LlamaRuntime();
  try {
    await runtime.verify(file, identity, dimension);
  } finally {
    await runtime.dispose();
  }
  if ((await fileIdentity(file)) !== identity)
    throw new Error('Artifact changed during verification.');

  const manifest: DefaultEmbeddingModel = {
    repository,
    revision,
    fileName,
    sha256: artifact.sha256,
    bytes: artifact.size,
    dimension,
    precision: 'f16',
  };
  console.log(
    JSON.stringify(
      { manifest, sql: renderDefaultAdoption(manifest.sha256) },
      null,
      2,
    ),
  );
}

const [revision, file] = process.argv.slice(2);
if (!revision || !file) {
  console.error(
    'Usage: node packages/embeddings/scripts/render-default-embedding-adoption.ts <publisher-commit> <local-gguf>',
  );
  process.exitCode = 1;
} else
  try {
    await prepare(revision, file);
  } catch {
    console.error(
      'Default adoption not rendered. Check publisher metadata, local F16 digest, and the 1024-dimensional llama runtime.',
    );
    process.exitCode = 1;
  }
