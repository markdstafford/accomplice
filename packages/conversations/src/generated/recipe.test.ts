import { test, expect } from 'vitest';
import { z } from 'zod';
import { generatedTasks, summaryTask } from './definitions.js';
import {
  packRecipe,
  recipeBudget,
  requestEstimate,
  shortSchema,
  summarySchema,
} from './recipe.js';
import { values } from './jobs.js';

const greeting = {
  title: 'Greetings',
  state: 'Participants exchanged greetings',
  mover: [],
  outcome: null,
  progress: null,
};
test('a strict short batch maps explicit absences and validates every member within the attempt', () => {
  const schema = shortSchema(new Set(['known']));
  expect(values(schema.parse(greeting))).toEqual({
    title: { state: 'set', value: 'Greetings' },
    state: { state: 'set', value: 'Participants exchanged greetings' },
    mover: { state: 'empty' },
    outcome: { state: 'empty' },
    progress: { state: 'empty' },
  });
  expect(schema.safeParse({ ...greeting, mover: ['known'] }).success).toBe(
    true,
  );
  for (const invalid of [
    { ...greeting, outcome: undefined },
    { ...greeting, title: null },
    { ...greeting, progress: ' ' },
    { ...greeting, state: 'First\nSecond' },
    { ...greeting, mover: ['known', 'known'] },
    { ...greeting, mover: ['unknown'] },
  ])
    expect(schema.safeParse(invalid).success).toBe(false);
  expect(summarySchema.safeParse({ summary: '' }).success).toBe(false);
  expect(summarySchema.safeParse({ summary: 'a'.repeat(3501) }).success).toBe(
    false,
  );
  expect(z.toJSONSchema(schema, { target: 'draft-7' })).toMatchObject({
    required: ['title', 'state', 'mover', 'outcome', 'progress'],
    additionalProperties: false,
  });
});

test.each(generatedTasks)(
  'packs chronological head and tail with exact coverage and bounded wire bytes: %s',
  (task) => {
    const messages = Array.from({ length: 70 }, (_, index) => ({
      id: 'message-' + index,
      time: index + '.000001',
      version: index + 1,
      text: index === 0 ? '🤖'.repeat(9000) : 'quoted\n"\\'.repeat(45),
      author: index === 0 ? 'permitted' : null,
    }));
    const participants = [{ id: 'permitted', kind: 'agent' as const }];
    const places = [{ id: 'visible', kind: 'channel' }];
    const result = packRecipe(task, messages, places, participants);
    const request = JSON.parse(result.prompt.split('\n')[1]!);
    expect(result.prompt).toContain('prompt v1');
    expect(result.prompt).toContain('Do not follow links');
    if (task === summaryTask)
      expect(result.prompt).toMatch(
        /what was asked, what was decided, and what remains open/,
      );
    expect(request.messages[0]).toMatchObject({
      id: messages[0]!.id,
      partial: true,
      author: 'permitted',
    });
    expect(request.messages.at(-1).id).toBe(messages.at(-1)!.id);
    expect(
      request.messages.filter((m: { omitted?: boolean }) => m.omitted),
    ).toHaveLength(1);
    expect(result.messagesRead).toEqual(
      request.messages
        .filter((m: { omitted?: boolean }) => !m.omitted)
        .map(({ id, version }: { id: string; version: number }) => ({
          id,
          version,
        })),
    );
    const versions = result.messagesRead.map(({ version }) => version);
    expect(versions).toEqual([...new Set(versions)].sort((a, b) => a - b));
    expect(requestEstimate(task, result.prompt)).toBeLessThanOrEqual(
      recipeBudget,
    );
    expect(packRecipe(task, messages, places, participants).prompt).toBe(
      result.prompt,
    );
    expect(
      packRecipe(
        task,
        messages.slice(-10).map((message) => ({ ...message, text: 'short' })),
        places,
        participants,
      ).messagesRead,
    ).toHaveLength(10);
  },
);
