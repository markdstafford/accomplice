import { launch, launchId, summary } from './topics.test-support.js';
import { createLiveViewsFixture } from './live-views.test-support.js';
import {
  aiTasks,
  appearanceKeys,
  motionStyle,
  slackCreateAppUrl,
  scratchFields,
  type ConfigRecordResponse,
  type RouteOutput,
} from '@accomplice/contract';
import type { NativeClient } from '../connection/native.js';
import {
  anotherSpace,
  embedding,
  endpoint,
  language,
} from './ai.test-support.js';

export function createSettingsFixture(
  query = new URLSearchParams(),
  waitForSave: (key: string) => Promise<boolean> = async () => true,
) {
  const viewFixture = createLiveViewsFixture(query.has('longTriage') ? 9 : 0);
  const config = new Map<string, ConfigRecordResponse>();
  function set(key: string, value: ConfigRecordResponse['value']) {
    const record = {
      namespace: 'ui',
      key,
      value,
      revision: (config.get(key)?.revision ?? 0) + 1,
      updatedAtMs: Date.now(),
    };
    config.set(key, record);
    return record;
  }
  const choices = {
    themeMode: query.get('scheme') ?? 'system',
    accent: 'teal',
    typeface: query.get('font') ?? 'inter',
    density: query.get('density') ?? 'compact',
  };
  for (const key of appearanceKeys) set(key, choices[key]);
  set('timeZone', 'UTC');
  set('motion', {
    style: motionStyle.safeParse(query.get('motion')).data ?? 'slide',
    speeds: { slide: 'normal', lift: 'normal', crossfade: 'normal' },
  });

  const routes = aiTasks.map((task) => ({
    task,
    profileId: task === 'embedding' ? 'local' : 'fast',
    revisionId: task === 'embedding' ? 'local:1' : 'fast:1',
    version: 1,
    status: 'ready',
    reason: null,
  }));
  const menus = new Map<string, () => void>();
  let configReads = 0;
  let sourceReads = 0;
  let topicReads = 0;
  const native: NativeClient = {
    connectionInfo: async () => ({
      baseUrl: 'http://127.0.0.1:43127',
      secret: 'A'.repeat(43),
    }),
    startService: async () => {},
    openSlackSetup: async () => {},
    openSource: async () => {},
    listen: async (name, callback) => {
      if (name !== 'service-power')
        menus.set(name, () => (callback as (data: null) => void)(null));
      return () => {
        menus.delete(name);
      };
    },
  };

  const fetchFixture: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const json = Response.json.bind(Response);
    const failure = (code: string, status: number) =>
      json({ error: { code, message: 'Invented failure' } }, { status });
    if (path === '/health')
      return json({ status: 'ready', database: 'ok', version: 'test' });
    const viewReply = viewFixture(url, init);
    if (viewReply) return viewReply;
    if (path === '/v1/views/personal-topics/snapshot')
      return json({
        viewId: 'personal-topics',
        items: [],
        count: 0,
        marker: 'initial',
      });
    if (path === '/v1/topics') {
      topicReads++;
      return json({ topics: [summary(launch)], nextCursor: null });
    }
    if (path === '/v1/topics/' + launchId) return json(launch);
    if (path === '/v1/topics/' + launchId + '/mappings')
      return json({ mappings: [], nextCursor: null });
    if (path === '/v1/topic-mapping-options')
      return json({ options: [], nextCursor: null });
    if (path === '/v1/participants')
      return json({ participants: [], nextCursor: null });
    if (path === '/v1/views/scratch/snapshot')
      return json({
        viewId: 'scratch',
        marker: 'initial',
        count: 1,
        items: [
          {
            itemRef: { kind: 'scratch', id: 'one' },
            // The wire view schema allows arbitrary projections, but Scratch
            // also requires a safe-integer rank to commit this snapshot.
            fields: scratchFields.parse({ title: 'Invented item', rank: 1 }),
          },
        ],
      });
    if (path === '/v1/stream')
      return new Response(
        new ReadableStream({
          start(wire) {
            wire.enqueue(
              new TextEncoder().encode(
                'data: {"type":"caught-up","position":1,"marker":"initial"}\n\n',
              ),
            );
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    if (path === '/v1/config/ui') {
      configReads++;
      return json({ namespace: 'ui', records: [...config.values()] });
    }
    if (path.startsWith('/v1/config/ui/')) {
      const key = path.split('/').at(-1)!;
      return (await waitForSave(key))
        ? json(set(key, JSON.parse(String(init?.body)).value))
        : failure('invalid_config', 400);
    }
    if (path === '/v1/sources') {
      sourceReads++;
      return json({ sources: [] });
    }
    if (path === '/v1/sources/slack/setup')
      return json({
        createAppUrl: slackCreateAppUrl,
        manifest: 'display_information:\n  name: Fixture',
        scopeExplanations: [
          { scope: 'search:read', description: 'Read invented items.' },
        ],
      });
    if (path === '/v1/ai/routes') return json({ items: routes });
    if (path.startsWith('/v1/ai/routes/') && init?.method === 'PUT') {
      const route = routes.find(({ task }) => task === path.split('/').at(-1))!;
      if (!(await waitForSave(route.task)))
        return failure('ai_edit_conflict', 409);
      route.profileId = JSON.parse(String(init.body)).profileId;
      route.revisionId = route.profileId + ':1';
      route.version++;
      return json(route);
    }
    if (path === '/v1/ai/profiles')
      return json({
        items: [
          language,
          embedding,
          anotherSpace,
          {
            ...anotherSpace,
            id: 'remote',
            current: {
              ...anotherSpace.current,
              id: 'remote:1',
              profileId: 'remote',
              name: 'Remote',
              target: language.current.target,
            },
          },
        ],
      });
    if (path === '/v1/ai/endpoints')
      return json({
        items: [
          endpoint,
          {
            ...endpoint,
            id: 'local-gateway',
            name: 'Local gateway',
            protocol: 'openai-compatible',
          },
        ],
      });
    if (path === '/v1/ai/credentials')
      return json({
        items: [
          {
            id: 'invented-provider',
            name: 'Example provider',
            version: 1,
            keyPresent: true,
            check: { status: 'valid', checkedAt: 1 },
          },
        ],
      } satisfies RouteOutput<'listAiCredentials'>);
    if (path === '/v1/ai/embeddings/status')
      return json({
        download: {
          state: 'not-started',
          bytesReceived: 0,
          totalBytes: null,
          reason: null,
        },
        serving: null,
        pendingReason: 'no-serving-space',
        rebuild: null,
      });
    if (path === '/v1/ai/usage')
      return json({
        items: [
          {
            id: 'grouping-judge',
            calls: 10,
            tokens: { input: 18, output: 12, cacheRead: 3, cacheWrite: 0 },
            missing: { input: 0, output: 0, cacheRead: 0, cacheWrite: 10 },
            reported: [{ amount: 100, currency: 'EUR' }],
            estimated: [],
            unknownCost: 1,
            localZero: 1,
          },
        ],
      });
    return failure('not_found', 404);
  };

  return {
    native,
    fetch: fetchFixture,
    openNativeSettings: () => menus.get('open-settings')?.(),
    openNativeShortcuts: () => menus.get('open-shortcuts')?.(),
    topicReads: () => topicReads,
    viewFixture,
    fixtureReads: () => ({ config: configReads, sources: sourceReads }),
  };
}
