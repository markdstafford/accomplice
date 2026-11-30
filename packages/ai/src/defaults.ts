import { defaultEmbeddingModel } from './default-embedding-model.js';
import { tasks } from './tasks.js';

export const pendingModels = [
  'owner-pending-fast-model',
  'owner-pending-stronger-model',
] as const;
export const defaultEndpoint = {
  id: 'anthropic-default',
  name: 'Anthropic',
  protocol: 'anthropic-messages',
  baseAddress: 'https://api.anthropic.com',
  credentialId: null,
  allowInsecureLoopback: false,
} as const;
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
    unitRecipeId: 'unit:v1',
    topicRecipeId: 'topic:v1',
  },
} as const;
export const defaultRoutes = tasks.map((task) => ({
  task,
  profileId:
    task === 'embedding'
      ? 'local'
      : task === 'conversation-summary'
        ? 'stronger'
        : 'fast',
}));
export const isPendingModel = (model: string) =>
  pendingModels.some((pending) => pending === model);
