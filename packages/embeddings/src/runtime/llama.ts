import { normalized } from '../vectors.js';

export interface EmbeddingRuntime {
  embed(texts: readonly string[]): Promise<readonly Float32Array[]>;
}
export interface ResidentModel {
  dimension: number;
  embed(text: string): Promise<ArrayLike<number>>;
  dispose(): Promise<void>;
}
type Open = (path: string) => Promise<ResidentModel>;
let llama:
  ReturnType<(typeof import('node-llama-cpp'))['getLlama']> | undefined;
async function openLlama(path: string): Promise<ResidentModel> {
  const { getLlama, LlamaLogLevel } = await import('node-llama-cpp');
  const engine = await (llama ??= getLlama({
    gpu: process.platform === 'darwin' ? 'metal' : false,
    logLevel: LlamaLogLevel.disabled,
    build: 'never',
    skipDownload: true,
    progressLogs: false,
  }));
  if (process.platform === 'darwin' && engine.gpu !== 'metal')
    throw new Error('Metal unavailable');
  const model = await engine.loadModel({ modelPath: path });
  try {
    const context = await model.createEmbeddingContext();
    return {
      dimension: model.embeddingVectorSize,
      embed: async (text) => (await context.getEmbeddingFor(text)).vector,
      dispose: async () => {
        try {
          await context.dispose();
        } finally {
          await model.dispose();
        }
      },
    };
  } catch (error) {
    await model.dispose();
    throw error;
  }
}

type Slot = {
  model: Promise<ResidentModel>;
  tail: Promise<unknown>;
  busy: number;
  idle?: NodeJS.Timeout;
  closing?: Promise<void>;
};

export class LlamaRuntime {
  readonly #slots = new Map<string, Slot>();
  #closed = false;
  constructor(
    private readonly idleMs = 120_000,
    private readonly open: Open = openLlama,
    private readonly maxResident = 2,
  ) {}

  forArtifact(
    path: string,
    identity: string,
    dimension: number,
  ): EmbeddingRuntime {
    return {
      embed: (texts) =>
        this.#use(path, identity, dimension, async (model) => {
          const result: Float32Array[] = [];
          for (const text of texts)
            result.push(normalized(await model.embed(text), dimension));
          return result;
        }),
    };
  }

  async verify(
    path: string,
    identity: string,
    dimension: number,
  ): Promise<void> {
    await this.#use(path, identity, dimension, async () => undefined);
  }

  async #use<T>(
    path: string,
    identity: string,
    dimension: number,
    run: (model: ResidentModel) => Promise<T>,
  ): Promise<T> {
    if (this.#closed) throw new Error('Embedding runtime closed');
    const key = JSON.stringify([path, identity]);
    let slot = this.#slots.get(key);
    if (!slot) {
      if (this.#slots.size >= this.maxResident) {
        const idle = [...this.#slots].find(
          ([, resident]) => resident.busy === 0,
        );
        if (!idle) {
          const close = [...this.#slots.values()].find(
            (resident) => resident.closing,
          )?.closing;
          if (!close) throw new Error('Embedding runtime busy');
          await close;
        } else await this.#drop(...idle);
        return this.#use(path, identity, dimension, run);
      }
      slot = {
        model: Promise.resolve().then(() => this.open(path)),
        tail: Promise.resolve(),
        busy: 0,
      };
      this.#slots.set(key, slot);
    }
    if (slot.closing) {
      await slot.closing;
      return this.#use(path, identity, dimension, run);
    }
    clearTimeout(slot.idle);
    slot.busy++;
    const active = slot;
    const result = slot.tail.then(async () => {
      const model = await active.model;
      if (model.dimension !== dimension) throw new DimensionMismatch();
      return run(model);
    });
    slot.tail = result.catch(() => undefined);
    try {
      return await result;
    } finally {
      if (
        --slot.busy === 0 &&
        !this.#closed &&
        this.#slots.get(key) === slot &&
        !slot.closing
      ) {
        slot.idle = setTimeout(() => {
          void this.#drop(key, active).catch(() => undefined);
        }, this.idleMs);
        slot.idle.unref();
      }
    }
  }

  #drop(key: string, slot: Slot): Promise<void> {
    if (this.#slots.get(key) !== slot) return Promise.resolve();
    clearTimeout(slot.idle);
    return (slot.closing ??= (async () => {
      try {
        await slot.tail;
        const model = await slot.model.catch(() => undefined);
        await model?.dispose();
      } finally {
        this.#slots.delete(key);
      }
    })());
  }

  async dispose(): Promise<void> {
    this.#closed = true;
    await Promise.all(
      [...this.#slots].map(([key, slot]) => this.#drop(key, slot)),
    );
  }
}

export class DimensionMismatch extends Error {
  constructor() {
    super('Embedding model dimension mismatch');
  }
}
