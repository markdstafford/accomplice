import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';

export type DownloadStatus = {
  state:
    | 'not-started'
    | 'downloading'
    | 'verifying'
    | 'verified'
    | 'retrying'
    | 'failed';
  bytesReceived: number;
  totalBytes: number | null;
  reason:
    | 'transport'
    | 'checksum-mismatch'
    | 'runtime-unavailable'
    | 'dimension-mismatch'
    | 'storage'
    | null;
};
export const initialDownload: DownloadStatus = {
  state: 'not-started',
  bytesReceived: 0,
  totalBytes: null,
  reason: null,
};

export interface ArtifactPin {
  repository: string;
  revision: string;
  fileName: string;
  sha256: string;
  bytes: number | null;
}

export function checksumPath(directory: string, sha256: string): string {
  if (!/^[a-f0-9]{64}$/.test(sha256))
    throw new Error('Invalid artifact checksum');
  return join(directory, sha256 + '.gguf');
}

function artifactUrl(pin: ArtifactPin): string {
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(pin.repository) ||
    pin.repository.split('/').some((part) => part === '.' || part === '..') ||
    !/^[a-f0-9]{40}$/.test(pin.revision) ||
    !/^[\w.-]+\.gguf$/.test(pin.fileName) ||
    (pin.bytes !== null && (!Number.isSafeInteger(pin.bytes) || pin.bytes <= 0))
  )
    throw new Error('Invalid artifact pin');
  return (
    'https://huggingface.co/' +
    pin.repository +
    '/resolve/' +
    pin.revision +
    '/' +
    pin.fileName
  );
}

export function fileIdentity(path: string): Promise<string | null> {
  return stat(path, { bigint: true }).then(
    (file) =>
      file.isFile()
        ? [file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(':')
        : null,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    },
  );
}

export async function sha256File(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, signal ? { signal } : {}))
    hash.update(chunk);
  return hash.digest('hex');
}

const etag = (value: string | null) =>
  value !== null && /^"[^"\r\n]+"$/.test(value) ? value : null;
const count = (value: string | null) =>
  value !== null && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value)
    : null;
class Transport extends Error {}

export class ModelDownload {
  #state = initialDownload;
  #inFlight: Promise<string | null> | undefined;
  #failures = 0;
  #retryAt = 0;
  #verifiedIdentity: string | undefined;
  constructor(
    private readonly directory: string,
    private readonly pin: ArtifactPin,
    private readonly fetchArtifact?: typeof fetch,
    private readonly now: () => number = Date.now,
  ) {}
  get status(): DownloadStatus {
    return { ...this.#state };
  }
  get verifiedIdentity(): string | undefined {
    return this.#verifiedIdentity;
  }

  ensure(signal: AbortSignal): Promise<string | null> {
    if (this.#state.state === 'failed' || this.now() < this.#retryAt)
      return Promise.resolve(null);
    return (this.#inFlight ??= this.#download(signal).finally(() => {
      this.#inFlight = undefined;
    }));
  }

  async #download(signal: AbortSignal): Promise<string | null> {
    const final = checksumPath(this.directory, this.pin.sha256);
    const partial = final + '.part';
    const marker = partial + '.etag';
    const update = (
      state: DownloadStatus['state'],
      bytesReceived: number,
      totalBytes: number | null,
    ) => {
      this.#state = { state, bytesReceived, totalBytes, reason: null };
    };
    try {
      const existing = await fileIdentity(final);
      if (existing !== null) {
        if (existing === this.#verifiedIdentity) return final;
        const { size } = await stat(final);
        update('verifying', size, this.pin.bytes);
        if (
          (this.pin.bytes !== null && size !== this.pin.bytes) ||
          (await sha256File(final, signal)) !== this.pin.sha256 ||
          (await fileIdentity(final)) !== existing
        )
          return await this.#reject(final);
        this.#verifiedIdentity = existing;
        update('verified', size, size);
        return final;
      }
      const fetchArtifact = this.fetchArtifact;
      if (!fetchArtifact) return null;
      const url = artifactUrl(this.pin);
      let offset = await stat(partial).then(
        (file) => file.size,
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return 0;
          throw error;
        },
      );
      const saved =
        offset > 0
          ? etag(await readFile(marker, 'utf8').catch(() => ''))
          : null;
      const request = async (resume: boolean) => {
        try {
          return await fetchArtifact(url, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]),
            credentials: 'omit',
            headers: resume
              ? { Range: 'bytes=' + offset + '-', 'If-Range': saved! }
              : {},
          });
        } catch {
          throw new Transport();
        }
      };
      update('downloading', saved ? offset : 0, this.pin.bytes);
      let response = await request(saved !== null);
      let total = this.pin.bytes;
      let validRange = false;
      if (saved !== null && response.status === 206) {
        const parts = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
          response.headers.get('content-range') ?? '',
        );
        const reported = count(parts?.[3] ?? null);
        if (
          count(parts?.[1] ?? null) !== offset ||
          reported === null ||
          count(parts?.[2] ?? null) !== reported - 1 ||
          reported <= offset ||
          (total !== null && reported !== total) ||
          etag(response.headers.get('etag')) !== saved
        ) {
          await response.body?.cancel();
          response = await request(false);
        } else {
          total = reported;
          validRange = true;
        }
      } else if (saved !== null && response.status === 416) {
        await response.body?.cancel();
        response = await request(false);
      }
      if (response.status === 200) {
        offset = 0;
        const reported = count(response.headers.get('content-length'));
        if (total !== null && reported !== null && reported !== total) {
          await response.body?.cancel();
          throw new Transport();
        }
        total ??= reported;
      } else if (!validRange) {
        await response.body?.cancel();
        throw new Transport();
      }
      if (!response.body) throw new Transport();
      const reader = response.body.getReader();
      let file: Awaited<ReturnType<typeof open>> | undefined;
      try {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        file = await open(partial, offset ? 'a' : 'w', 0o600);
        const nextEtag = etag(response.headers.get('etag'));
        if (nextEtag) await writeFile(marker, nextEtag, { mode: 0o600 });
        else await rm(marker, { force: true });
        update('downloading', offset, total);
        for (;;) {
          const next = await reader.read().catch(() => {
            throw new Transport();
          });
          if (next.done) break;
          if (
            !Number.isSafeInteger(offset + next.value.length) ||
            (total !== null && offset + next.value.length > total)
          )
            throw new Transport();
          let written = 0;
          while (written < next.value.length) {
            const result = await file.write(next.value, written);
            if (!result.bytesWritten)
              throw new Error('Artifact write did not advance');
            written += result.bytesWritten;
          }
          offset += written;
          update('downloading', offset, total);
        }
        await file.sync();
      } finally {
        await reader.cancel().catch(() => undefined);
        await file?.close();
      }
      if (total !== null && offset !== total) throw new Transport();
      update('verifying', offset, total);
      const seen = await fileIdentity(partial);
      if (
        !seen ||
        (await sha256File(partial, signal)) !== this.pin.sha256 ||
        (await fileIdentity(partial)) !== seen
      ) {
        await rm(marker, { force: true });
        return await this.#reject(partial);
      }
      await rename(partial, final);
      this.#verifiedIdentity = (await fileIdentity(final)) ?? undefined;
      if (!this.#verifiedIdentity)
        throw new Error('Final artifact unavailable');
      await rm(marker, { force: true });
      this.#failures = 0;
      update('verified', offset, offset);
      return final;
    } catch (error) {
      if (signal.aborted) return null;
      if (error instanceof Transport) {
        this.#retryAt =
          this.now() +
          Math.min(300_000, 1000 * 2 ** Math.min(this.#failures++, 9));
        this.#state = {
          ...this.#state,
          state: 'retrying',
          reason: 'transport',
        };
      } else
        this.#state = { ...this.#state, state: 'failed', reason: 'storage' };
      return null;
    }
  }

  async #reject(path: string): Promise<null> {
    await rm(path, { force: true });
    this.#verifiedIdentity = undefined;
    this.#state = {
      ...this.#state,
      state: 'failed',
      reason: 'checksum-mismatch',
    };
    return null;
  }
}
