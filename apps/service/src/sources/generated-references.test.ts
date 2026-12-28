import { expect, test, vi } from 'vitest';
import {
  generatedBatch,
  generatedReferenceFixture,
} from './generated-references.test-support.js';

const citation = 'Ask [model-authored identity](ac-ref:r1) about **rollout**.';

test('keeps an unenriched account citation and presents a personal rename without regeneration', async () => {
  const calls = vi.fn(() => generatedBatch(citation));
  const f = generatedReferenceFixture(
    () => async (_job, task, _prompt, schema) => ({
      kind: 'result',
      value: schema.parse(calls()),
      provenance: {
        task,
        provider: 'fake',
        model: 'fake',
        profileId: 'stronger',
        profileRevision: 1,
      },
    }),
  );
  try {
    const id = f.post(1);
    const address = f.address(id);
    f.jobs.start();
    await f.turn();
    const before = f.read(address);
    const stored = 'Ask [@someone](' + f.destination + ') about **rollout**.';
    expect(before).toMatchObject({
      state: 'set',
      value: stored,
      provenance: {
        computedAt: expect.any(Number),
        details: {
          messagesRead: [{ id, version: 1 }],
          coverage: {
            excerpts: [
              { id, bodyRevision: { kind: 'original', observation: 1 } },
            ],
          },
        },
      },
    });
    expect(f.fts(address)).toBe('Ask @someone about rollout.');
    expect(f.search('rollout')).toHaveLength(1);
    const exact = new URL(
      stored.slice(stored.indexOf('(') + 1, stored.indexOf(')')),
    );
    expect(exact.host).toBe('accounts');
    expect(exact.pathname).toBe('/' + f.account);
    const present = () =>
      f.db.read((db) =>
        f.participants.accountReferenceLabel(
          db,
          f.sourceId,
          f.viewer,
          exact.pathname.slice(1),
        ),
      );
    expect(present()).toBe('@someone');

    f.db.transaction((tx) =>
      f.participants.setAccountReferenceLabel(
        tx,
        f.sourceId,
        f.viewer,
        f.account,
        'Priya',
      ),
    );
    expect(present()).toBe('Priya');
    expect(
      f.db.read((db) =>
        f.participants.accountReferenceLabel(
          db,
          f.sourceId,
          f.viewer,
          f.denied,
        ),
      ),
    ).toBeUndefined();
    await f.turn();
    expect(calls).toHaveBeenCalledOnce();
    expect(f.read(address)).toEqual(before);
    expect(f.fts(address)).toBe('Ask @someone about rollout.');
    expect(f.search('Priya')).toHaveLength(0);
    expect(f.search('rollout')).toHaveLength(1);
  } finally {
    await f.stop();
  }
});

test('account-only revocation withdraws the projected wording across regain', async () => {
  const held = Promise.withResolvers<void>();
  let calls = 0;
  const f = generatedReferenceFixture(
    () => async (_job, task, _prompt, schema) => {
      if (++calls === 2) await held.promise;
      return {
        kind: 'result',
        value: schema.parse(
          generatedBatch(calls === 1 ? citation : 'Late [citation](ac-ref:r1)'),
        ),
        provenance: {
          task,
          provider: 'fake',
          model: 'fake',
          profileId: 'stronger',
          profileRevision: 1,
        },
      };
    },
  );
  try {
    const id = f.post(1);
    const address = f.address(id);
    f.jobs.start();
    await f.turn();
    expect(f.fts(address)).toBe('Ask @someone about rollout.');
    f.post(2);
    await f.turn();
    expect(calls).toBe(2);
    const access = (visible: boolean, sequence: number) =>
      f.db.transaction((tx) =>
        f.records.accountAccess(tx, f.account, 'local', visible, {
          kind: 'snapshot',
          sequence,
        }),
      );
    access(false, 1);
    const pending = { state: 'pending', provenance: null };
    expect(f.read(address)).toMatchObject(pending);
    expect(f.fts(address)).toBeUndefined();
    expect(f.search('rollout')).toEqual([]);
    expect(f.publicRow(address)).toMatchObject({
      kind: 'row',
      row: {
        messages: expect.arrayContaining([expect.objectContaining({ id })]),
      },
    });

    access(true, 2);
    // Re-capture a current permit to prove regain advanced the epoch rather than
    // merely leaving the old permit unavailable until after the result arrived.
    f.db.transaction((tx) =>
      expect(
        f.participants.captureAccountReference(
          tx,
          f.sourceId,
          f.viewer,
          f.account,
        ),
      ).toHaveLength(2),
    );
    held.resolve();
    await f.turn();
    expect(calls).toBe(2);
    expect(f.read(address)).toMatchObject(pending);
    expect(f.fts(address)).toBeUndefined();
    expect(f.search('Late')).toEqual([]);
  } finally {
    held.resolve();
    await f.stop();
  }
});

test('an unenriched account keeps its exact ask link across a personal rename', async () => {
  const calls = vi.fn();
  const f = generatedReferenceFixture(
    () => async () => {
      throw new Error('Unexpected conversation model call');
    },
    async (_job, prompt, schema) => {
      const { messages } = JSON.parse(prompt.split('\n').at(-1)!) as {
        messages: { id: string; author: string; text: string }[];
      };
      calls(prompt);
      const [{ id, author, text }] = messages as [(typeof messages)[number]];
      expect(text).toContain('[account](ac-ref:r1)');
      expect(text).not.toContain('accomplice://');
      return {
        kind: 'result',
        value: schema.parse({
          outstanding: [
            {
              kind: 'action',
              askerId: author,
              introducingMessageId: id,
              supportingMessageIds: [id],
              text: citation,
              existingAskId: null,
            },
          ],
          handled: [],
        }),
        provenance: {
          task: 'asks',
          provider: 'fake',
          model: 'fake',
          profileId: 'fast',
          profileRevision: 1,
        },
      };
    },
  );
  try {
    const id = f.post(1);
    const address = f.address(id);
    f.jobs.start();
    await vi.advanceTimersByTimeAsync(6_000);
    const saved = f.asks(address);
    expect(saved).toMatchObject({
      state: 'set',
      value: [
        {
          id: expect.any(String),
          text: 'Ask [@someone](' + f.destination + ') about **rollout**.',
        },
      ],
    });
    const label = () =>
      f.db.read((db) =>
        f.participants.accountReferenceLabel(
          db,
          f.sourceId,
          f.viewer,
          f.account,
        ),
      );
    expect(label()).toBe('@someone');
    f.db.transaction((tx) =>
      f.participants.setAccountReferenceLabel(
        tx,
        f.sourceId,
        f.viewer,
        f.account,
        'Priya',
      ),
    );
    expect(label()).toBe('Priya');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(f.asks(address)).toEqual(saved);
    expect(calls).toHaveBeenCalledOnce();
  } finally {
    await f.stop();
  }
});
