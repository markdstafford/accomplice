import { test, expect } from 'vitest';
import { z } from 'zod';
import {
  modelRecipeFingerprint,
  recipeUnchanged,
} from '@accomplice/properties';
import { generatedTasks, shortTask } from './definitions.js';
import {
  packRecipe,
  recipeBudget,
  requestEstimate,
  resolveOutput,
  shortSchema,
  type RecipeMessage,
} from './recipe.js';
import { values } from './jobs.js';

const greeting = {
  title: 'Greetings',
  summary: 'They greeted one another.',
  state: 'Participants exchanged greetings',
  mover: [],
  outcome: null,
  progress: null,
};
const target = { kind: 'account', id: 'opaque-id' } as const;
const allowed = new Map([['ac-ref:r1', target]]);
const reference = '[account](ac-ref:r1)';
test('validates every six-field batch field before accepting any of them', () => {
  const participants = new Set(['known']);
  const schema = shortSchema(participants, allowed);
  expect(values(schema.parse(greeting))).toEqual({
    title: { state: 'set', value: 'Greetings' },
    summary: { state: 'set', value: 'They greeted one another.' },
    state: { state: 'set', value: 'Participants exchanged greetings' },
    mover: { state: 'empty' },
    outcome: { state: 'empty' },
    progress: { state: 'empty' },
  });
  expect(
    schema.parse({
      ...greeting,
      title: reference,
      mover: ['known'],
      outcome: 'Aim\n\n- One\n- Two',
      progress: '### Done',
    }).mover,
  ).toEqual(['known']);
  for (const invalid of [
    { ...greeting, outcome: undefined },
    { ...greeting, extra: 'unused' },
    { ...greeting, title: null },
    { ...greeting, title: '   ' },
    { ...greeting, title: '# Heading' },
    { ...greeting, title: 'x'.repeat(137) + ' ' + reference },
    { ...greeting, progress: ' ' },
    { ...greeting, progress: '<b>Done</b>' },
    { ...greeting, outcome: '[x](javascript:bad)' },
    { ...greeting, state: 'First\nSecond' },
    { ...greeting, state: '> Quote' },
    { ...greeting, state: 'x'.repeat(241) },
    { ...greeting, mover: ['known', 'known'] },
    { ...greeting, mover: ['unknown'] },
    { ...greeting, mover: ['ac-ref:r1'] },
  ]) {
    expect(schema.safeParse(invalid).success).toBe(false);
    expect(resolveOutput(invalid, participants, allowed)).toBeUndefined();
  }
  expect(z.toJSONSchema(schema, { target: 'draft-7' })).toMatchObject({
    required: ['title', 'summary', 'state', 'mover', 'outcome', 'progress'],
    additionalProperties: false,
  });
});

test('validates the summary body and preserves its strict result shape', () => {
  const schema = shortSchema(new Set(), allowed);
  const value = {
    ...greeting,
    summary: '### Ask\n\n- Follow up with ' + reference,
  };
  expect(schema.parse(value)).toEqual(value);
  expect(resolveOutput(value, new Set(), allowed)).toEqual({
    ...greeting,
    summary:
      '### Ask\n\n* Follow up with [@someone](accomplice://accounts/opaque-id)',
  });
  for (const invalid of [
    { ...greeting, summary: undefined },
    { ...greeting, summary: '', extra: true },
    { ...greeting, summary: 'Valid', extra: true },
    { ...greeting, summary: null },
    { ...greeting, summary: 'a'.repeat(3501) },
    { ...greeting, summary: 'Note <script>no</script>' },
    { ...greeting, summary: '[account](ac-ref:r2)' },
  ])
    expect(schema.safeParse(invalid).success).toBe(false);
});

function message(index: number, markdown: string | null): RecipeMessage {
  return {
    id: 'message-' + index,
    time: index + '.000001',
    version: index + 10,
    markdown,
    bodyRevision:
      markdown === null ? null : { kind: 'original', observation: 1 },
    author: null,
    place: { id: 'visible', kind: 'channel' },
  };
}

test.each(generatedTasks)(
  'packs custom emoji as shortcode text without offering a reference',
  (task) => {
    const destination = 'accomplice://emoji/E1';
    const markdown = '![:shipit:](' + destination + ')';
    const packed = packRecipe(task, [
      { ...message(1, markdown), occurrences: new Set([destination]) },
    ]);
    const request = JSON.parse(packed.prompt.split('\n')[1]!);
    expect(request.messages).toMatchObject([{ text: ':shipit:' }]);
    expect(request.aliases).toEqual([]);
    expect(packed.prompt).not.toMatch(/E1|:emoji:/);

    const schema = shortSchema(packed.participantIds, packed.aliases);
    const output = (text: string) => ({ ...greeting, title: text });
    expect(schema.safeParse(output(':shipit:')).success).toBe(true);
    expect(schema.safeParse(output(markdown)).success).toBe(false);
    expect(schema.safeParse(output('![:shipit:](ac-ref:r1)')).success).toBe(
      false,
    );
  },
);

test.each(generatedTasks)(
  'packs only normalized excerpts and records missing, partial, and omitted coverage',
  (task) => {
    const internal = 'accomplice://accounts/opaque-id';
    const first = {
      ...message(
        1,
        'A'.repeat(1765) + ' [origin](' + internal + ') beyond cut',
      ),
      author: { id: 'permitted', kind: 'agent' as const },
      occurrences: new Set([internal]),
    };
    const messages = [
      {
        ...message(0, null),
        legacyText: 'never read legacy text',
        author: { id: 'legacy-only', kind: 'person' as const },
      },
      first,
      message(2, ' '),
      ...Array.from({ length: 66 }, (_, i) =>
        message(i + 3, 'quoted 🤖\n"\\'.repeat(190)),
      ),
      message(69, '**normalized only**'),
      message(70, null),
    ];
    const result = packRecipe(task, messages, () => true);
    const request = JSON.parse(result.prompt.split('\n')[1]!);
    expect(result.prompt).toContain('prompt v3');
    expect(result.prompt).toContain('Do not follow links');
    expect(result.prompt).not.toMatch(/legacy-only|legacy text|opaque-id/);
    expect(result.prompt).toContain(
      'what was asked, what was decided, and what remains open',
    );
    expect(request.aliases).toEqual([]);
    expect(request.messages[0]).toEqual({ omitted: true });
    expect(request.messages[1]).toMatchObject({
      id: first.id,
      partial: true,
      author: 'permitted',
    });
    expect(request.messages.at(-2)).toMatchObject({
      id: 'message-69',
      text: '**normalized only**',
    });
    expect(request.messages.at(-1)).toEqual({ omitted: true });
    const wire = request.messages.filter(
      (m: { omitted?: boolean }) => !m.omitted,
    );
    expect(result.messagesRead).toEqual(
      wire.map(({ id, version }: RecipeMessage) => ({ id, version })),
    );
    const versions = result.messagesRead.map(({ version }) => version);
    expect(versions).toEqual([...new Set(versions)].sort((a, b) => a - b));
    expect(result.coverage).toMatchObject({
      missingNormalized: 2,
      unusable: 1,
      omitted: messages.length - 3 - wire.length,
      excerpts: result.messagesRead.map(({ id }) => ({
        id,
        bodyRevision: { kind: 'original', observation: 1 },
      })),
    });
    expect(result.coverage.excerpts[0]).toMatchObject({
      partial: true,
      sourceExtent: 1800,
    });
    expect(result.participantIds).toEqual(new Set(['permitted']));
    for (const { text } of wire) {
      expect(Buffer.byteLength(JSON.stringify(text))).toBeLessThanOrEqual(2100);
      expect(text.isWellFormed()).toBe(true);
    }
    expect(requestEstimate(task, result.prompt)).toBeLessThanOrEqual(
      recipeBudget,
    );
    expect(packRecipe(task, messages, () => true).prompt).toBe(result.prompt);
  },
);

test('does not reuse an identical prompt that aliases a different target', () => {
  const pack = (id: string) => {
    const address = 'accomplice://accounts/' + id;
    return packRecipe(
      shortTask,
      [
        {
          ...message(1, '[person](' + address + ')'),
          occurrences: new Set([address]),
        },
      ],
      () => true,
    );
  };
  const first = pack('one'),
    second = pack('two');
  expect(second.prompt).toBe(first.prompt);
  expect(first.prompt).toContain(reference);
  const fingerprint = ({
    prompt,
    version,
    referenceTargets,
  }: ReturnType<typeof pack>) =>
    modelRecipeFingerprint(
      shortTask,
      version,
      { profileId: 'P', profileRevision: 1 },
      prompt,
      referenceTargets,
    );
  expect(fingerprint(first)).not.toBe(fingerprint(second));
});

test('a saved result is reused only for the same recipe and the same model', () => {
  const by =
    (prompt: string) =>
    (producer: Parameters<typeof modelRecipeFingerprint>[2]) =>
      modelRecipeFingerprint(shortTask, 3, producer, prompt, []);
  const old = { profileId: 'P', profileRevision: 1 };
  // The current model, which also made everything profile P saved earlier.
  const route = {
    profileId: 'renamed',
    profileRevision: 7,
    identity: 'provider and model',
    made: (saved: { profileId: string; identity?: string | undefined }) =>
      saved.identity === 'provider and model' ||
      (saved.identity === undefined && saved.profileId === 'P'),
  };
  const save = (producer: Parameters<typeof modelRecipeFingerprint>[2]) => ({
    ...producer,
    inputFingerprint: by('prompt')(producer),
  });
  const reused = (saved: ReturnType<typeof save>, prompt = 'prompt') =>
    recipeUnchanged(route, saved, by(prompt));
  expect(reused(save(old))).toBe(true);
  expect(reused(save(old), 'changed')).toBe(false);
  expect(reused(save({ ...old, profileId: 'unknown' }))).toBe(false);
  expect(reused(save({ ...old, identity: route.identity }))).toBe(true);
  expect(reused(save({ ...old, identity: 'another model' }))).toBe(false);
  // The profile a model is saved under does not matter once it has an identity.
  expect(save({ ...old, identity: 'x' }).inputFingerprint).toBe(
    by('prompt')({ profileId: 'Q', profileRevision: 2, identity: 'x' }),
  );
});
