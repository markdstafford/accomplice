/// <reference lib="es2024.promise" />
import { createHash } from 'node:crypto';
import { mkdtemp, open, readFile, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { checksumPath, ModelDownload, sha256File } from './download.js';
import { LlamaRuntime } from './llama.js';
import { LocalModels } from './local.js';
import {
  defaultEmbeddingModel,
  defaultLocal,
  type Revision,
} from '@accomplice/ai';

const directories: string[] = [];
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'embeddings-'));
  directories.push(dir);
  const contents = 'synthetic embedding artifact';
  const sha256 = createHash('sha256').update(contents).digest('hex');
  const pin = {
    repository: 'Test/Model',
    revision: 'a'.repeat(40),
    fileName: 'model.gguf',
    sha256,
    bytes: contents.length,
  };
  const path = checksumPath(dir, sha256);
  const part = path + '.part';
  return { dir, contents, pin, path, part };
}
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(
    directories.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

test('matches strong ETag and range offset, deduplicates and publishes only after checksum', async () => {
  const { dir, pin, contents, path, part } = await fixture();
  await writeFile(part, contents.slice(0, 4));
  await writeFile(part + '.etag', '"identity"');
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    expect(init?.headers).toEqual({
      Range: 'bytes=4-',
      'If-Range': '"identity"',
    });
    return new Response(contents.slice(4), {
      status: 206,
      headers: {
        etag: '"identity"',
        'content-range': 'bytes 4-' + (pin.bytes - 1) + '/' + pin.bytes,
      },
    });
  });
  const manager = new ModelDownload(dir, pin, fetcher);
  const signal = new AbortController().signal;
  const pending = manager.ensure(signal);
  expect(manager.ensure(signal)).toBe(pending);
  expect(await pending).toBe(path);
  expect(await readFile(path, 'utf8')).toBe(contents);
  expect(manager.status).toEqual({
    bytesPerSecond: null,
    state: 'verified',
    bytesReceived: pin.bytes,
    totalBytes: pin.bytes,
    reason: null,
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('restarts on invalid resume, backs off on transport errors and refuses wrong bytes', async () => {
  const { dir, pin, contents, part, path } = await fixture();
  await writeFile(part, 'partial');
  await writeFile(part + '.etag', '"identity"');
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response('wrong-range', {
        status: 206,
        headers: {
          etag: '"another"',
          'content-range': 'bytes 1-11/12',
        },
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response('x'.repeat(pin.bytes)))
    .mockResolvedValueOnce(new Response(contents));
  let now = 1000;
  const manager = new ModelDownload(dir, pin, fetcher, { now: () => now });
  const signal = new AbortController().signal;
  expect(await manager.ensure(signal)).toBeNull();
  expect(manager.status).toMatchObject({
    state: 'retrying',
    reason: 'transport',
  });
  expect(fetcher.mock.calls[1]?.[1]?.headers).toEqual({});
  await manager.ensure(signal);
  expect(fetcher).toHaveBeenCalledTimes(2);
  now += 1000;
  expect(await manager.ensure(signal)).toBeNull();
  expect(manager.status).toMatchObject({
    state: 'retrying',
    reason: 'checksum-mismatch',
  });
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(part)).rejects.toMatchObject({ code: 'ENOENT' });
  now += 2000;
  expect(await manager.ensure(signal)).toBe(path);
  expect(fetcher.mock.calls[3]?.[1]?.headers).toEqual({});
  expect(await readFile(path, 'utf8')).toBe(contents);
});

test('without a fetch transport a missing managed file leaves storage untouched', async () => {
  const { dir, pin } = await fixture();
  const models = join(dir, 'models');
  const manager = new ModelDownload(models, pin);
  expect(await manager.ensure(new AbortController().signal)).toBeNull();
  expect(manager.status.state).toBe('not-started');
  await expect(stat(models)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('the managed download uses the publisher commit, not a floating model URL', async () => {
  const { dir } = await fixture();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(null, { status: 503 }));
  const models = join(dir, 'models');
  const manager = new ModelDownload(models, defaultEmbeddingModel, fetcher);
  expect(await manager.ensure(new AbortController().signal)).toBeNull();
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    'https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/370f27d7550e0def9b39c1f16d3fbaa13aa67728/Qwen3-Embedding-0.6B-f16.gguf',
    expect.objectContaining({ credentials: 'omit' }),
  );
  expect(manager.status.totalBytes).toBe(1197629632);
  await expect(stat(models)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('refuses an existing file if its size contradicts the pin', async () => {
  const { dir, pin, contents, path } = await fixture();
  await writeFile(path, contents);
  const fetcher = vi.fn<typeof fetch>();
  const manager = new ModelDownload(
    dir,
    { ...pin, bytes: pin.bytes + 1 },
    fetcher,
  );
  expect(await manager.ensure(new AbortController().signal)).toBeNull();
  expect(manager.status).toMatchObject({
    state: 'retrying',
    reason: 'checksum-mismatch',
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('opens once, preserves order, serializes per pin, evicts only after idle', async () => {
  vi.useFakeTimers();
  const dispose = vi.fn(async () => undefined);
  let inFlight = 0;
  const open = vi.fn(async () => ({
    dimension: 2,
    dispose,
    embed: async (value: string) => {
      expect(++inFlight).toBe(1);
      await Promise.resolve();
      inFlight--;
      return value === 'a' ? [2, 0] : [0, 3];
    },
  }));
  const runtime = new LlamaRuntime(100, open);
  const engine = runtime.forArtifact('fixture', 'pin', 2);
  const [one, two] = await Promise.all([
    engine.embed(['a', 'b']),
    engine.embed(['b']),
  ]);
  expect(one).toEqual([new Float32Array([1, 0]), new Float32Array([0, 1])]);
  expect(two).toEqual([new Float32Array([0, 1])]);
  expect(open).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(101);
  expect(dispose).toHaveBeenCalledTimes(1);
  await runtime.dispose();
});

test('file identity and exact immutable revision fence cached model evidence', async () => {
  const { contents, path, dir, pin } = await fixture();
  await writeFile(path, contents);
  const runtime = new LlamaRuntime(1000, async () => ({
    dimension: 1024,
    dispose: async () => undefined,
    embed: async () => [1, ...Array<number>(1023).fill(0)],
  }));
  const models = new LocalModels(dir, runtime);
  const target = { ...defaultLocal.target, checksum: 'sha256:' + pin.sha256 };
  const revision: Revision = {
    ...defaultLocal,
    target,
    id: 'local:2',
    profileId: 'local',
    revisionNumber: 2,
    endpointId: null,
    createdAtMs: 0,
    name: 'Fixture',
  };
  const status = () => models.validator.check(target, revision).status;
  expect(status()).toBe('pending-download');
  expect(await models.poll([revision])).toBe(true);
  expect(status()).toBe('valid');
  expect(
    models.validator.check(target, { ...revision, id: 'local:3' }).status,
  ).toBe('pending-download');
  expect((await models.embed(revision, ['example']))[0]?.[0]).toBe(1);
  await writeFile(path, 'different');
  expect(status()).toBe('pending-download');
  await expect(models.embed(revision, ['example'])).rejects.toThrow(
    'Local artifact changed',
  );
  await models.poll([revision]);
  expect(status()).toBe('invalid');
  await models.close();
});

test('preflights initial and resumed transfers and rechecks a full response before truncating', async () => {
  const { dir, pin, contents, part } = await fixture();
  const headroom = 128 * 1024 * 1024;
  let capacity = headroom + pin.bytes - 4;
  let now = 0;
  const fetcher = vi.fn<typeof fetch>(async () => new Response(contents));
  const manager = new ModelDownload(dir, pin, fetcher, {
    now: () => now,
    usableBytes: async () => capacity,
  });
  const signal = new AbortController().signal;
  expect(await manager.ensure(signal)).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  expect(manager.status).toMatchObject({
    state: 'retrying',
    reason: 'insufficient-space',
    bytesPerSecond: null,
  });
  await writeFile(part, contents.slice(0, 4));
  await writeFile(part + '.etag', '"resume"');
  now += 1000;
  expect(await manager.ensure(signal)).toBeNull();
  expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({
    Range: 'bytes=4-',
    'If-Range': '"resume"',
  });
  expect(manager.status).toMatchObject({
    state: 'retrying',
    reason: 'insufficient-space',
    bytesReceived: 0,
  });
  expect(await readFile(part, 'utf8')).toBe(contents.slice(0, 4));
  now += 2000;
  capacity += 4;
  expect(await manager.ensure(signal)).toBe(checksumPath(dir, pin.sha256));
});

test('a new process verifies the existing file while same-identity use avoids hashing or fetching', async () => {
  const { dir, pin, path, contents } = await fixture();
  await writeFile(path, contents);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const hash = vi.fn(async (path: string, signal?: AbortSignal) => {
    entered.resolve();
    await release.promise;
    return sha256File(path, signal);
  });
  const fetcher = vi.fn<typeof fetch>();
  const manager = new ModelDownload(dir, pin, fetcher, { hash });
  const signal = new AbortController().signal;
  const setup = manager.ensure(signal);
  await entered.promise;
  expect(manager.status).toMatchObject({
    state: 'verifying',
    bytesPerSecond: null,
  });
  release.resolve();
  expect(await setup).toBe(path);
  expect(await manager.ensure(signal)).toBe(path);
  expect(hash).toHaveBeenCalledOnce();
  await writeFile(path, contents);
  expect(await manager.ensure(signal)).toBe(path);
  expect(hash).toHaveBeenCalledTimes(2);
  expect(fetcher).not.toHaveBeenCalled();
});

test('partial writes account only for new bytes and preserve a resume after disk exhaustion', async () => {
  const { dir, pin, contents, part, path } = await fixture();
  await writeFile(part, contents.slice(0, 4));
  await writeFile(part + '.etag', '"resume"');
  let now = 10;
  const response = (offset: number) =>
    new Response(contents.slice(offset), {
      status: 206,
      headers: {
        etag: '"resume"',
        'content-range':
          'bytes ' + offset + '-' + (pin.bytes - 1) + '/' + pin.bytes,
      },
    });
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response(4))
    .mockResolvedValueOnce(response(7));
  let captured: ModelDownload['status'] | undefined;
  let inject = true;
  const manager = new ModelDownload(dir, pin, fetcher, {
    now: () => now,
    openPartial: async (...args) => {
      const file = await open(...args);
      if (!inject) return file;
      const write = file.write.bind(file);
      let writes = 0;
      Object.defineProperty(file, 'write', {
        value: async (data: Uint8Array) => {
          if (writes++ === 0) {
            now += 1000;
            return write(data.subarray(0, 3));
          }
          captured = manager.status;
          throw Object.assign(new Error('Disk is full'), { code: 'ENOSPC' });
        },
      });
      return file;
    },
  });
  const signal = new AbortController().signal;
  expect(await manager.ensure(signal)).toBeNull();
  expect(captured).toMatchObject({
    state: 'downloading',
    bytesReceived: 7,
    bytesPerSecond: 3,
  });
  expect(manager.status).toMatchObject({
    state: 'retrying',
    reason: 'insufficient-space',
    bytesReceived: 7,
    bytesPerSecond: null,
  });
  expect(await readFile(part, 'utf8')).toBe(contents.slice(0, 7));
  inject = false;
  now += 1000;
  expect(await manager.ensure(signal)).toBe(path);
  expect(fetcher.mock.calls[1]?.[1]?.headers).toEqual({
    Range: 'bytes=7-',
    'If-Range': '"resume"',
  });
});

test.each(['runtime-unavailable', 'dimension-mismatch'] as const)(
  'a checksum-valid file survives %s and cannot be used for embeddings',
  async (reason) => {
    const { contents, path, dir, pin } = await fixture();
    await writeFile(path, contents);
    const fetcher = vi.fn<typeof fetch>();
    const runtime = new LlamaRuntime(1000, async () => {
      if (reason === 'runtime-unavailable')
        throw new Error('Runtime unavailable');
      return {
        dimension: 2,
        dispose: async () => undefined,
        embed: async () => [1, 0],
      };
    });
    const models = new LocalModels(dir, runtime, pin, fetcher);
    const revision: Revision = {
      ...defaultLocal,
      target: {
        ...defaultLocal.target,
        checksum: 'sha256:' + pin.sha256,
        fileName: pin.fileName,
      },
      id: 'local:2',
      profileId: 'local',
      revisionNumber: 2,
      endpointId: null,
      createdAtMs: 0,
      name: 'Fixture',
    };
    try {
      await models.poll([revision]);
      expect(models.download).toMatchObject({ state: 'failed', reason });
      expect(
        models.validator.check(
          revision.target as typeof defaultLocal.target,
          revision,
        ).status,
      ).toBe('invalid');
      await expect(models.embed(revision, ['synthetic'])).rejects.toThrow();
      await models.poll([revision]);
      expect(fetcher).not.toHaveBeenCalled();
      expect(await readFile(path, 'utf8')).toBe(contents);
    } finally {
      await models.close();
    }
  },
);
