// Qwen's Hugging Face revision metadata and model card, verified by the operator.
// The runtime checks the downloaded artifact's size, digest, and dimension.
export type DefaultEmbeddingModel = Readonly<{
  repository: 'Qwen/Qwen3-Embedding-0.6B-GGUF';
  revision: string;
  fileName: 'Qwen3-Embedding-0.6B-f16.gguf';
  sha256: string;
  bytes: number;
  dimension: 1024;
  precision: 'f16';
}>;

export const defaultEmbeddingModel: DefaultEmbeddingModel = Object.freeze({
  repository: 'Qwen/Qwen3-Embedding-0.6B-GGUF',
  revision: '370f27d7550e0def9b39c1f16d3fbaa13aa67728',
  fileName: 'Qwen3-Embedding-0.6B-f16.gguf',
  sha256: '421a27e58d165478cc7acb984a688c2aa41404968b0203e7cd743ece44c54340',
  bytes: 1197629632,
  dimension: 1024,
  precision: 'f16',
});
