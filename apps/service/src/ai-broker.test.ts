import { ApplicationDatabase } from '@accomplice/store';
import { resolveTask } from '@accomplice/ai';
import { expect, test, vi } from 'vitest';
import { broker, type DispatchDatabase } from './ai-broker.js';
import { StorageUnavailable } from './database-client.js';
import { installGroupingRoute } from './grouping.test-support.js';

test('temporary credential failure reports scoped readiness before dispatch or usage', async () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    db.transaction((tx) => installGroupingRoute(tx));
    const selected = db.read((reader) => resolveTask(reader, 'attention'));
    if (selected.status !== 'ready') throw new Error('Fixture route not ready');
    const aiInspect = vi.fn<DispatchDatabase['aiInspect']>().mockResolvedValue({
      status: 'inspect',
      value: {
        revision: selected.revision,
        endpointVersion: 1,
        credential: {
          id: 'fixture-key',
          version: 1,
          secretRef: 'ai:fixture-key',
        },
        nativeSchema: null,
      },
    });
    const aiBegin = vi
      .fn<DispatchDatabase['aiBegin']>()
      .mockResolvedValue({ status: 'stopped' });
    const readAi = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new StorageUnavailable())
      .mockResolvedValueOnce('synthetic-key-not-for-a-provider');
    const fetch = vi.fn();
    const unavailable = vi.fn(async () => {});
    const call = broker({ aiInspect, aiBegin }, { readAi }, fetch, unavailable);
    const request = {
      id: 'fixture-call',
      task: 'attention',
      revisionId: selected.revision.id,
      job: {
        id: 1,
        key: 'fixture-job',
        attemptId: 'fixture-attempt',
        lastTriggerSeq: 1,
      },
      inference: { kind: 'language', prompt: 'Synthetic', jsonSchema: {} },
    } as const;
    const signal = new AbortController().signal;

    expect(await call(request, signal)).toEqual({
      status: 'credential-unavailable',
      credential: { id: 'fixture-key', version: 1 },
    });
    expect(aiBegin).not.toHaveBeenCalled();
    expect(unavailable).toHaveBeenCalledExactlyOnceWith({
      id: 'fixture-key',
      version: 1,
    });
    expect(await call(request, signal)).toEqual({ status: 'stopped' });
    expect(aiBegin).toHaveBeenCalledOnce();
    expect(aiBegin).toHaveBeenCalledWith(
      expect.objectContaining({
        observed: {
          keyPresent: true,
          endpointVersion: 1,
          credentialVersion: 1,
        },
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});
