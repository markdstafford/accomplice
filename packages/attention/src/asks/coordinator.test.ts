import { expect, test, vi } from 'vitest';
import { blocked } from '@accomplice/jobs';
import { WriterGateContention } from '@accomplice/store';
import { eq, sql } from 'drizzle-orm';
import {
  deferred,
  evidenceChanges,
  lateEvidence,
  modelFixture,
  viewer,
} from '../model.test-support.js';
import { attentionAsks, attentionAskSupport } from './schema.js';
import { rowState } from './storage.js';

test('absent bodies skip all three model jobs without replacing accepted results', async () => {
  const f = modelFixture();
  try {
    const intro = f.post(1);
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    expect(f.ledger(address)).toMatchObject({ state: 'pending' });
    expect(f.asks).not.toHaveBeenCalled();
    f.body(intro, 'Request a launch date');
    await f.advance();
    const before = f.ledger(address);
    const slot = f.slot(address);
    const snapshot = () =>
      f.db.read((db) => db.select().from(attentionAskSupport).all());
    const support = snapshot();
    expect(before).toMatchObject({ state: 'set' });
    f.body(intro);
    await f.advance();
    expect(f.slot(address)).toEqual(slot);
    f.post(2, undefined, true);
    await f.advance();
    expect(f.asks).toHaveBeenCalledTimes(1);
    expect(f.ledger(address)).toMatchObject({ state: 'set', checking: false });
    expect(f.slot(address).provenance).toMatchObject({
      details: slot.provenance?.details,
      computedAt: slot.provenance?.computedAt,
      support: slot.provenance?.support,
    });
    expect(snapshot()).toEqual(support);
    const after = f.ledger(address);
    if (before.state !== 'set' || after.state !== 'set')
      throw new Error('Expected accepted asks');
    expect(after.value).toEqual(before.value);
  } finally {
    await f.stop();
  }
});

test('an unrunnable reply check clears only its marker once', async () => {
  const f = modelFixture();
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    const reply = f.post(2, undefined, true);
    const owner = () => f.db.read((db) => rowState(db, viewer, address)!);
    expect(owner().triggerId).toBe(reply);
    expect(f.ledger(address).checking).toBe(true);
    await f.advance();
    expect(owner()).toMatchObject({
      pendingGeneration: null,
      triggerJobId: null,
      replyGeneration: 1,
    });
    f.body(reply, '');
    f.body(reply, '');
    await f.advance();
    expect(
      f.asks.mock.calls.filter(([input]) => input.triggeringReply),
    ).toHaveLength(0);
    expect(owner().replyGeneration).toBe(1);
  } finally {
    await f.stop();
  }
});

test('present blank bodies still allow generate reply check and rules', async () => {
  const f = modelFixture();
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    const prior = f.ledger(address);
    f.body(intro, '');
    const trigger = f.post(2, '---', true);
    await f.advance();
    const check = f.asks.mock.calls.find(
      ([input]) => input.triggeringReply,
    )?.[0];
    expect(check).toMatchObject({
      triggeringReply: trigger,
      messages: [
        { id: intro, text: null },
        { id: trigger, text: null },
      ],
      prior: [{ text: 'Choose the launch date' }],
    });
    expect(f.ledger(address)).toMatchObject({ state: 'set', checking: false });
    const after = f.ledger(address);
    if (after.state !== 'set' || prior.state !== 'set')
      throw new Error('Expected accepted asks');
    expect(after.value).toEqual(prior.value);
    expect(f.slot(address).provenance?.details).toMatchObject({
      messagesRead: [],
      coverage: { excerpts: [], missingNormalized: 0, unusable: 2 },
    });
  } finally {
    await f.stop();
  }
});

test('legacy and canonical ask wording remain literal to current callers', async () => {
  const f = modelFixture();
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    const read = () =>
      f.db.read((db) => db.select().from(attentionAsks).get()!);
    const row = read();
    const literal = '<@U1> *legacy*';
    f.db.transaction((tx) =>
      tx.db
        .update(attentionAsks)
        .set({ text: literal, descriptionFormat: 'legacy' })
        .where(eq(attentionAsks.askId, row.askId))
        .run(),
    );
    f.post(2, '', true);
    await f.advance(25);
    expect(f.asks.mock.calls.at(-1)?.[0].prior[0]?.text).toBeNull();
    expect(f.ledger(address)).toMatchObject({
      value: [{ id: row.askId, text: literal }],
    });
    expect(read()).toMatchObject({
      descriptionFormat: 'legacy',
      descriptionRevision: row.descriptionRevision,
    });
  } finally {
    await f.stop();
  }
});

test.each(evidenceChanges)(
  'late generation cannot publish replaced or withdrawn evidence: %s',
  async (change) => {
    const late = deferred();
    const next = deferred();
    const f = modelFixture();
    const generate = f.asks.getMockImplementation()!;
    f.asks
      .mockImplementation(async (input) => {
        await next.promise;
        return generate(input);
      })
      .mockImplementationOnce(async (input) => {
        await late.promise;
        const intro = input.messages[0]!;
        return {
          outstanding: [
            {
              kind: 'decision',
              askerId: intro.author,
              introducingMessageId: intro.id,
              supportingMessageIds: input.messages.map(({ id }) => id),
              text: 'Late wording',
              existingAskId: null,
            },
          ],
          handled: [],
        };
      });
    try {
      const intro = f.post(1, 'Request a launch date');
      const evidence = lateEvidence(f, change);
      f.jobs.start();
      await f.advance();
      const address = f.address(intro);
      expect(f.asks).toHaveBeenCalledOnce();
      expect(f.asks.mock.calls[0]?.[0].messages).toContainEqual(
        expect.objectContaining({ id: evidence.id, text: evidence.text }),
      );
      evidence.revoke();
      evidence.regain();
      late.resolve();
      await f.advance();
      expect(f.ledger(address)).toMatchObject({ state: 'pending' });
      expect(f.slot(address).provenance).toBeNull();
      expect(f.db.read((db) => db.select().from(attentionAsks).all())).toEqual(
        [],
      );
    } finally {
      late.resolve();
      next.resolve();
      await f.stop();
    }
  },
);

test.each(evidenceChanges)(
  'late reply check cannot handle an ask using replaced or withdrawn evidence: %s',
  async (change) => {
    const late = deferred();
    const next = deferred();
    const f = modelFixture();
    try {
      const intro = f.post(1, 'Request a launch date');
      f.jobs.start();
      await f.advance();
      const address = f.address(intro);
      const original = f.ledger(address);
      if (original.state !== 'set') throw new Error('Expected an accepted ask');
      const evidence = lateEvidence(f, change);
      const generate = f.asks.getMockImplementation()!;
      f.asks
        .mockImplementation(async (input) => {
          await next.promise;
          return generate(input);
        })
        .mockImplementationOnce(async (input) => {
          await late.promise;
          return {
            decisions: [
              {
                status: 'handled',
                askId: input.prior[0]!.id,
                reason: 'answered-by-user',
                witnessMessageIds: [input.triggeringReply],
              },
            ],
          };
        });
      const reply = f.post(3, 'Tuesday', true);
      await f.advance(100);
      expect(f.ledger(address).checking).toBe(true);
      const request = f.asks.mock.calls[1]?.[0];
      expect(request?.triggeringReply).toBe(reply);
      expect(request?.messages).toContainEqual(
        expect.objectContaining({ id: evidence.id, text: evidence.text }),
      );
      evidence.revoke();
      evidence.regain();
      const accepted = f.slot(address).provenance;
      late.resolve();
      await f.advance();
      expect(f.ledger(address)).toMatchObject({ state: 'set', handled: [] });
      expect(f.slot(address).provenance).toEqual(accepted);
      next.resolve();
      await f.advance();
      expect(f.ledger(address)).toMatchObject({
        state: 'set',
        value: original.value,
        handled: [],
        checking: false,
      });
    } finally {
      late.resolve();
      next.resolve();
      await f.stop();
    }
  },
);

test('ordinary updates keep the accepted ask stale and coalesce one newer generation', async () => {
  const late = deferred();
  const next = deferred();
  const f = modelFixture();
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    const original = f.ledger(address);
    if (original.state !== 'set') throw new Error('Expected an accepted ask');
    const accepted = f.slot(address).provenance;
    const generate = f.asks.getMockImplementation()!;
    f.asks
      .mockImplementationOnce(async (input) => {
        await late.promise;
        return {
          outstanding: [
            {
              kind: 'decision',
              askerId: input.prior[0]!.askerId,
              introducingMessageId: intro,
              supportingMessageIds: [intro],
              text: 'Late wording',
              existingAskId: input.prior[0]!.id,
            },
          ],
          handled: [],
        };
      })
      .mockImplementationOnce(async (input) => {
        await next.promise;
        return generate(input);
      });
    const detail = f.post(2, 'First followup');
    await f.advance();
    expect(f.asks).toHaveBeenCalledTimes(2);
    f.body(detail, 'Current followup');
    f.body(detail, 'Current followup');
    expect(f.ledger(address)).toEqual({ ...original, stale: true });
    const stale = f.slot(address).provenance;
    expect(stale).toMatchObject({
      details: accepted?.details,
      computedAt: accepted?.computedAt,
      support: accepted?.support,
    });
    late.resolve();
    await f.advance();
    expect(f.asks).toHaveBeenCalledTimes(3);
    expect(f.asks.mock.calls[2]?.[0].messages).toContainEqual(
      expect.objectContaining({ id: detail, text: 'Current followup' }),
    );
    expect(f.ledger(address)).toEqual({ ...original, stale: true });
    expect(f.slot(address).provenance).toEqual(stale);
    next.resolve();
    await f.advance();
    expect(f.asks).toHaveBeenCalledTimes(3);
    expect(f.ledger(address)).toEqual(original);
    expect(f.slot(address).provenance?.details).toMatchObject({
      messagesRead: [{ id: intro }, { id: detail }],
    });
  } finally {
    late.resolve();
    next.resolve();
    await f.stop();
  }
});

test('a refused reply-check save recovers when a different message changes before retry', async () => {
  const late = deferred();
  const next = deferred();
  const f = modelFixture();
  try {
    const intro = f.post(1, 'Request a launch date');
    const detail = f.post(2, 'Original context');
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    const original = f.ledger(address);
    expect(original).toMatchObject({ state: 'set', checking: false });
    const owner = () => f.db.read((db) => rowState(db, viewer, address)!);
    const generate = f.asks.getMockImplementation()!;
    f.asks
      .mockImplementationOnce(async (input) => {
        await late.promise;
        return {
          decisions: [
            {
              status: 'handled',
              askId: input.prior[0]!.id,
              reason: 'answered-by-user',
              witnessMessageIds: [input.triggeringReply],
            },
          ],
        };
      })
      .mockImplementationOnce(async (input) => {
        await next.promise;
        return generate(input);
      });
    const reply = f.post(3, 'Tuesday', true);
    await f.advance(1);
    expect(f.asks.mock.calls[1]?.[0].triggeringReply).toBe(reply);
    const { pendingGeneration, triggerJobId } = owner();
    expect(f.ledger(address).checking).toBe(true);

    const refuse = vi.fn(() => {
      throw new WriterGateContention();
    });
    const writer = vi.spyOn(f.db, 'transaction');
    // Refuse the original save and the worker's first immediate retry.
    writer.mockImplementationOnce(refuse).mockImplementationOnce(refuse);
    late.resolve();
    await f.advance(1);
    expect(refuse).toHaveBeenCalledTimes(2);

    f.post(2, 'Edited context', false, false, {
      kind: 'edited',
      edited: '4.000001',
    });
    expect(owner()).toMatchObject({ pendingGeneration, triggerJobId });
    writer.mockImplementationOnce(refuse);
    await f.advance(10);
    expect(refuse).toHaveBeenCalledTimes(3);
    expect(owner().triggerJobId).toBe(triggerJobId);
    expect(f.asks).toHaveBeenCalledTimes(2);

    await f.advance(25);
    expect(
      f.db.read((db) =>
        db.get(
          sql`SELECT outcome FROM job_attempts WHERE job_id = ${triggerJobId}`,
        ),
      ),
    ).toEqual({ outcome: 'rejected-superseded' });
    expect(owner().triggerJobId).not.toBe(triggerJobId);
    expect(f.asks.mock.calls[2]?.[0]).toMatchObject({
      triggeringReply: reply,
      messages: expect.arrayContaining([
        expect.objectContaining({ id: detail, text: 'Edited context' }),
      ]),
    });
    expect(f.ledger(address)).toMatchObject({ state: 'set', handled: [] });
    next.resolve();
    await f.advance();
    expect(owner()).toMatchObject({
      pendingGeneration: null,
      triggerJobId: null,
    });
    expect(f.ledger(address)).toMatchObject({
      state: 'set',
      checking: false,
      handled: [],
    });
  } finally {
    late.resolve();
    next.resolve();
    await f.stop();
  }
});

test('unchanged accepted recipes survive the version bump without dispatch', async () => {
  const f = modelFixture();
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    const key = 'property:conversation:r-' + address + ':asks';
    f.db.transaction((tx) => {
      tx.db.run(sql`UPDATE property_provenance SET details =
        json_remove(json_set(details, '$.promptVersion', 1), '$.coverage', '$.inputFingerprint')
        WHERE property_ref = ${key}`);
      f.attention.profileRowChanged(tx, address);
    });
    const old = f.slot(address).provenance;
    expect(old?.details).toMatchObject({ promptVersion: 1 });
    await f.advance();
    expect(f.asks).toHaveBeenCalledOnce();
    expect(f.slot(address).provenance).toEqual(old);
    f.body(intro, 'Request a different date');
    await f.advance();
    expect(f.asks).toHaveBeenCalledTimes(2);
    expect(f.slot(address).provenance?.details).toMatchObject({
      promptVersion: 2,
      coverage: { missingNormalized: 0 },
    });
  } finally {
    await f.stop();
  }
});

test('a withdrawn body cannot let an older reply check settle a newer marker', async () => {
  const first = deferred();
  const second = deferred();
  let checks = 0;
  const f = modelFixture({
    async ask(input) {
      if (input.triggeringReply) {
        const isFirst = ++checks === 1;
        await (isFirst ? first.promise : second.promise);
        return {
          decisions: input.prior
            .filter(({ status }) => status === 'outstanding')
            .map(({ id }) =>
              isFirst
                ? {
                    status: 'handled',
                    askId: id,
                    reason: 'answered-by-user',
                    witnessMessageIds: [input.triggeringReply],
                  }
                : { status: 'kept', askId: id },
            ),
        };
      }
      const intro = input.messages[0]!;
      return {
        outstanding: [
          {
            kind: 'decision',
            askerId: intro.author,
            introducingMessageId: intro.id,
            supportingMessageIds: [intro.id],
            text: 'Choose a date',
            existingAskId: input.prior[0]?.id ?? null,
          },
        ],
        handled: [],
      };
    },
  });
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    const old = f.post(2, 'Older reply', true);
    await f.advance(100);
    expect(checks).toBe(1);
    f.body(old, '', false);
    const reply = f.post(3, 'Newer reply', true);
    const accepted = f.slot(address).provenance;
    first.resolve();
    await f.advance(100);
    expect(checks).toBe(2);
    expect(f.ledger(address)).toMatchObject({
      state: 'set',
      checking: true,
      handled: [],
    });
    expect(f.slot(address).provenance).toEqual(accepted);
    expect(f.db.read((db) => rowState(db, viewer, address)?.triggerId)).toBe(
      reply,
    );
    second.resolve();
    await f.advance(100);
    expect(f.ledger(address).checking).toBe(false);
  } finally {
    first.resolve();
    second.resolve();
    await f.stop();
  }
});

test('absence keeps accepted handling and its original description support', async () => {
  const f = modelFixture({
    ask(input) {
      const known = input.prior[0];
      if (input.triggeringReply)
        return {
          decisions: [
            {
              status: 'handled',
              askId: known!.id,
              reason: 'answered-by-user',
              witnessMessageIds: [input.triggeringReply],
            },
          ],
        };
      if (known?.status === 'handled') return { outstanding: [], handled: [] };
      const intro = input.messages[0]!;
      return {
        outstanding: [
          {
            kind: 'decision',
            askerId: intro.author,
            introducingMessageId: intro.id,
            supportingMessageIds: [intro.id],
            text: '**Choose** a date',
            existingAskId: known?.id ?? null,
          },
        ],
        handled: [],
      };
    },
  });
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    const reply = f.post(2, 'Tuesday', true);
    await f.advance();
    const before = f.ledger(address);
    expect(before).toMatchObject({
      state: 'empty',
      handled: [
        { text: '**Choose** a date', handledReason: 'answered-by-user' },
      ],
    });
    const count = f.asks.mock.calls.length;
    f.body(reply);
    await f.advance();
    expect(f.asks).toHaveBeenCalledTimes(count);
    expect(f.ledger(address)).toEqual(before);
  } finally {
    await f.stop();
  }
});

test.each(['covering detection', 'newer peer', 'terminal stop'] as const)(
  '%s retires the paused reply without letting its old slot fire',
  async (kind) => {
    const wait = 'ai-failed-input:fixture-reply';
    let sends = 0;
    let parked: number | undefined;
    let retired: number | undefined;
    const f = modelFixture({
      replyWait(job) {
        sends++;
        parked = job.job.id;
        return blocked(wait);
      },
      retry: {
        stoppedReplyRetry: () => kind === 'terminal stop',
        retireReplyRetry(_tx, _key, id) {
          retired = id;
        },
      },
    });
    const detection = deferred();
    try {
      const intro = f.post(1, 'Request a launch date');
      f.jobs.start();
      await f.advance();
      const address = f.address(intro);
      const generate = f.asks.getMockImplementation()!;
      f.asks.mockImplementation(async (input) => {
        await detection.promise;
        return generate(input);
      });
      const reply = f.post(2, 'Tuesday', true);
      await f.advance();
      expect(sends).toBe(1);
      expect(f.ledger(address).checking).toBe(false);
      expect(f.db.read((db) => rowState(db, viewer, address))).toMatchObject({
        triggerJobId: parked,
        pendingGeneration: 1,
      });
      if (kind === 'newer peer') f.post(3, 'Could you choose a backup date?');
      detection.resolve();
      await f.advance();
      expect(f.asks.mock.calls.at(-1)?.[0].messages).toContainEqual(
        expect.objectContaining({ id: reply }),
      );
      expect(f.db.read((db) => rowState(db, viewer, address))).toMatchObject({
        triggerJobId: null,
        pendingGeneration: null,
      });
      expect(retired).toBe(parked);
      f.db.transaction((tx) => f.jobs.unblock(tx, wait));
      await f.advance(24 * 3600_000);
      expect(sends).toBe(1);
    } finally {
      detection.resolve();
      await f.stop();
    }
  },
);

test('generation that only reads a blank reply placeholder does not retire its saved check', async () => {
  const retired: number[] = [];
  const f = modelFixture({
    replyWait: () => blocked('ai-failed-input:partial-coverage'),
    retry: {
      retireReplyRetry: (_tx, _key, id) => {
        retired.push(id);
      },
    },
  });
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const address = f.address(intro);
    const reply = f.post(2, '---', true);
    await f.advance();
    expect(f.asks).toHaveBeenCalledTimes(2);
    expect(f.asks.mock.calls.at(-1)?.[0].messages).toContainEqual(
      expect.objectContaining({ id: reply, text: null }),
    );
    expect(f.slot(address).provenance?.details).toMatchObject({
      messagesRead: [expect.objectContaining({ id: intro })],
    });
    expect(f.ledger(address).checking).toBe(false);
    expect(f.db.read((r) => rowState(r, viewer, address))).toMatchObject({
      pendingGeneration: 1,
      triggerId: reply,
    });
    expect(retired).toEqual([]);
  } finally {
    await f.stop();
  }
});
