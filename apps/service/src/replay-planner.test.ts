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

test('the emitted reader resumes a fixed historical-prefix cursor after replacement', async () => {
  const path = mkdtempSync(join(tmpdir(), 'accomplice-staged-reader-'));
  const filename = join(path, 'data.sqlite');
  const db = new ApplicationDatabase(filename);
  let planner = replayPlanner(filename);
  const owner = { viewer: 'U1', sourceId: 'fake-slack' };
  const input = new AbortController().signal;
  const readBuild = () =>
    db.read((r) =>
      r.get<Parameters<typeof planner.stage>[0]['build']>(
        sql`SELECT id, viewer, source_id AS sourceId, authority, base, base_position AS basePosition, cold,
      target, phase, completed, operation, historical_cutoff AS historicalCutoff, substep, after, revision
      FROM conversation_replay_build WHERE id = 1`,
      )!,
    );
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
          slackUserId: owner.viewer,
          slackUserDisplayName: null,
          appId: 'A1',
          grantedScopes: [],
        },
        1,
        false,
      );
      writeSourceHealth(tx, owner.sourceId, initialHealth(1), 1);
      tx.db.run(sql`INSERT INTO source_place_access
        (source_id,place,viewer,visible,source_version) VALUES
        (${owner.sourceId},'channel',${owner.viewer},1,'{"kind":"snapshot","sequence":1}')`);
      tx.db
        .run(sql`INSERT INTO conversation_history (sequence,id,time,log_position,kind,reason,affected,support,delta)
        VALUES
          (1,'allow',1,1,'visibility','fixture','[]','[]','{}'),
          (2,'placement',2,2,'placement','fixture','[]','[]','{}'),
          (3,'withdraw',3,3,'visibility','fixture','[]','[]','{}')`);
      tx.db.run(
        sql`INSERT INTO conversation_operation_conversion VALUES (1,3,NULL,'{"offset":0,"frames":[]}')`,
      );
      tx.db.run(sql`INSERT INTO conversation_operation_parts
        VALUES
          (1,'access',1,'[]','{"kind":"container","container":"array"}'),
          (1,'access',2,'[0]',${JSON.stringify({ kind: 'value', value: { key: JSON.stringify([owner.sourceId, 'channel']), viewer: owner.viewer, visible: true } })}),
          (2,'facts',1,'[]','{"kind":"container","container":"array"}'),
          (3,'access',1,'[]','{"kind":"container","container":"array"}'),
          (3,'access',2,'[0]',${JSON.stringify({ kind: 'value', value: { key: JSON.stringify([owner.sourceId, 'different']), viewer: owner.viewer, visible: false } })})`);
      for (let i = 0; i < 125; i++) {
        const id = 'message-' + i;
        const value = JSON.stringify({
          kind: 'value',
          value: {
            id,
            sourceId: owner.sourceId,
            placeId: 'channel',
            identifier: id,
            timestamp: i + 1 + '.000000',
            parentId: null,
            part: null,
            deletion: 'none',
            version: 1,
          },
        });
        tx.db.run(sql`INSERT INTO conversation_operation_parts
          VALUES (2,'facts',${i + 2},${JSON.stringify([i])},${value})`);
      }
      tx.db.run(sql`INSERT INTO conversation_replay_build
        VALUES (1,${owner.viewer},${owner.sourceId},0,0,0,1,3,'scan',0,NULL,NULL,'','',0)`);
      tx.db.run(sql`INSERT INTO conversation_viewer_head
        VALUES (${owner.viewer},${owner.sourceId},0,0,0,0,0,0,0,1)`);
    });
    const apply = (
      page: NonNullable<Awaited<ReturnType<typeof planner.stage>>>,
    ) => {
      db.transaction((tx) => {
        for (const { record } of page.work) {
          if (record.kind !== 'workspace')
            throw new Error('Expected private replay workspace');
          const { lane, start, key, value } = record.row;
          tx.db.run(sql`INSERT INTO conversation_replay_workspace
            (viewer,build,lane,key,from_sequence,value)
            VALUES (${owner.viewer},1,${lane},${key},${start},${JSON.stringify(value)})`);
        }
        const next = page.work.at(-1)?.next ?? page.empty!;
        tx.db.run(sql`UPDATE conversation_replay_build SET
          phase=${next.phase}, completed=${next.completed}, operation=${next.operation},
          historical_cutoff=${next.historicalCutoff}, after=${next.after},
          substep=${next.substep}, revision=revision+1`);
      });
    };
    const nextPage = () =>
      planner.stage({ build: readBuild(), notify: false }, input);
    for (let turn = 0; turn < 20; turn++) {
      const page = (await nextPage())!;
      apply(page);
      if (
        readBuild().phase === 'historical-prefix' &&
        readBuild().historicalCutoff === 3 &&
        page.work.length === 100
      )
        break;
    }
    expect(readBuild()).toMatchObject({
      phase: 'historical-prefix',
      completed: 2,
      historicalCutoff: 3,
    });
    expect(JSON.parse(readBuild().after)).toMatchObject({
      through: 1,
      offset: 100,
    });
    db.transaction((tx) => {
      tx.db
        .run(sql`INSERT INTO conversation_history (sequence,id,time,log_position,kind,reason,affected,support,delta)
        VALUES (4,'live-suffix',4,4,'visibility','fixture','[]','[]','{}')`);
    });
    const next = await nextPage();
    expect(next?.work).toHaveLength(25);
    expect(JSON.parse(next!.work.at(-1)!.next.after)).toMatchObject({
      through: 2,
      offset: 0,
    });
    await planner.close();
    planner = replayPlanner(filename);
    expect(
      await planner.stage({ build: readBuild(), notify: false }, input),
    ).toEqual(next);
    db.transaction((tx) =>
      tx.db.run(
        sql`INSERT INTO conversation_replay_authority VALUES (${owner.sourceId},1)`,
      ),
    );
    expect(
      await planner.stage({ build: readBuild(), notify: false }, input),
    ).toBeUndefined();
  } finally {
    await planner.close();
    db.close();
    rmSync(path, { recursive: true, force: true });
  }
});
