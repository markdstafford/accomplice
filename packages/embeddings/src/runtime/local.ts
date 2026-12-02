import { statSync } from 'node:fs';
import {
  embeddingSettings,
  supportsEmbeddingSettings,
  type LocalTargetValidator,
  type Revision,
  type Target,
} from '@accomplice/ai';
import {
  checksumPath,
  fileIdentity,
  initialDownload,
  ModelDownload,
  sha256File,
  type ArtifactPin,
  type DownloadStatus,
} from './download.js';
import { DimensionMismatch, LlamaRuntime } from './llama.js';

type LocalTarget = Extract<Target, { kind: 'local' }>;
type Evidence = { identity: string; path: string; dimension: number };
type Validation = ReturnType<LocalTargetValidator['check']>;
const pending: Validation = {
  status: 'pending-download',
  reason: 'model-file-missing',
};
const unavailable: Validation = {
  status: 'invalid',
  reason: 'runtime-unavailable',
};

function identityNow(path: string): string | null {
  try {
    const f = statSync(path, { bigint: true });
    return f.isFile()
      ? [f.dev, f.ino, f.size, f.mtimeNs, f.ctimeNs].join(':')
      : null;
  } catch {
    return null;
  }
}
function key(target: LocalTarget, id: string, dimension: number): string {
  return JSON.stringify([
    id,
    target.runtime,
    target.fileName,
    target.checksum,
    dimension,
  ]);
}

export class LocalModels {
  readonly #checks = new Map<
    string,
    { observed: string | null; result: Validation; evidence?: Evidence }
  >();
  readonly #abort = new AbortController();
  readonly #download?: ModelDownload;
  #managedFailure:
    | { identity: string; reason: 'runtime-unavailable' | 'dimension-mismatch' }
    | undefined;
  #polling: Promise<boolean> | undefined;
  readonly validator: LocalTargetValidator = {
    version: 'node-llama-cpp:verified-f16:v1',
    check: (target, revision) => {
      const result = embeddingSettings.safeParse(revision.settings);
      if (
        !result.success ||
        !supportsEmbeddingSettings(revision.settings) ||
        !revision.id ||
        !/^sha256:[a-f0-9]{64}$/.test(target.checksum)
      )
        return unavailable;
      const check = this.#checks.get(
        key(target, revision.id, result.data.dimension),
      );
      if (!check) return pending;
      const observed = identityNow(
        checksumPath(this.directory, target.checksum.slice(7)),
      );
      return check.observed === observed ? check.result : pending;
    },
  };

  constructor(
    private readonly directory: string,
    private readonly runtime = new LlamaRuntime(),
    private readonly pin?: ArtifactPin,
    fetchModel?: typeof fetch,
    private readonly reportPhase?: (status: DownloadStatus) => void,
  ) {
    if (pin)
      this.#download = new ModelDownload(
        directory,
        pin,
        fetchModel,
        reportPhase ? { phase: reportPhase } : {},
      );
  }

  get download(): DownloadStatus {
    const status = this.#download?.status ?? initialDownload;
    if (
      this.pin &&
      status.state === 'verified' &&
      identityNow(checksumPath(this.directory, this.pin.sha256)) !==
        this.#download?.verifiedIdentity
    ) {
      return { ...initialDownload };
    }
    return status.state === 'verified' &&
      this.#managedFailure &&
      this.#managedFailure.identity === this.#download?.verifiedIdentity
      ? { ...status, state: 'failed', reason: this.#managedFailure.reason }
      : status;
  }

  get retryInMs(): number | undefined {
    return this.#download?.retryInMs;
  }

  poll(revisions: readonly Revision[]): Promise<boolean> {
    if (this.#abort.signal.aborted) return Promise.resolve(false);
    return (this.#polling ??= this.#checkAll(revisions).finally(() => {
      this.#polling = undefined;
    }));
  }

  async #checkAll(revisions: readonly Revision[]): Promise<boolean> {
    const keys = new Set<string>();
    let changed = false;
    for (const r of revisions) {
      if (this.#abort.signal.aborted) break;
      if (
        r.target.kind !== 'local' ||
        !supportsEmbeddingSettings(r.settings) ||
        !/^sha256:[a-f0-9]{64}$/.test(r.target.checksum)
      )
        continue;
      const { dimension } = embeddingSettings.parse(r.settings);
      const checkKey = key(r.target, r.id, dimension);
      keys.add(checkKey);
      const digest = r.target.checksum.slice(7);
      const path = checksumPath(this.directory, digest);
      const managed =
        this.pin?.sha256 === digest && this.pin.fileName === r.target.fileName;
      const previous = this.#checks.get(checkKey);
      let observed: string | null = null;
      let result = pending;
      let evidence: Evidence | undefined;
      try {
        observed = await fileIdentity(path);
        if (
          previous?.observed === observed &&
          (!managed ||
            (observed !== null &&
              previous.result.status !== 'pending-download')) &&
          previous.result.reason !== 'runtime-unavailable'
        )
          continue;
        if (managed) {
          const final = await this.#download!.ensure(this.#abort.signal);
          if (final) observed = await fileIdentity(final);
          else {
            observed = await fileIdentity(path);
            if (this.#download!.status.state === 'failed')
              result = { status: 'invalid', reason: 'invalid-settings' };
          }
        }
        if (
          observed &&
          (!managed || this.#download!.status.state === 'verified')
        ) {
          if (
            managed
              ? this.#download!.verifiedIdentity !== observed
              : (await sha256File(path, this.#abort.signal)) !== digest
          ) {
            result = { status: 'invalid', reason: 'invalid-settings' };
          } else if ((await fileIdentity(path)) === observed) {
            await this.runtime.verify(path, observed, dimension);
            if ((await fileIdentity(path)) === observed) {
              evidence = { identity: observed, path, dimension };
              result = { status: 'valid', reason: null };
              if (managed) this.#managedFailure = undefined;
            }
          }
        }
      } catch (error) {
        result =
          error instanceof DimensionMismatch
            ? { status: 'invalid', reason: 'invalid-settings' }
            : unavailable;
        if (
          managed &&
          observed &&
          this.#download?.verifiedIdentity === observed
        ) {
          const reason =
            error instanceof DimensionMismatch
              ? 'dimension-mismatch'
              : 'runtime-unavailable';
          if (
            this.#managedFailure?.identity !== observed ||
            this.#managedFailure.reason !== reason
          ) {
            this.#managedFailure = { identity: observed, reason };
            this.reportPhase?.(this.download);
          }
        }
      }
      this.#checks.set(checkKey, {
        observed,
        result,
        ...(evidence && { evidence }),
      });
      changed ||=
        previous?.result.status !== result.status ||
        previous?.result.reason !== result.reason ||
        previous?.observed !== observed;
    }
    for (const candidate of this.#checks.keys())
      if (!keys.has(candidate)) this.#checks.delete(candidate);
    return changed;
  }

  async embed(
    revision: Revision,
    texts: readonly string[],
  ): Promise<readonly Float32Array[]> {
    if (revision.target.kind !== 'local')
      throw new Error('Invalid local target');
    const { dimension } = embeddingSettings.parse(revision.settings);
    const evidence = this.#checks.get(
      key(revision.target, revision.id, dimension),
    )?.evidence;
    if (!evidence || (await fileIdentity(evidence.path)) !== evidence.identity)
      throw new Error('Local artifact changed');
    const result = await this.runtime
      .forArtifact(evidence.path, evidence.identity, evidence.dimension)
      .embed(texts);
    if ((await fileIdentity(evidence.path)) !== evidence.identity)
      throw new Error('Local artifact changed');
    return result;
  }

  async close(): Promise<void> {
    this.#abort.abort();
    try {
      await this.#polling;
    } finally {
      await this.runtime.dispose();
    }
  }
}
