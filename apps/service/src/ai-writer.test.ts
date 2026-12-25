import {
  claudeCandidate,
  claudeRuntime,
  saveSubscription,
  subscription,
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
import { SubscriptionWriter } from './ai-subscription.js';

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

test('an unavailable Team startup check preserves the confirmed seat and charged-credit permission', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.migrate();
    const now = Date.now();
    const binding = {
      ...claudeRuntime,
      revision: 3,
      plan: 'team' as const,
      identity: 'fixture-seat',
      label: 'Invented Team',
      model: claudeCandidate,
    };
    const selections = [
      {
        task: 'conversation-summary' as const,
        revisionId: 'fixture-summary',
        routeVersion: 2,
      },
    ];
    const grant = { binding: binding.revision, evidence: 4, selections };
    const authorization = {
      ...grant,
      category: 'charged' as const,
      expiresAt: now + 60_000,
    };
    const observation = {
      ...claudeRuntime,
      identity: binding.identity,
      label: binding.label,
      models: [binding.model],
      isolation: true,
      sameContext: true,
      recipes: { summary: { context: 65_536, completion: 4096 } },
    };
    const check = { value: observation, at: now - 100 };
    db.transaction((tx) =>
      saveSubscription(tx.db, {
        version: 5,
        generation: 8,
        evidence: grant.evidence,
        binding,
        check,
        authorization,
        grant,
        disabled: false,
        previouslyEnabled: selections,
        incident: null,
        recovery: null,
        pause: {
          reason: 'restart',
          generation: 8,
          at: now,
          independentReview: false,
        },
        policy: {
          owner: 'owner',
          binding: binding.revision,
          source: 'workspace-admin',
          observedAt: now - 100,
          permissionSource: 'workspace-admin',
          permissionObservedAt: now - 100,
          permission: true,
          allowance: 'available',
          extraUsage: 'enabled',
          usesCredits: true,
          expiresAt: now + 120_000,
        },
      }),
    );
    const driver = new SubscriptionWriter(
      db,
      new SecretMetadata(db),
      composeJobs(db, () => undefined),
    );
    const action = { action: 'check', expectedVersion: 5 } as const;
    const reply = driver.commit({
      action,
      identity: actionIdentity(
        'offline-fixture',
        'updateAiSubscription',
        {},
        action,
      ),
      checked: null,
    });
    expect(reply).toMatchObject({
      status: 200,
      body: {
        status: 'paused',
        pause: null,
        availability: { reason: 'session' },
        enabled: [],
      },
    });
    expect(db.readCommitted(subscription)).toMatchObject({
      generation: 8,
      evidence: grant.evidence,
      grant,
      authorization,
      check,
      availability: { stage: 'inspect', nextCheckAt: expect.any(Number) },
    });
  } finally {
    db.close();
  }
});
