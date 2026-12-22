import { test, expect } from 'vitest';
import { z } from 'zod';
import { modelRecipeFingerprint } from '@accomplice/properties';
import { generatedTasks, shortTask, summaryTask } from './definitions.js';
import {
  packRecipe,
  recipeBudget,
  requestEstimate,
  resolveOutput,
  shortSchema,
  summarySchema,
  type RecipeMessage,
} from './recipe.js';
import { values } from './jobs.js';

const greeting = {
  title: 'Greetings',
  state: 'Participants exchanged greetings',
  mover: [],
  outcome: null,
  progress: null,
};
const target = { kind: 'account', id: 'opaque-id' } as const;
const allowed = new Map([['ac-ref:r1', target]]);
const reference = '[account](ac-ref:r1)';
test('validates every short-batch field before accepting any of them', () => {
  const participants = new Set(['known']);
  const schema = shortSchema(participants, allowed);
  expect(values(schema.parse(greeting))).toEqual({
    title: { state: 'set', value: 'Greetings' },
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
    expect(
      resolveOutput(shortTask, invalid, participants, allowed),
    ).toBeUndefined();
  }
  expect(z.toJSONSchema(schema, { target: 'draft-7' })).toMatchObject({
    required: ['title', 'state', 'mover', 'outcome', 'progress'],
    additionalProperties: false,
  });
});

test('validates the summary body and preserves its strict result shape', () => {
  const schema = summarySchema(allowed);
  const value = { summary: '### Ask\n\n- Follow up with ' + reference };
  expect(schema.parse(value)).toEqual(value);
  expect(resolveOutput(summaryTask, value, new Set(), allowed)).toEqual({
    summary:
      '### Ask\n\n* Follow up with [@someone](accomplice://accounts/opaque-id)',
  });
  for (const invalid of [
    {},
    { summary: '', extra: true },
    { summary: 'Valid', extra: true },
    { summary: null },
    { summary: 'a'.repeat(3501) },
    { summary: 'Note <script>no</script>' },
    { summary: '[account](ac-ref:r2)' },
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

    const schema =
      task === summaryTask
        ? summarySchema(packed.aliases)
        : shortSchema(packed.participantIds, packed.aliases);
    const output = (text: string) =>
      task === summaryTask ? { summary: text } : { ...greeting, title: text };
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
    expect(result.prompt).toContain('prompt v2');
    expect(result.prompt).toContain('Do not follow links');
    expect(result.prompt).not.toMatch(/legacy-only|legacy text|opaque-id/);
    if (task === summaryTask)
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
      summaryTask,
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
      summaryTask,
      version,
      { profileId: 'P', profileRevision: 1 },
      prompt,
      referenceTargets,
    );
  expect(fingerprint(first)).not.toBe(fingerprint(second));
});
