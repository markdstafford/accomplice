import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ReplayPreparation } from '@accomplice/conversations';
import {
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';

const emitted = new URL('../dist/replay-planner.js', import.meta.url).href;
const { replayPlanner } = (await import(
  /* @vite-ignore */ emitted
)) as typeof import('./replay-planner.js');

test('the isolated planner reads a fixed committed cut while the writer can commit a suffix', async () => {
  const path = mkdtempSync(join(tmpdir(), 'accomplice-replay-reader-'));
  const filename = join(path, 'data.sqlite');
  const db = new ApplicationDatabase(filename);
  const planner = replayPlanner(filename);
  const owner = { viewer: 'U1', sourceId: 'fake-slack' };
  const request: ReplayPreparation = {
    ...owner,
    authority: 0,
    base: 1,
    through: 2,
    pageSize: 100,
    notify: true,
  };
  const signal = new AbortController();
  const permission = createHash('sha256')
    .update(JSON.stringify(['stored-permissions-merge-origins-v1', true]))
    .digest('hex');
  const add = (sequence: number) =>
    db.transaction((tx) => {
      tx.db
        .run(sql`INSERT INTO conversation_history (sequence,id,time,log_position,kind,reason,affected,support,delta)
      VALUES (${sequence}, ${String(sequence)}, ${sequence}, ${sequence}, 'visibility', 'fixture', '[]', '[]', '{}')`);
    });
  try {
    db.migrate();
    registerSourceChanges(db);
    db.transaction((tx) => {
      writeSlackConnection(
        tx,
        owner.sourceId,
        {
          workspaceId: 'T1',
          workspaceName: 'Test',
          workspaceDomain: 'test',
          appId: 'A1',
          slackUserId: owner.viewer,
          slackUserDisplayName: null,
          grantedScopes: [],
        },
        1,
        false,
      );
      writeSourceHealth(tx, owner.sourceId, initialHealth(1), 1);
      tx.db
        .run(sql`INSERT INTO conversation_projection_generation (viewer,position,action_position,permission)
        VALUES (${owner.viewer},1,1,${permission})`);
    });
    add(1);
    add(2);
    const bulk = planner.prepare(request, 'refresh', signal.signal);
    add(3);
    const live = planner.prepare(
      { ...request, through: 3 },
      'reply',
      signal.signal,
    );
    const [first, second] = await Promise.all([bulk, live]);
    expect(first?.projection?.position).toBe(2);
    expect(second?.projection?.position).toBe(3);
    expect(first?.projection?.edits.reshaped).toBeInstanceOf(Set);
    db.transaction((tx) =>
      tx.db.run(
        sql`INSERT INTO conversation_replay_authority VALUES (${owner.sourceId}, 1)`,
      ),
    );
    await expect(
      planner.prepare(request, 'refresh', signal.signal),
    ).resolves.toBeUndefined();
    const interrupted = planner.prepare(
      { ...request, authority: 1 },
      'refresh',
      signal.signal,
    );
    signal.abort(new Error('Fixture stop'));
    await expect(interrupted).rejects.toThrow('Fixture stop');
  } finally {
    await planner.close();
    db.close();
    rmSync(path, { recursive: true, force: true });
  }
});
