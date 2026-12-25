import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Jobs } from '@accomplice/jobs';
import { ApplicationDatabase } from '@accomplice/store';
import { expect, test } from 'vitest';
import { AiCheckRetries } from './ai-check-retry.js';
import { callBasis } from './ai-runtime.js';
import { aiCheckRetry } from './schema/ai-check-retry.js';
import type { CallRequest } from './ai-jobs.js';

test('a restart at each unanswered phase preserves the capped deadline without counting missed slots', () => {
  const directory = mkdtempSync(join(tmpdir(), 'accomplice-ai-retry-'));
  const filename = join(directory, 'fixture.sqlite');
  const hour = 3_600_000;
  let time = 1000;
  const inference = {
    kind: 'language',
    prompt: 'Synthetic input',
    jsonSchema: {},
  } as const;
  const owner = {
    id: 1,
    key: 'fixture:bot',
    attemptId: 'first',
    lastTriggerSeq: 7,
  };
  try {
    for (const [phase, expectedHours] of [
      0, 1, 2, 4, 8, 16, 24, 24,
    ].entries()) {
      const db = new ApplicationDatabase(filename);
      try {
        db.migrate();
        const retries = new AiCheckRetries(new Jobs(db), () => time);
        retries.register();
        const revisionId = phase < 2 ? 'original' : 'other-route';
        const job = { ...owner, attemptId: 'attempt-' + phase };
        const work: CallRequest = {
          id: 'send-' + phase,
          job,
          revisionId,
          task: 'attention',
          inference,
          basis: callBasis(job, 'attention', revisionId, inference),
        };
        const sentAt = time;
        db.transaction((tx) => {
          // Model a due release; there is one admitted send even after missing
          // multiple previous retry times while the process was stopped.
          const admitted = retries.start(
            tx,
            work,
            'fixture-endpoint',
            'generation',
            1,
          );
          expect(admitted?.phase).toBe(Math.min(phase, 6));
          time += 1200;
          retries.finish(tx, work, {
            kind: 'unanswered',
            reason: 'connection',
          });
        });
        const row = db.read((snapshot) =>
          snapshot.select().from(aiCheckRetry).all(),
        );
        expect(row).toMatchObject([
          {
            phase: Math.min(phase + 1, 6),
            sentAt,
            dueAt: sentAt + hour * expectedHours,
            state: 'waiting',
            callId: null,
            attempt: null,
          },
        ]);
        time = sentAt + hour * (expectedHours + 30);
      } finally {
        db.close();
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
