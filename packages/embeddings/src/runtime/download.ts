import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import {
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type DownloadStatus = {
  state:
    | 'not-started'
    | 'downloading'
    | 'verifying'
    | 'verified'
    | 'retrying'
    | 'failed';
  bytesReceived: number;
  bytesPerSecond: number | null;
  totalBytes: number | null;
  reason:
    | 'transport'
    | 'checksum-mismatch'
    | 'runtime-unavailable'
    | 'dimension-mismatch'
    | 'insufficient-space'
    | 'storage'
    | null;
};
export const initialDownload: DownloadStatus = {
  state: 'not-started',
  bytesReceived: 0,
  bytesPerSecond: null,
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
class Retry extends Error {
  constructor(
    readonly reason: 'transport' | 'insufficient-space' | 'checksum-mismatch',
  ) {
    super(reason);
  }
}
const transport = () => new Retry('transport');
const errno = (error: unknown) => (error as NodeJS.ErrnoException)?.code;
async function availableBytes(directory: string): Promise<number> {
  for (;;) {
    try {
      const fs = await statfs(directory);
      return fs.bavail * fs.bsize;
    } catch (error) {
      const parent = dirname(directory);
      if (errno(error) !== 'ENOENT' || parent === directory) throw error;
      directory = parent;
    }
  }
}
const headroom = 128 * 1024 * 1024;

type DownloadDependencies = {
  now?: () => number;
  usableBytes?: typeof availableBytes;
  hash?: typeof sha256File;
  openPartial?: typeof open;
  phase?: (status: DownloadStatus) => void;
};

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
    private readonly deps: DownloadDependencies = {},
  ) {}
  #now() {
    return this.deps.now?.() ?? performance.now();
  }
  #publish(next: DownloadStatus) {
    const changed =
      this.#state.state !== next.state || this.#state.reason !== next.reason;
    this.#state = next;
    if (changed) this.deps.phase?.(next);
  }
  get status(): DownloadStatus {
    return { ...this.#state };
  }
  get verifiedIdentity(): string | undefined {
    return this.#verifiedIdentity;
  }

  get retryInMs(): number | undefined {
    return this.#state.state === 'retrying'
      ? Math.max(0, this.#retryAt - this.#now())
      : undefined;
  }

  ensure(signal: AbortSignal): Promise<string | null> {
    if (this.#state.state === 'failed' || this.#now() < this.#retryAt)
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
      bytesPerSecond: number | null = null,
    ) => {
      this.#publish({
        state,
        bytesReceived,
        totalBytes,
        bytesPerSecond,
        reason: null,
      });
    };
    try {
      const existing = await fileIdentity(final);
      if (existing !== null) {
        if (existing === this.#verifiedIdentity) return final;
        const { size } = await stat(final);
        update('verifying', size, this.pin.bytes);
        const digest =
          this.pin.bytes !== null && size !== this.pin.bytes
            ? null
            : await (this.deps.hash ?? sha256File)(final, signal);
        if ((await fileIdentity(final)) !== existing) return null;
        if (digest !== this.pin.sha256)
          await this.#reject(final, partial, marker);
        this.#verifiedIdentity = existing;
        this.#failures = 0;
        update('verified', size, size);
        return final;
      }
      this.#verifiedIdentity = undefined;
      if (this.#state.state === 'verified' || this.#state.state === 'verifying')
        update('not-started', 0, this.pin.bytes);
      const fetchArtifact = this.fetchArtifact;
      if (!fetchArtifact) return null;
      const url = artifactUrl(this.pin);
      let offset = await stat(partial).then(
        (file) => {
          if (!file.isFile()) throw new Error('Invalid partial file');
          return file.size;
        },
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return 0;
          throw error;
        },
      );
      const saved =
        offset > 0 && (this.pin.bytes === null || offset < this.pin.bytes)
          ? etag(
              await readFile(marker, 'utf8').catch((error: unknown) => {
                if (errno(error) === 'ENOENT') return '';
                throw error;
              }),
            )
          : null;
      const checkSpace = async (bytes: number | null, credit: number) => {
        if (
          (await (this.deps.usableBytes ?? availableBytes)(this.directory)) <
          Math.max(0, (bytes ?? 0) - credit) + headroom
        )
          throw new Retry('insufficient-space');
      };
      const request = async (resume: boolean) => {
        update('downloading', resume ? offset : 0, this.pin.bytes);
        await checkSpace(this.pin.bytes, resume ? offset : 0);
        try {
          return await fetchArtifact(url, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(30 * 60_000)]),
            credentials: 'omit',
            headers: resume
              ? { Range: 'bytes=' + offset + '-', 'If-Range': saved! }
              : {},
          });
        } catch {
          throw transport();
        }
      };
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
        update('downloading', 0, this.pin.bytes);
        const reported = count(response.headers.get('content-length'));
        if (total !== null && reported !== null && reported !== total) {
          await response.body?.cancel();
          await this.#reject(partial, marker);
        }
        total ??= reported;
      } else if (!validRange) {
        await response.body?.cancel();
        throw transport();
      }
      if (!response.body) throw transport();
      const reader = response.body.getReader();
      let file: Awaited<ReturnType<typeof open>> | undefined;
      try {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        await checkSpace(total, offset);
        file = await (this.deps.openPartial ?? open)(
          partial,
          constants.O_CREAT |
            constants.O_WRONLY |
            constants.O_NOFOLLOW |
            constants.O_NONBLOCK |
            (offset ? constants.O_APPEND : constants.O_TRUNC),
          0o600,
        );
        if (!(await file.stat()).isFile())
          throw new Error('Invalid partial file');
        const nextEtag = etag(response.headers.get('etag'));
        if (nextEtag) await writeFile(marker, nextEtag, { mode: 0o600 });
        else await rm(marker, { force: true });
        update('downloading', offset, total);
        const transferStart = this.#now();
        const base = offset;
        for (;;) {
          const next = await reader.read().catch(() => {
            throw transport();
          });
          if (next.done) break;
          if (
            !Number.isSafeInteger(offset + next.value.length) ||
            (total !== null && offset + next.value.length > total)
          )
            throw new Retry('checksum-mismatch');
          let written = 0;
          while (written < next.value.length) {
            const result = await file.write(next.value, written);
            if (!result.bytesWritten)
              throw new Error('Artifact write did not advance');
            written += result.bytesWritten;
            offset += result.bytesWritten;
            const elapsed = this.#now() - transferStart;
            const rate = ((offset - base) * 1000) / elapsed;
            update(
              'downloading',
              offset,
              total,
              elapsed > 0 && Number.isFinite(rate) ? rate : null,
            );
          }
        }
        await file.sync();
      } catch (error) {
        if (!(error instanceof Retry) || error.reason !== 'checksum-mismatch')
          throw error;
        await file?.close();
        file = undefined;
        await this.#reject(partial, marker);
      } finally {
        await reader.cancel().catch(() => undefined);
        await file?.close();
      }
      if (total !== null && offset !== total)
        await this.#reject(partial, marker);
      update('verifying', offset, total);
      const seen = await fileIdentity(partial);
      if (
        !seen ||
        (await (this.deps.hash ?? sha256File)(partial, signal)) !==
          this.pin.sha256 ||
        (await fileIdentity(partial)) !== seen
      )
        await this.#reject(partial, marker);
      await rename(partial, final);
      const promoted = await fileIdentity(final);
      // rename may update ctime. Device, inode, size and mtime must still match.
      if (
        !promoted ||
        promoted.split(':').slice(0, 4).join(':') !==
          seen?.split(':').slice(0, 4).join(':')
      )
        throw new Error('Final artifact changed');
      this.#verifiedIdentity = promoted;
      await rm(marker, { force: true });
      this.#failures = 0;
      update('verified', offset, offset);
      return final;
    } catch (error) {
      if (signal.aborted) return null;
      const reason =
        error instanceof Retry
          ? error.reason
          : errno(error) === 'ENOSPC' || errno(error) === 'EDQUOT'
            ? 'insufficient-space'
            : null;
      if (reason) {
        this.#retryAt =
          this.#now() +
          Math.min(300_000, 1000 * 2 ** Math.min(this.#failures++, 9));
        this.#publish({
          ...this.#state,
          bytesPerSecond: null,
          state: 'retrying',
          reason,
        });
      } else
        this.#publish({
          ...this.#state,
          bytesPerSecond: null,
          state: 'failed',
          reason: 'storage',
        });
      return null;
    }
  }

  async #reject(...paths: string[]): Promise<never> {
    try {
      for (const path of paths) await rm(path, { force: true });
    } catch {
      throw new Error('Could not remove unverified artifact');
    }
    this.#verifiedIdentity = undefined;
    this.#state = { ...this.#state, bytesReceived: 0 };
    throw new Retry('checksum-mismatch');
  }
}
