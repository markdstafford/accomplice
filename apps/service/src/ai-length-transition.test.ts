import { resolveCheck } from '@accomplice/ai';
import { modelInputKey, modelInputWait } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { z } from 'zod';
import { AiCheckRetries } from './ai-check-retry.js';
import { chooseClaude } from './ai-setup.test-support.js';
import { generatedReferenceFixture } from './sources/generated-references.test-support.js';

test('the length transition walks bounded pages and releases only the marked current Claude carriers', async () => {
  const f = generatedReferenceFixture(
    () => async () => ({ kind: 'finished' }),
    undefined,
    { modelConfigured: () => false },
  );
  try {
    chooseClaude(f.db);
    const retries = new AiCheckRetries(f.jobs, Date.now);
    retries.register();
    const address = f.address(f.post(1));
    const selected = f.db.read(
      (db) => resolveCheck(db, 'properties').selected!,
    );
    const seen: number[] = [];
    f.jobs.defineJobType({
      type: 'transition.fixture',
      keyFor: ({ number }) => 'transition.fixture:' + number,
      payload: z.strictObject({ number: z.int() }),
      priorityClass: 'normal',
      debounceMs: 0,
      maxWaitMs: 0,
      retry: { kind: 'never' },
      onLeaseExpired: 'dead',
      handler: (job, { number }) => {
        const current = () => true;
        job.commitIfCurrent(
          {
            accessIntact: current,
            notSuperseded: current,
            inputsUnchanged: current,
          },
          (tx) =>
            f.db.afterCommit(tx, () => {
              seen.push(number);
            }),
        );
      },
    });
    f.db.transaction((tx) => {
      for (let number = 1; number <= 68; number++) {
        const key = 'transition.fixture:' + number;
        const logical = modelInputKey(key);
        const id = f.jobs.enqueue(tx, {
          type: 'transition.fixture',
          key,
          payload: { number },
        });
        tx.db
          .run(sql`UPDATE jobs SET state = ${number === 67 ? 'done' : 'blocked'},
          blocked_reason = ${number === 67 ? null : modelInputWait(logical)} WHERE id = ${id}`);
        tx.db.run(sql`
          INSERT INTO ai_check_retry (
            logical_key,input,basis,revision,task,recipe,check_kind,viewer,source,address,
            destination,binding,generation,job_id,job_key,trigger,sent_at,changed_at,
            batch,phase,mode,state,reason,length_recheck
          )
          SELECT ${logical},'input','basis',${selected.revision.id},'conversation-properties',
            'properties','details',${f.viewer},${f.sourceId},${address},
            ${selected.connection.id},${String(number === 66 ? -1 : selected.connection.activeBinding)},
            0,id,key,last_trigger_seq,0,0,0,0,'initial','stopped','input-too-long',${number === 68 ? 0 : 1}
          FROM jobs WHERE id = ${id}`);
      }
    });
    f.jobs.start();
    await f.turn();
    expect(seen.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 65 }, (_, i) => i + 1),
    );
    expect(
      f.db.read((db) =>
        db.get(
          sql`SELECT count(*) AS n FROM ai_check_retry WHERE length_recheck = 1`,
        ),
      ),
    ).toEqual({ n: 0 });
    expect(
      f.db.read((db) =>
        db.get(
          sql`SELECT count(*) AS n FROM ai_check_retry WHERE state = 'stopped'`,
        ),
      ),
    ).toEqual({ n: 3 });
  } finally {
    await f.stop();
  }
});
