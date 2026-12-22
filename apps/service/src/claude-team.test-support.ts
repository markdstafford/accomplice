import { expect } from 'vitest';
import {
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import type { createClient } from '@accomplice/sdk';
import type { ConversationFixture } from './database-protocol.js';
import { waitFor } from './wait-for.test-support.js';

const teamSource = 'synthetic-team-source';
export const exactTeamModel = 'claude-haiku-5-5';
export function seedTeamSource(filename: string, { offline = false } = {}) {
  const database = new ApplicationDatabase(filename);
  try {
    database.migrate();
    registerSourceChanges(database);
    const now = Date.now();
    database.transaction((tx) => {
      writeSlackConnection(
        tx,
        teamSource,
        {
          workspaceId: 'TSYNTH',
          workspaceName: 'Invented workspace',
          workspaceDomain: 'synthetic',
          slackUserId: 'UOWNER',
          slackUserDisplayName: null,
          appId: 'ASYNTH',
          grantedScopes: [],
        },
        now,
        false,
      );
      writeSourceHealth(
        tx,
        teamSource,
        {
          ...initialHealth(now),
          // The boot fixture has no Slack credentials. Defer its startup check
          // without changing the synthetic access decision.
          ...(offline && {
            rateLimitDelay: {
              retryAt: now + 60 * 60_000,
              reason: 'Synthetic workspace is offline',
            },
          }),
        },
        now,
      );
    });
  } finally {
    database.close();
  }
}

export async function configureTeam(
  server: { client: ReturnType<typeof createClient> },
  policy: 'included' | 'unknown',
) {
  const { client } = server;
  const empty = await client.getAiSubscription({});
  expect(empty.status).toBe('not-connected');
  const action = { action: 'check', expectedVersion: empty.version } as const;
  const identity = 'b740447b-c991-4dcd-853a-23db4ff0400e';
  const checked = await client.updateAiSubscription({ body: action, identity });
  expect(await client.updateAiSubscription({ body: action, identity })).toEqual(
    checked,
  );
  expect(checked.candidate).toMatchObject({
    label: expect.stringContaining('Invented Team'),
    models: [exactTeamModel],
  });
  expect(JSON.stringify(checked)).not.toContain('fixture-seat');
  const binding = await client.updateAiSubscription({
    body: {
      action: 'select',
      expectedVersion: checked.version,
      model: exactTeamModel,
    },
  });
  expect(binding.status).toBe('dispatch-off');
  const profile = await client.createAiProfile({
    body: {
      name: 'Invented Team summary',
      kind: 'language',
      target: {
        kind: 'subscription',
        connectionId: 'claude-team',
        bindingRevision: binding.binding!.revision,
      },
      model: exactTeamModel,
      settings: {},
    },
  });
  expect(
    (await client.listAiProfiles({})).items.some((p) => p.id === profile.id),
  ).toBe(false);
  expect((await client.listAiExtendedProfiles({})).items).toContainEqual(
    profile,
  );
  const routes = (await client.listAiRoutes({})).items;
  const embedding = routes.find((r) => r.task === 'embedding')!;
  const decline = client.updateAiRoute({
    params: { task: 'embedding' },
    body: { profileId: profile.id, expectedVersion: embedding.version },
  });
  await expect(decline).rejects.toMatchObject({ status: 400 });
  expect((await client.listAiRoutes({})).items).toEqual(routes);
  const before = routes.find((r) => r.task === 'conversation-summary')!;
  const routed = await client.updateAiRoute({
    params: { task: 'conversation-summary' },
    body: { profileId: profile.id, expectedVersion: before.version },
  });
  expect(routed.status).toBe('needs-setup');
  const attest = await client.updateAiSubscription({
    body: {
      action: 'attest',
      binding: binding.binding!.revision,
      expectedVersion: binding.version,
      policy: {
        permissionSource: 'workspace-admin',
        permissionObservedAt: Date.now(),
        source: 'workspace-admin',
        observedAt: Date.now(),
        permission: true,
        allowance: 'available',
        extraUsage: policy === 'included' ? 'disabled' : 'enabled',
        usesCredits: false,
      },
    },
  });
  expect(attest.billing).toBe(policy);
  return {
    attest,
    profile,
    scope: {
      binding: binding.binding!.revision,
      evidence: attest.evidence,
      selections: [
        {
          task: 'conversation-summary' as const,
          revisionId: profile.current.id,
          routeVersion: routed.version,
        },
      ],
    },
  };
}

export async function postTeamMessage(
  server: { conversation<T>(command: ConversationFixture): Promise<T> },
  count = 1,
  channel = 'CPLAN',
  text = 'A synthetic decision: use the blue cover.',
  sourceTime = Date.now() - 5_000,
) {
  const place = { sourceId: teamSource, identifier: channel };
  const messages = Array.from({ length: count }, (_, i) => {
    const at = sourceTime + i * 100;
    const timestamp = (at / 1000).toFixed(6);
    return {
      sourceId: teamSource,
      identifier: channel + '/' + timestamp,
      place,
      timestamp,
      sourceTime: at,
      link: null,
      sourceVersion: { kind: 'original' as const },
      markup: {
        text,
        mentions: [],
        links: [],
        references: [],
      },
    };
  });
  const messageIds = await server.conversation<string[]>({
    kind: 'grouping-inputs',
    access: [
      {
        place,
        viewer: 'UOWNER',
        visible: true,
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
    ],
    places: [
      {
        ...place,
        name: 'Invented planning',
        type: 'channel',
        link: null,
        sourceVersion: { kind: 'snapshot', sequence: 1 },
      },
    ],
    messages: messages.map((message) => ({
      ...message,
      normalizedMarkdown: text,
    })),
  });
  const [messageId] = messageIds;
  const address = await waitFor(
    async () =>
      (await server.conversation<string | null>({
        kind: 'address',
        messageId: messageId!,
      })) ?? undefined,
    {
      description: 'published synthetic conversation',
      deadlineMs: 6000,
      intervalMs: 40,
    },
  );
  return { address, messageId, messageIds, messages };
}
