import { Lifecycle, registerLifecycleTuning } from '@accomplice/lifecycle';
import { generatedAimWait } from '@accomplice/conversations';
import { sql } from 'drizzle-orm';
import { blocked } from '@accomplice/jobs';
import { expect, test, vi } from 'vitest';
import {
  generatedBatch,
  generatedReferenceFixture,
} from './sources/generated-references.test-support.js';

const provenance = {
  profileId: 'fixture',
  profileRevision: 1,
  identity: 'fixture-model',
};
const route = { ...provenance, made: () => true };

const outcomeChecks =
  (
    onSend: (prompt: string) => void,
  ): NonNullable<Parameters<typeof generatedReferenceFixture>[3]> =>
  ({ db, records, jobs, properties, conversations, config, registry }) => {
    registerLifecycleTuning(registry);
    conversations.observeProjection(
      new Lifecycle(db, properties, jobs, config, records, {
        author: () => undefined,
        now: Date.now,
        priority: () => 0,
        generatedOutcome: true,
        propertiesOutstanding: (reader, address) =>
          conversations.hasGeneratedPropertiesObligation(reader, address),
        selectRoute: () => route,
        prepareProjection: (tx, viewer) =>
          conversations.prepareProjection(tx, viewer),
        fetchOriginal: async () => ({ status: 'retryable' }),
        reconsider: () => {},
        async generate(_job, prompt, schema) {
          onSend(prompt);
          return {
            kind: 'result',
            value: schema.parse({ verdict: 'unsettled', witnesses: [] }),
            provenance: {
              ...provenance,
              task: 'outcome-evidence',
              model: 'fixture',
              provider: 'fake',
            },
          };
        },
      }),
    );
  };

test('outcome waits for current details, falls back only on a provider wait and corrects a changed aim once', async () => {
  let detailsRevision = 1;
  let aim = 'Find a venue';
  let summary = 'Planning started.';
  let detailsWait: string | undefined;
  const calls: string[] = [];
  const f = generatedReferenceFixture(
    () => async (_job, task, _prompt, schema) => {
      if (detailsWait) return blocked(detailsWait);
      return {
        kind: 'result',
        value: schema.parse({ ...generatedBatch(summary), outcome: aim }),
        provenance: {
          ...provenance,
          profileRevision: detailsRevision,
          task,
          model: 'fixture',
          provider: 'fake',
        },
      };
    },
    undefined,
    {
      selectRoute: () => ({
        ...route,
        profileRevision: detailsRevision,
        made: ({ profileRevision }) => profileRevision === detailsRevision,
      }),
    },
    outcomeChecks((prompt) =>
      calls.push(
        (JSON.parse(prompt.split('\n').at(-1)!) as { outcome: string }).outcome,
      ),
    ),
  );
  try {
    f.jobs.start();
    const address = f.address(f.post(1));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toEqual(['Find a venue']);

    detailsWait = 'ai-daily-limit';
    f.post(2);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(calls).toEqual(['Find a venue']);
    aim = 'Book the hall';
    detailsWait = undefined;
    f.db.transaction((tx) => f.jobs.unblock(tx, 'ai-daily-limit'));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toEqual(['Find a venue', 'Book the hall']);

    detailsWait = 'ai-connection-paused:fixture';
    f.post(3);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toEqual(['Find a venue', 'Book the hall', 'Book the hall']);
    detailsWait = undefined;
    aim = 'Confirm booking';
    f.db.transaction((tx) =>
      f.jobs.unblock(tx, 'ai-connection-paused:fixture'),
    );
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toEqual([
      'Find a venue',
      'Book the hall',
      'Book the hall',
      'Confirm booking',
    ]);

    detailsRevision++;
    summary = 'The hall is ready.';
    f.db.transaction((tx) =>
      f.jobs.enqueue(tx, {
        type: 'conversations.conversation-properties',
        key: 'conversations.conversation-properties:' + address,
        payload: { address },
      }),
    );
    await vi.advanceTimersByTimeAsync(3_000);
    expect(f.read(address)).toMatchObject({ value: summary });
    expect(calls).toHaveLength(4);
  } finally {
    await f.stop();
  }
});

test('a details reply refused after referenced-account loss wakes the outcome', async () => {
  const reply = Promise.withResolvers<void>();
  const detailsSent = vi.fn();
  const outcomeSent = vi.fn();
  const f = generatedReferenceFixture(
    () => async (_job, task, prompt, schema) => {
      detailsSent(prompt);
      await reply.promise;
      return {
        kind: 'result',
        value: schema.parse(generatedBatch('Ask [account](ac-ref:r1).')),
        provenance: { ...provenance, task, model: 'fixture', provider: 'fake' },
      };
    },
    undefined,
    { selectRoute: () => route },
    outcomeChecks(outcomeSent),
  );
  try {
    const address = f.address(f.post(1));
    f.jobs.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(detailsSent).toHaveBeenCalledOnce();
    expect(detailsSent.mock.calls[0]![0]).toContain('ac-ref:r1');
    const waiting = () =>
      f.db.read((r) =>
        r.get(sql`
      SELECT 1 FROM jobs WHERE state = 'blocked' AND blocked_reason = ${generatedAimWait(address)}
    `),
      );
    expect(waiting()).toBeTruthy();
    expect(outcomeSent).not.toHaveBeenCalled();
    f.db.transaction((tx) =>
      f.records.accountAccess(tx, f.account, 'local', false, {
        kind: 'snapshot',
        sequence: 1,
      }),
    );
    expect(waiting()).toBeTruthy();
    reply.resolve();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(waiting()).toBeUndefined();
    expect(outcomeSent).toHaveBeenCalledOnce();
    expect(f.read(address)).toMatchObject({
      state: 'pending',
      provenance: null,
    });
  } finally {
    reply.resolve();
    await f.stop();
  }
});
