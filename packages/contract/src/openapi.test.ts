import { expect, test } from 'vitest';
import { z } from 'zod';
import { routes, validateReply, type RouteDefinition } from './routes.js';
import { checkCompatibility } from './compatibility.js';
import { projectOpenApi } from './openapi.js';
import { viewDefinition, viewPatch } from './views.js';

test('the optional preview fold counts stored entries, including Title', () => {
  const legacy = {
    id: 'local-all',
    ownerId: 'local',
    itemKind: 'conversation',
    name: 'All',
    sort: [],
    rowProperties: ['title'],
    pinnedPreviewProperties: ['title', 'state'],
    pinned: false,
    shipped: true,
  };
  expect(viewDefinition.parse(legacy)).toEqual(legacy);
  for (const previewFold of [0, 1, 2])
    expect(viewDefinition.parse({ ...legacy, previewFold }).previewFold).toBe(
      previewFold,
    );
  for (const previewFold of [-1, 0.5, 3])
    expect(viewDefinition.safeParse({ ...legacy, previewFold }).success).toBe(
      false,
    );
  expect(viewPatch.parse({ previewFold: 0 })).toEqual({ previewFold: 0 });
  expect(viewPatch.safeParse({ previewFold: 0.5 }).success).toBe(false);
  const schemas = projectOpenApi('released').components.schemas;
  expect(schemas.patchView_200!.required).not.toContain('previewFold');
  expect(schemas.patchView_200!.properties!.previewFold!.type).toBe('integer');
});

test('health rejects legacy, unversioned and status-mismatched replies', () => {
  const ready = {
    contractVersion: 1,
    version: '1.2.3-rc.1',
    status: 'ready',
    database: 'ok',
  };
  expect(validateReply(routes.health, { status: 200, body: ready })).toEqual(
    ready,
  );
  expect(() =>
    validateReply(routes.health, { status: 503, body: ready }),
  ).toThrow();
  expect(() =>
    validateReply(routes.health, {
      status: 200,
      body: { ...ready, contractVersion: undefined },
    }),
  ).toThrow();
  expect(() =>
    validateReply(routes.health, {
      status: 200,
      body: { ...ready, version: '1.02.3' },
    }),
  ).toThrow();
  expect(
    validateReply(routes.health, {
      status: 503,
      body: {
        ...ready,
        status: 'error',
        database: 'unavailable',
        reason: 'backup_failed',
      },
    }),
  ).toMatchObject({ reason: 'backup_failed' });
});

test('the existing preview always includes timeline metadata and the exact account route is identity-only', () => {
  const document = projectOpenApi('released');
  const preview = document.components.schemas.getItemPreview_200!;
  expect(preview.required).toContain('places');
  expect(preview.properties!.messages!.items!.required).toEqual(
    expect.arrayContaining(['authorKey', 'placeKey', 'originalUrl']),
  );
  expect(
    document.paths['/v1/items/{id}/preview']!.get!.parameters.filter(
      ({ in: where }) => where === 'query',
    ).map(({ name }) => name),
  ).toEqual(['view']);
  const participant =
    document.paths['/v1/accounts/{accountId}/participant']!.get!;
  expect(participant.parameters).toContainEqual(
    expect.objectContaining({
      in: 'path',
      name: 'accountId',
      required: true,
      schema: expect.objectContaining({ format: 'uuid' }),
    }),
  );
  expect(
    document.components.schemas.getAccountParticipant_200!.required,
  ).toEqual(['name', 'kind', 'accounts']);
  expect(
    document.paths['/v1/participants/{participantId}']!.get!.operationId,
  ).toBe('getParticipant');
});

test('released projection excludes all scratch features but keeps generic view shapes', () => {
  const baseline = projectOpenApi('released');
  expect(JSON.stringify(baseline)).not.toMatch(/scratch|Scratch/);
  const releasedOnly = Object.values(routes).filter(
    (route) => route.availability === 'released',
  );
  expect(
    checkCompatibility(baseline, projectOpenApi('released', releasedOnly)),
  ).toEqual([]);
  const reshaped: RouteDefinition = {
    ...routes.createScratchItem,
    body: z.literal('new scratch format'),
  };
  expect(
    checkCompatibility(
      baseline,
      projectOpenApi('released', [...releasedOnly, reshaped]),
    ),
  ).toEqual([]);
  const full = projectOpenApi('full');
  expect(full.paths['/v1/dev/scratch/items']!.post!['x-availability']).toBe(
    'development',
  );
  expect(full['x-development-schemas']!.ScratchFields).toBeDefined();
  expect(
    full.paths['/v1/stream']!.get!.responses['200']!.content![
      'text/event-stream'
    ],
  ).toBeDefined();
  const genericStream = baseline.components.schemas.stream_200!;
  expect(JSON.stringify(genericStream)).not.toContain('view-entered');
  expect(
    JSON.stringify(baseline.components.schemas.stream_200_builtIn),
  ).toContain('view-entered');
  expect(
    baseline.paths['/v1/stream']!.get!['x-built-in-view-response'],
  ).toEqual({
    schema: { $ref: '#/components/schemas/stream_200_builtIn' },
  });
  expect(
    full.paths['/v1/secrets/{name}']!.delete!.responses['204']!.content,
  ).toBeUndefined();
});

test('checks nested and resolved request/response schemas, variants and released operation availability', () => {
  const baseline = projectOpenApi('released');
  const additive = structuredClone(baseline);
  const snapRow =
    additive.components.schemas.getViewSnapshot_200!.properties!.items!.items!;
  snapRow.properties!.description = { type: 'string' };
  expect(checkCompatibility(baseline, additive)).toEqual([]);

  const missing = structuredClone(baseline);
  delete missing.paths['/health']!.get;
  const snapshot = missing.components.schemas.getViewSnapshot_200!;
  delete snapshot.properties!.count;
  snapshot.required = snapshot.required!.filter((field) => field !== 'count');
  const stream = missing.components.schemas.stream_200!;
  const key = stream.anyOf ? 'anyOf' : 'oneOf';
  stream[key] = stream[key]!.filter(
    (branch) => branch.properties?.type?.const !== 'left',
  );
  expect(checkCompatibility(baseline, missing)).toEqual(
    expect.arrayContaining([
      expect.stringContaining('removed released operation'),
      expect.stringContaining('response field became optional'),
      expect.stringContaining('removed or changed variant'),
    ]),
  );

  const incompatible = structuredClone(baseline);
  incompatible.paths['/v1/config/{namespace}/{key}']!.put!.parameters.push({
    in: 'header',
    name: 'required-new-header',
    required: true,
    schema: { type: 'string' },
  });
  incompatible.components.schemas.putConfig_body!.required!.push('extra');
  incompatible.components.schemas.putConfig_200!.properties!.updatedAtMs!.type =
    'string';
  incompatible.components.schemas.getAccountParticipant_200!.properties!.kind!.enum =
    ['person'];
  expect(checkCompatibility(baseline, incompatible)).toEqual(
    expect.arrayContaining([
      expect.stringContaining('new required parameter'),
      expect.stringContaining('new required input'),
      expect.stringContaining('changed type'),
      expect.stringContaining('narrowed enum'),
    ]),
  );
  const dev = projectOpenApi(
    'released',
    Object.values(routes).map((route) =>
      route.operationId === 'getViewSnapshot'
        ? { ...route, availability: 'development' }
        : route,
    ),
  );
  expect(checkCompatibility(baseline, dev)).toContain(
    'GET /v1/views/{viewId}/snapshot: removed released operation',
  );
});

test('admits only the approved catch-up response on the released snapshot route', () => {
  const after = projectOpenApi('released');
  const before = structuredClone(after);
  const path = '/v1/views/{viewId}/snapshot';
  delete before.paths[path]!.get!.responses['409'];
  expect(checkCompatibility(before, after)).toEqual([]);
  after.components.schemas.getViewSnapshot_409_error!.properties!.error!.properties!.code!.enum!.push(
    'unapproved-conflict',
  );
  expect(checkCompatibility(before, after)).toEqual([
    'GET /v1/views/{viewId}/snapshot: added unknown response status 409',
  ]);
});

test('every released and development mutation declares the retry contract', () => {
  const current = projectOpenApi('full');
  for (const methods of Object.values(current.paths)) {
    for (const [method, route] of Object.entries(methods)) {
      if (method === 'get' || route.operationId === 'readPreviewEmoji')
        continue;
      expect(route['x-action']).toBe('receipt');
      expect(route.parameters).toContainEqual(
        expect.objectContaining({
          in: 'header',
          required: true,
          name: 'idempotency-key',
        }),
      );
      expect(route.responses['409']).toBeDefined();
    }
  }
});

test('the bounded emoji POST is an authenticated read, not a mutation receipt', () => {
  const document = projectOpenApi('released');
  const path = document.paths['/v1/items/{id}/preview/emoji']!.post!;
  expect(path['x-action']).toBe('none');
  expect(path.parameters).not.toContainEqual(
    expect.objectContaining({ name: 'idempotency-key' }),
  );
  for (const status of ['200', '400', '401', '404', '413', '500', '503'])
    expect(path.responses[status]).toBeDefined();
  expect(
    document.components.schemas.readPreviewEmoji_body?.properties?.entries,
  ).toMatchObject({
    minItems: 1,
    maxItems: 8,
  });
});

test('Slack operations are additive and never project credential fields in replies', () => {
  const released = projectOpenApi('released');
  const schema = released.components.schemas;
  const submit = released.paths['/v1/sources/slack/tokens']!.post!;
  expect(submit.parameters).toContainEqual(
    expect.objectContaining({ name: 'idempotency-key', required: true }),
  );
  expect(schema.submitSlackTokens_body!.properties!.userToken).toMatchObject({
    maxLength: 4096,
    writeOnly: true,
  });
  expect(schema.submitSlackTokens_body!.properties!.appToken).toMatchObject({
    maxLength: 4096,
    writeOnly: true,
  });
  for (const [name, value] of Object.entries(schema)) {
    if (
      !/^(listSources|startSlackSetup|submitSlackTokens|recheckSource|disconnectSource|forgetSlackSetup)_/.test(
        name,
      ) ||
      name.endsWith('_body')
    )
      continue;
    expect(JSON.stringify(value)).not.toMatch(
      /userToken|appToken|userSecretRef|appSecretRef/,
    );
  }
});
