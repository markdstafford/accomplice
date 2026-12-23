import {
  localValidator,
  refreshLocalChecks,
  registerLocalTargetValidator,
  revisionById,
  snapshot,
  type LocalTargetValidator,
} from '@accomplice/ai';
import { ApplicationDatabase, SecretMetadata } from '@accomplice/store';
import { sql } from 'drizzle-orm';
import { expect, test } from 'vitest';
import { actionIdentity } from './actions.js';
import { AiWriter, type AiEditRequest } from './ai-writer.js';
import { composeJobs } from './jobs.js';

test('local model rechecks do not conflict with an in-flight remote edit', () => {
  const db = new ApplicationDatabase(':memory:');
  let evidence: ReturnType<LocalTargetValidator['check']> = {
    status: 'pending-download',
    reason: 'model-file-missing',
  };
  registerLocalTargetValidator({
    version: 'fixture',
    check: () => evidence,
  });
  try {
    db.migrate();
    const writer = new AiWriter(
      db,
      new SecretMetadata(db),
      composeJobs(db, () => undefined),
      () => null,
    );
    const local = db.readCommitted((read) =>
      revisionById(read, 'local:normalized-v2:local:2')!,
    );
    const localCheck = () =>
      db.readCommitted((read) =>
        snapshot(read).checks.find((check) => check.revisionId === local.id),
      );
    const startedAt = localCheck()!.checkedAt!;
    const value = {
      name: 'Local provider',
      protocol: 'openai-compatible',
      baseAddress: 'http://127.0.0.1:7777/v1',
      credentialId: null,
      allowInsecureLoopback: true,
    } as const;
    const request: AiEditRequest = {
      action: actionIdentity('fixture-edit', 'createAiEndpoint', {}, value),
      edit: { kind: 'endpoint', id: 'fixture-endpoint', value },
      nonce: 'fixture-edit',
      at: startedAt,
    };
    const prepared = writer.prepare(request);
    if ('reply' in prepared) throw new Error('Expected a prepared edit');
    expect(prepared.checks).toHaveLength(1);
    const refresh = (at: number) =>
      db.transaction((tx) =>
        refreshLocalChecks(tx, [local], at, writer.unblock(tx)),
      );

    // The async startup poll first reports the same missing file as recovery.
    refresh(startedAt + 1);
    expect.soft(localCheck()?.checkedAt).toBe(startedAt);
    expect
      .soft(writer.prepare(request))
      .toMatchObject({ stamp: prepared.stamp });

    // A real readiness change between prepare and commit is independent too.
    evidence = { status: 'valid', reason: null };
    refresh(startedAt + 2);
    expect(localCheck()).toMatchObject({
      status: 'valid',
      checkedAt: startedAt + 2,
    });
    // Simulate the registry update from a promotion while the probe is in flight.
    db.transaction((tx) =>
      tx.db.run(sql`UPDATE embedding_spaces SET status = 'serving'
        WHERE id = 'space:normalized-v2:local'`),
    );
    expect(
      writer.commit({
        request,
        stamp: prepared.stamp,
        slot: null,
        results: [
          {
            endpointId: 'fixture-endpoint',
            checkedAt: startedAt + 3,
            connection: {
              status: 'valid',
              reason: null,
              auth: 'not-applicable',
              checkedAt: startedAt + 3,
            },
            profiles: [],
          },
        ],
      }),
    ).toMatchObject({ status: 201, body: { id: 'fixture-endpoint' } });
  } finally {
    db.close();
    registerLocalTargetValidator(localValidator);
  }
});
