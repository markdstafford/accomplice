// This composition is selected only by the emitted-service subprocess tests through boot injection.
import { noDomainGuards, type Jobs } from '@accomplice/jobs';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplicationDatabase } from '@accomplice/store';
import type { Properties } from '@accomplice/properties';

type QueueFixture = 'seed-pending' | 'seed-running' | 'resume';
type PropertyFixture = 'seed-properties' | 'resume-properties';
export type JobFixture =
  QueueFixture | PropertyFixture | 'seed-ai' | 'seed-ai-steps' | 'resume-ai';

export function registerJobFixture(
  database: ApplicationDatabase,
  jobs: Jobs,
  fixture: QueueFixture,
): void {
  const kind = 'fixture.input';
  const type = 'fixture.refresh';
  const key = 'fixture.refresh:one';
  database.changeLog.registerKind(kind, {});
  jobs.defineJobType({
    type,
    payload: z.strictObject({ id: z.literal('one') }),
    debounceMs: 0,
    maxWaitMs: 0,
    priorityClass: 'normal',
    retry: { kind: 'safe', maxAttempts: 3, baseDelayMs: 0 },
    onLeaseExpired: 'reclaim',
    async handler(ctx, { id }) {
      if (fixture === 'seed-running')
        await new Promise<void>((resolve) =>
          ctx.signal.addEventListener('abort', () => resolve(), { once: true }),
        );
      ctx.commitIfCurrent(noDomainGuards, (tx) => {
        tx.db.run(sql`INSERT INTO fixture_effects (id) VALUES (${id})`);
      });
    },
  });
  if (fixture !== 'resume') {
    jobs.registerRecovery((tx) => {
      tx.db.run(
        sql`CREATE TABLE IF NOT EXISTS fixture_inputs (id TEXT PRIMARY KEY)`,
      );
      tx.db.run(
        sql`CREATE TABLE IF NOT EXISTS fixture_effects (id TEXT PRIMARY KEY)`,
      );
      const inserted = tx.db.run(
        sql`INSERT OR IGNORE INTO fixture_inputs (id) VALUES ('one')`,
      );
      if (inserted.changes) {
        tx.recordChange({
          kind,
          subjectKind: 'fixture',
          subjectId: 'one',
          data: {},
        });
        jobs.enqueue(tx, { key, type, payload: { id: 'one' } });
      }
    });
  }
}

export function registerPropertyFixture(
  jobs: Jobs,
  properties: Properties,
  fixture: PropertyFixture,
): void {
  const itemKind = 'fixture';
  const item = { itemKind, itemId: 'one' };
  const target = { itemKind, itemId: 'two' };
  const itemRef = 'fixture:item:one';
  const targetRef = 'fixture:item:two';
  const recordRef = 'fixture:record:one';
  const user = { itemKind, scope: 'personal', origin: 'user' } as const;
  properties.registerItemKind(
    itemKind,
    ({ itemId }) => `fixture:item:${itemId}`,
  );
  properties.defineProperty({
    itemKind,
    name: 'text',
    kind: 'text',
    scope: 'shared',
    origin: 'source',
  });
  properties.defineProperty({
    ...user,
    name: 'choice',
    kind: 'choice',
    choices: ['first', 'second'],
  });
  properties.defineProperty({
    ...user,
    name: 'labels',
    kind: 'labels',
    labels: ['red', 'blue'],
  });
  properties.defineProperty({ ...user, name: 'flag', kind: 'flag' });
  properties.defineProperty({
    ...user,
    name: 'reference',
    kind: 'reference',
    targetKind: itemKind,
  });
  properties.defineProperty({ ...user, name: 'date', kind: 'date' });
  properties.defineProperty({
    ...user,
    origin: 'rule',
    name: 'number',
    kind: 'number',
  });
  properties.registerComputer({
    itemKind,
    name: 'number',
    compute(itemRef, _signal, context) {
      const input = context.readProperty(itemRef, 'text');
      if (input.state !== 'set' || typeof input.value !== 'string')
        throw new Error('Missing fixture text');
      return {
        state: 'set',
        value: input.value.length,
        provenance: { ruleId: 'length', ruleVersion: 1 },
      };
    },
  });
  properties.onValueChanged(itemKind, 'text', (tx, { itemId }) => {
    properties.enqueueRefresh(tx, { itemKind, itemId }, 'number');
  });
  if (fixture === 'seed-properties')
    jobs.registerRecovery((tx) => {
      if (properties.readValue(tx, item, 'text').state === 'set') return;
      for (const ref of [itemRef, targetRef, recordRef])
        properties.materialChanged(tx, ref, 1);
      properties.materialAccessGained(tx, [itemRef, targetRef, recordRef]);
      properties.writeSourceValue(
        tx,
        item,
        'text',
        { state: 'set', value: 'fixture text' },
        { sourceId: 'fixture', recordRef, lastReportedAt: 1 },
        [properties.captureMaterial(tx, recordRef)],
      );
      properties.setUserValue(tx, item, 'choice', {
        state: 'set',
        value: 'second',
      });
      properties.setUserValue(tx, item, 'labels', {
        state: 'set',
        value: ['red', 'blue'],
      });
      properties.setUserValue(tx, item, 'flag', { state: 'set', value: false });
      properties.setUserValue(tx, item, 'reference', {
        state: 'set',
        value: target,
      });
      properties.setUserValue(tx, item, 'date', { state: 'set', value: 0 });
    });
}
