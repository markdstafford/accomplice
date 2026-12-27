import { defaultEmbeddingModel } from './default-embedding-model.js';

export const defaultLocal = {
  target: {
    kind: 'local',
    runtime: 'node-llama-cpp',
    fileName: defaultEmbeddingModel.fileName,
    checksum: `sha256:${defaultEmbeddingModel.sha256}`,
  },
  model: 'Qwen3-Embedding-0.6B',
  settings: {
    dimension: defaultEmbeddingModel.dimension,
    unitRecipeId: 'unit:v2',
    topicRecipeId: 'topic:v2',
  },
} as const;
