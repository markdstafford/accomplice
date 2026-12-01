import { Jobs } from '@accomplice/jobs';
import { ApplicationDatabase } from '@accomplice/store';
import { expect, test, vi } from 'vitest';
import { AiDispatchWriter, type CallRequest } from './ai-jobs.js';

test('final AI admission parks a claimed job if the source closes after inspection', async () => {
  const database = new ApplicationDatabase(':memory:');
  try {
    database.migrate();
    const jobs = new Jobs(database);
    vi.spyOn(jobs, 'ownsAttempt').mockReturnValue(true);
    const writer = new AiDispatchWriter(database, jobs);
    const request: CallRequest = {
      id: 'test-call',
      job: {
        id: 1,
        key: 'test-job',
        attemptId: 'test-attempt',
        lastTriggerSeq: 1,
      },
      task: 'conversation-summary',
      revisionId: 'test-revision',
      inference: { kind: 'language', prompt: 'synthetic', jsonSchema: {} },
    };
    let held = false;
    const reason = 'conversation-source-held:synthetic';
    const dispatchBlock = vi.fn(() => (held ? reason : undefined));
    const response = await writer.dispatch(
      request,
      new AbortController().signal,
      {
        accessIntact: () => true,
        notSuperseded: () => true,
        inputsUnchanged: () => true,
        dispatchBlock,
      },
      async () => {
        // This models the liveness change while the broker waits for credentials.
        expect(held).toBe(false);
        held = true;
        const result = writer.begin({
          request,
          observed: {
            endpointVersion: 1,
            credentialVersion: 1,
            keyPresent: true,
          },
        });
        if (result.status !== 'blocked')
          throw new Error('Expected blocked admission');
        return result;
      },
    );
    expect(response).toEqual({ status: 'blocked', reason });
    expect(dispatchBlock).toHaveBeenCalledOnce();
  } finally {
    database.close();
  }
});
