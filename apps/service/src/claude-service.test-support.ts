import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import {
  initialHealth,
  registerSourceChanges,
  writeSlackConnection,
  writeSourceHealth,
} from '@accomplice/sources';
import { ApplicationDatabase } from '@accomplice/store';
import type { createClient } from '@accomplice/sdk';
import { configureAi } from './ai-setup.test-support.js';
import type { ConversationFixture } from './database-protocol.js';
import { waitFor } from './wait-for.test-support.js';

const source = 'synthetic-source';
export const claudeModel = 'claude-haiku-5-5';
export function seedSource(filename: string, { offline = false } = {}) {
  const database = new ApplicationDatabase(filename);
  try {
    database.migrate();
    registerSourceChanges(database);
    const now = Date.now();
    database.transaction((tx) => {
      writeSlackConnection(
        tx,
        source,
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
        source,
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

type Client = ReturnType<typeof createClient>;
/** Sign in to a made-up account and save a model on it, as Settings does. */
export async function signIn(client: Client, name = 'Invented account') {
  const request = {
    body: { kind: 'claude-subscription' as const, name },
    identity: randomUUID(),
  };
  const created = await client.createAiConnection(request);
  expect(await client.createAiConnection(request)).toEqual(created);
  expect(created).toMatchObject({ state: 'setup', account: null });
  const { login } = await browse(client, created.id, 'start-sign-in');
  const connection = await connectionById(client, created.id);
  expect(connection).toMatchObject({
    state: 'active',
    billing: 'subscription',
    account: expect.stringMatching(/^(Invented account|invented-account-)/),
    reason: null,
  });
  expect(JSON.stringify(connection)).not.toContain('fixture-seat');
  const profile = await client.createAiProfile({
    body: {
      name: name + ' model',
      kind: 'language',
      target: { kind: 'remote', connectionId: connection.id },
      model: claudeModel,
      settings: {},
    },
  });
  return { connection, profile, login };
}
/** Sign in with a browser that answers at once. Returns the private sign-in. */
async function browse(
  client: Client,
  id: string,
  action: 'start-sign-in' | 'sign-in-again',
) {
  const { version } = await connectionById(client, id);
  const { signIn } = await client.changeAiConnection({
    params: { id },
    body: { action, expectedVersion: version },
  });
  expect(signIn).toMatchObject({ state: 'waiting', account: null });
  await waitFor(
    async () => (await connectionById(client, id)).signIn === null || undefined,
    { description: 'signed in', deadlineMs: 6000, intervalMs: 20 },
  );
  return { login: signIn!.attempt };
}
export const connectionById = async (client: Client, id: string) =>
  (await client.listAiConnections({})).items.find((item) => item.id === id)!;
export async function recheck(client: Client, id: string) {
  const { version } = await connectionById(client, id);
  return client.changeAiConnection({
    params: { id },
    body: { action: 'recheck', expectedVersion: version },
  });
}
/**
 * One account for the summary, and a second as the main model. The caller cuts
 * the second off, so that nothing but the summary is sent.
 */
export async function setUpSummary(
  client: Client,
  cutOff: (login: string) => Promise<unknown>,
) {
  const main = await signIn(client, 'Other account');
  const summary = await signIn(client);
  const settings = await configureAi(client, {
    mainProfileId: main.profile.id,
    checks: [
      { check: 'details', step: 'properties', profileId: summary.profile.id },
    ],
  });
  expect(settings.enabled).toBe(false);
  await cutOff(main.login);
  expect(await recheck(client, main.connection.id)).toMatchObject({
    reason: 'not-responding',
  });
  return { ...summary, main };
}

export async function postMessage(
  server: { conversation<T>(command: ConversationFixture): Promise<T> },
  count = 1,
  channel = 'CPLAN',
  text = 'A synthetic decision: use the blue cover.',
  sourceTime = Date.now() - 5_000,
) {
  const place = { sourceId: source, identifier: channel };
  const messages = Array.from({ length: count }, (_, i) => {
    const at = sourceTime + i * 100;
    const timestamp = (at / 1000).toFixed(6);
    return {
      sourceId: source,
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
