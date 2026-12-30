import { expect, test, vi } from 'vitest';
import { Jobs } from '@accomplice/jobs';
import { ApplicationDatabase, WriterGateContention } from '@accomplice/store';
import { Embeddings, packageName } from './index.js';

test('exports its workspace package name', () => {
  expect(packageName).toBe('@accomplice/embeddings');
});

test('a contended embeddings wake keeps recovery pending and retries without another notification', async () => {
  vi.useFakeTimers();
  let refuse = false;
  let refusals = 0;
  const db = new ApplicationDatabase(':memory:', Date.now, {
    beforeWrite() {
      if (refuse) {
        refusals++;
        throw new WriterGateContention();
      }
      return () => {};
    },
  });
  const jobs = new Jobs(db);
  const unblock = vi.spyOn(jobs, 'unblock');
  const embeddings = new Embeddings(db, jobs, {
    vectorEnabled: false,
    checkSupport: () => true,
    compute: () => Promise.reject(new Error('Unexpected embedding')),
  });
  try {
    db.migrate();
    refuse = true;
    embeddings.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(refusals).toBeGreaterThan(1);
    expect(unblock).not.toHaveBeenCalled();
    refuse = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(unblock).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'embedding-storage-starting',
    );
    embeddings.wake();
    await vi.advanceTimersByTimeAsync(100);
    expect(unblock).toHaveBeenCalledOnce();
  } finally {
    embeddings.close();
    db.close();
    vi.useRealTimers();
  }
});
