import { embeddingSettings, type Revision } from '@accomplice/ai';
import type { LocalModels } from '@accomplice/embeddings';

export type LocalEmbedder = Pick<
  LocalModels,
  'validator' | 'download' | 'retryInMs' | 'poll' | 'embed' | 'close'
>;
/** Made-up vectors: a text takes the direction of the first phrase it holds. */
export type VectorFixture = readonly string[];

/** Stands in for the local model, so that no file or GPU is needed. */
export function vectorFixture(phrases: VectorFixture): LocalEmbedder {
  let polled = false;
  return {
    validator: {
      version: 'fixture',
      check: () => ({ status: 'valid', reason: null }),
    },
    download: {
      state: 'verified',
      bytesReceived: 0,
      bytesPerSecond: null,
      totalBytes: null,
      reason: null,
    },
    retryInMs: undefined,
    poll: async () => !polled && (polled = true),
    embed: async (revision: Revision, texts) =>
      texts.map((text) => {
        const { dimension } = embeddingSettings.parse(revision.settings);
        const vector = new Float32Array(dimension);
        vector[phrases.findIndex((phrase) => text.includes(phrase)) + 1] = 1;
        return vector;
      }),
    close: async () => {},
  };
}
