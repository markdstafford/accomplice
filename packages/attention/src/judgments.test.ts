import { expect, test } from 'vitest';
import {
  deferred,
  evidenceChanges,
  lateEvidence,
  modelFixture,
} from './model.test-support.js';
import {
  attentionRefresh,
  attentionUnstructuredResults,
} from './storage/schema.js';

test('absent bodies skip all three model jobs without replacing accepted results', async () => {
  const f = modelFixture({ rules: true });
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const before = f.matrix();
    expect(before).toMatchObject({ recipeVersion: 2 });
    expect(f.judged()?.attention).toBe('input');
    f.body(intro);
    f.post(2, 'A normalized followup');
    await f.advance();
    expect(f.rules).toHaveBeenCalledOnce();
    expect(f.asks).toHaveBeenCalledOnce();
    expect(f.matrix()).toEqual(before);
    expect(f.judged()?.attention).toBe('input');
    expect(
      f.judged()?.why?.matches.flatMap(({ evidence }) => evidence),
    ).not.toContainEqual({ kind: 'message', id: intro });
  } finally {
    await f.stop();
  }
});

test('formal rules still apply when a normalized body is absent', async () => {
  const f = modelFixture({ rules: true });
  try {
    f.post(1, undefined, false, true);
    f.jobs.start();
    await f.advance();
    expect(f.asks).not.toHaveBeenCalled();
    expect(f.rules).not.toHaveBeenCalled();
    expect(f.judged()?.attention).toBe('watch');
    expect(f.judged()?.why?.matches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ ruleId: 'direct-mention' }),
      ]),
    );
  } finally {
    await f.stop();
  }
});

test('normal work resumes once when the last absent body becomes present', async () => {
  const f = modelFixture({ rules: true });
  try {
    const intro = f.post(1);
    const reply = f.post(2);
    f.jobs.start();
    await f.advance();
    f.body(intro, 'Request a launch date');
    await f.advance();
    expect(f.asks).not.toHaveBeenCalled();
    expect(f.rules).not.toHaveBeenCalled();
    f.body(reply, '');
    f.body(reply, '');
    await f.advance();
    expect(f.asks).toHaveBeenCalledOnce();
    expect(f.rules).toHaveBeenCalledOnce();
    expect(f.matrix()?.manifest).toMatchObject({
      messagesRead: [{ id: intro }],
      coverage: { missingNormalized: 0, unusable: 1, omitted: 0 },
    });
    expect(f.matrix()?.manifest.messagesRead).toHaveLength(1);
    expect(f.rules.mock.calls[0]?.[0].messages).toMatchObject([
      { text: 'Request a launch date' },
      { text: null },
    ]);
  } finally {
    await f.stop();
  }
});

test('present blank bodies still allow generate reply check and rules', async () => {
  const f = modelFixture({ rules: true });
  try {
    f.post(1, '');
    f.post(2, '---');
    f.jobs.start();
    await f.advance();
    expect(f.asks).toHaveBeenCalledOnce();
    expect(f.rules).toHaveBeenCalledOnce();
    expect(f.matrix()?.manifest).toMatchObject({
      messagesRead: [],
      coverage: { excerpts: [], unusable: 2, missingNormalized: 0 },
    });
  } finally {
    await f.stop();
  }
});

test('unchanged accepted recipes survive the version bump without dispatch', async () => {
  const f = modelFixture({ rules: true });
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const result = f.matrix()!;
    const manifest = { ...result.manifest };
    delete manifest.coverage;
    delete manifest.messagesRead;
    const generation = f.route()?.routeGeneration;
    f.db.transaction((tx) => {
      tx.db.update(attentionRefresh).set({ recipeVersion: 1 }).run();
      tx.db
        .update(attentionUnstructuredResults)
        .set({ recipeVersion: 1, manifest })
        .run();
      f.judgments!.seed(tx);
    });
    await f.advance();
    expect(f.route()).toMatchObject({
      recipeVersion: 2,
      routeGeneration: generation,
    });
    expect(f.rules).toHaveBeenCalledOnce();
    expect(f.matrix()).toEqual({ ...result, recipeVersion: 1, manifest });
    f.body(intro, 'Request a different launch date');
    await f.advance();
    expect(f.rules).toHaveBeenCalledTimes(2);
    expect(f.matrix()?.recipeVersion).toBe(2);
  } finally {
    await f.stop();
  }
});
test('losing and reconnecting the same model keeps every result', async () => {
  const f = modelFixture({ rules: true });
  try {
    f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const result = f.matrix();
    const judged = f.judged();
    f.ai.disconnect('fixture');
    await f.advance();
    expect(f.judged()).toEqual(judged);
    f.ai.choose('again', 'fake');
    await f.advance();
    expect(f.rules).toHaveBeenCalledOnce();
    expect(f.matrix()).toEqual(result);
    expect(f.judged()).toEqual(judged);
  } finally {
    await f.stop();
  }
});

test('a different model answers a row at its next change, not all at once', async () => {
  const f = modelFixture({ rules: true });
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const result = f.matrix()!;
    f.ai.choose('replacement', 'other');
    await f.advance();
    expect(f.rules).toHaveBeenCalledOnce();
    expect(f.judged()?.why?.matches).not.toEqual([]);
    f.body(intro, 'Request a different launch date');
    await f.advance();
    expect(f.rules).toHaveBeenCalledTimes(2);
    expect(f.matrix()?.routeIdentity).not.toBe(result.routeIdentity);
  } finally {
    await f.stop();
  }
});

test('rows judged before there was a model are checked once one is chosen', async () => {
  const f = modelFixture({ rules: true, model: null });
  try {
    f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    expect(f.judged()?.why?.model[0]?.state).toBe('waiting for AI setup');
    expect(f.rules).not.toHaveBeenCalled();
    f.ai.choose('first', 'fake');
    await f.advance();
    expect(f.rules).toHaveBeenCalledOnce();
    expect(f.judged()?.why?.model[0]?.state).toBe('ready');
  } finally {
    await f.stop();
  }
});

test.each(evidenceChanges)(
  'late rules cannot publish replaced or withdrawn evidence: %s',
  async (change) => {
    const late = deferred();
    const next = deferred();
    const f = modelFixture({ rules: true });
    try {
      f.post(1, 'Request a launch date');
      const evidence = lateEvidence(f, change);
      const decide = f.rules.getMockImplementation()!;
      f.rules
        .mockImplementation(async (input) => {
          await next.promise;
          return decide(input);
        })
        .mockImplementationOnce(async (input) => {
          await late.promise;
          return {
            decisions: input.rules.flatMap(({ id, askIds }) =>
              askIds.map((askId) => ({
                ruleId: id,
                askId,
                matched: id === 'question-back',
                messageIds: id === 'question-back' ? [evidence.id] : [],
              })),
            ),
          };
        });
      f.jobs.start();
      await f.advance();
      expect(f.rules).toHaveBeenCalledOnce();
      expect(f.rules.mock.calls[0]?.[0].messages).toContainEqual(
        expect.objectContaining({ id: evidence.id, text: evidence.text }),
      );
      evidence.revoke();
      evidence.regain();
      late.resolve();
      await f.advance();
      expect(f.matrix()).toBeUndefined();
      expect(f.judged()?.attention).not.toBe('input');
    } finally {
      late.resolve();
      next.resolve();
      await f.stop();
    }
  },
);

test('ordinary updates keep the authorized judgment stale and coalesce one newer rules attempt', async () => {
  const late = deferred();
  const next = deferred();
  const f = modelFixture({ rules: true });
  try {
    const intro = f.post(1, 'Request a launch date');
    f.jobs.start();
    await f.advance();
    const accepted = f.matrix()!;
    expect(f.judged()).toMatchObject({ state: 'set', attention: 'input' });
    const decide = f.rules.getMockImplementation()!;
    f.rules
      .mockImplementationOnce(async (input) => {
        await late.promise;
        return {
          decisions: input.rules.flatMap(({ id, askIds }) =>
            askIds.map((askId) => ({
              ruleId: id,
              askId,
              matched: false,
              messageIds: [],
            })),
          ),
        };
      })
      .mockImplementationOnce(async (input) => {
        await next.promise;
        return decide(input);
      });
    const detail = f.post(2, 'First followup');
    await f.advance();
    expect(f.rules).toHaveBeenCalledTimes(2);
    f.body(detail, 'Current followup');
    f.body(detail, 'Current followup');
    late.resolve();
    await f.advance();
    expect(f.rules).toHaveBeenCalledTimes(3);
    expect(f.rules.mock.calls[2]?.[0].messages).toContainEqual(
      expect.objectContaining({ id: detail, text: 'Current followup' }),
    );
    expect(f.matrix()).toEqual(accepted);
    expect(f.judged()).toMatchObject({
      state: 'stale',
      attention: 'input',
      why: {
        matches: expect.arrayContaining([
          expect.objectContaining({
            ruleId: 'question-back',
            evidence: expect.arrayContaining([{ kind: 'message', id: intro }]),
          }),
        ]),
      },
    });
    next.resolve();
    await f.advance();
    expect(f.rules).toHaveBeenCalledTimes(3);
    expect(f.matrix()).toMatchObject({
      revision: accepted.revision + 1,
      manifest: { messagesRead: [{ id: intro }, { id: detail }] },
    });
    expect(f.judged()).toMatchObject({ state: 'set', attention: 'input' });
  } finally {
    late.resolve();
    next.resolve();
    await f.stop();
  }
});
