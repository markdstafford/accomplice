export const packageName = '@accomplice/embeddings';
export { Embeddings } from './embeddings.js';
export type { ComputeOne } from './embeddings.js';
export type {
  EmbeddingInputProvider,
  InputRef,
  InputIdentity,
  CurrentInput,
  MaterialEvidence,
} from './inputs.js';
export type { SimilarQuery, SimilarResult } from './similarity.js';
export { recipeText } from './recipes.js';
export { managedArtifact } from './runtime/default-artifact.js';
export { LocalModels } from './runtime/local.js';
export { LocalBatches } from './runtime/batch.js';
export { normalized } from './vectors.js';
