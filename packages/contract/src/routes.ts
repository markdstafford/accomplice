import { z } from 'zod';
import {
  slackSetup,
  slackSubmitResult,
  slackTokens,
  sourceIdParams,
  sourceList,
  sourceResult,
} from './sources/index.js';
import {
  configBody,
  configKeyParams,
  configListResponse,
  configNamespaceParams,
  configRecordResponse,
  errorResponse,
  healthResponse,
  secretBody,
  secretParams,
  secretResponse,
  secretSetResponse,
  type ErrorResponse,
} from './service.js';
import {
  streamEvent,
  streamQuery,
  viewIdParams,
  viewSnapshot,
} from './live.js';
import {
  scratchCreate,
  scratchParams,
  scratchRank,
  scratchResult,
  scratchTitle,
} from './scratch.js';

export type ErrorCode = ErrorResponse['error']['code'];
export const errors = {
  forbidden: [403, 'Request forbidden'],
  unauthorized: [401, 'Unauthorized'],
  starting: [503, 'Service is starting'],
  not_found: [404, 'Not found'],
  reserved_secret: [403, 'Secret name is reserved'],
  invalid_request: [400, 'Invalid request'],
  invalid_config: [400, 'Invalid configuration'],
  payload_too_large: [413, 'Payload too large'],
  unknown_namespace: [404, 'Unknown configuration namespace'],
  storage_unavailable: [503, 'Storage unavailable'],
  internal_error: [500, 'Internal error'],
  idempotency_key_reused: [409, 'Idempotency key was reused'],
  idempotency_in_progress: [409, 'Action is in progress'],
  slack_source_exists: [409, 'A Slack source already exists'],
  source_state_conflict: [409, 'Action not allowed for this source state'],
  scratch_item_exists: [409, 'Scratch item already exists', 'development'],
  scratch_capacity: [409, 'Scratch capacity reached', 'development'],
} as const satisfies Record<
  ErrorCode,
  readonly [number, string, Availability?]
>;

export const idempotencyKey = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const actionHeaders = z.object({ 'idempotency-key': idempotencyKey });
export type Availability = 'released' | 'development';
type Action = 'none' | 'receipt';
export interface RouteDefinition {
  operationId: string;
  method: 'GET' | 'PUT' | 'DELETE' | 'POST' | 'PATCH';
  path: string;
  availability: Availability;
  action: Action;
  params?: z.ZodType;
  query?: z.ZodType;
  headers?: z.ZodType | undefined;
  body?: z.ZodType;
  responses: Readonly<Record<number, { schema: z.ZodType; mediaType: string }>>;
  errors: readonly ErrorCode[];
}

const common = [
  'forbidden',
  'unauthorized',
  'starting',
  'invalid_request',
  'payload_too_large',
  'storage_unavailable',
  'internal_error',
] as const;
const conflicts = [
  'idempotency_key_reused',
  'idempotency_in_progress',
] as const;
const json = <T extends z.ZodType>(schema: T) => ({
  schema,
  mediaType: 'application/json',
});
const endpoint = <
  const T extends Omit<RouteDefinition, 'availability' | 'action' | 'errors'> &
    Partial<Pick<RouteDefinition, 'availability' | 'action' | 'errors'>>,
>(
  route: T,
) => ({
  ...route,
  availability: route.availability ?? 'released',
  action: route.action ?? 'none',
  headers: route.action === 'receipt' ? actionHeaders : route.headers,
  errors: [
    ...common.filter(
      (code) => route.operationId !== 'health' || code !== 'starting',
    ),
    ...(route.action === 'receipt' ? conflicts : []),
    ...(route.errors ?? []),
  ],
});

export const routes = {
  health: endpoint({
    operationId: 'health',
    method: 'GET',
    path: '/health',
    responses: { 200: json(healthResponse), 503: json(healthResponse) },
  }),
  listConfig: endpoint({
    operationId: 'listConfig',
    method: 'GET',
    path: '/v1/config/:namespace',
    params: configNamespaceParams,
    responses: { 200: json(configListResponse) },
    errors: ['unknown_namespace'],
  }),
  putConfig: endpoint({
    operationId: 'putConfig',
    method: 'PUT',
    path: '/v1/config/:namespace/:key',
    action: 'receipt',
    params: configKeyParams,
    body: configBody,
    responses: { 200: json(configRecordResponse) },
    errors: ['unknown_namespace', 'invalid_config'],
  }),
  getSecret: endpoint({
    operationId: 'getSecret',
    method: 'GET',
    path: '/v1/secrets/:name',
    params: secretParams,
    responses: { 200: json(secretResponse) },
    errors: ['reserved_secret'],
  }),
  putSecret: endpoint({
    operationId: 'putSecret',
    method: 'PUT',
    path: '/v1/secrets/:name',
    action: 'receipt',
    params: secretParams,
    body: secretBody,
    responses: { 200: json(secretSetResponse) },
    errors: ['reserved_secret'],
  }),
  deleteSecret: endpoint({
    operationId: 'deleteSecret',
    method: 'DELETE',
    path: '/v1/secrets/:name',
    action: 'receipt',
    params: secretParams,
    responses: { 204: { schema: z.undefined(), mediaType: '' } },
    errors: ['reserved_secret'],
  }),
  getViewSnapshot: endpoint({
    operationId: 'getViewSnapshot',
    method: 'GET',
    path: '/v1/views/:viewId/snapshot',
    params: viewIdParams,
    responses: { 200: json(viewSnapshot) },
    errors: ['not_found'],
  }),
  stream: endpoint({
    operationId: 'stream',
    method: 'GET',
    path: '/v1/stream',
    query: streamQuery,
    responses: { 200: { schema: streamEvent, mediaType: 'text/event-stream' } },
    errors: ['not_found'],
  }),
  createScratchItem: endpoint({
    operationId: 'createScratchItem',
    availability: 'development',
    method: 'POST',
    path: '/v1/dev/scratch/items',
    action: 'receipt',
    body: scratchCreate,
    responses: { 201: json(scratchResult) },
    errors: ['scratch_item_exists', 'scratch_capacity'],
  }),
  setScratchTitle: endpoint({
    operationId: 'setScratchTitle',
    availability: 'development',
    method: 'PATCH',
    path: '/v1/dev/scratch/items/:id/title',
    action: 'receipt',
    params: scratchParams,
    body: scratchTitle,
    responses: { 200: json(scratchResult) },
    errors: ['not_found'],
  }),
  setScratchRank: endpoint({
    operationId: 'setScratchRank',
    availability: 'development',
    method: 'PATCH',
    path: '/v1/dev/scratch/items/:id/rank',
    action: 'receipt',
    params: scratchParams,
    body: scratchRank,
    responses: { 200: json(scratchResult) },
    errors: ['not_found'],
  }),
  hideScratchItem: endpoint({
    operationId: 'hideScratchItem',
    availability: 'development',
    method: 'POST',
    path: '/v1/dev/scratch/items/:id/hide',
    action: 'receipt',
    params: scratchParams,
    responses: { 200: json(scratchResult) },
    errors: ['not_found'],
  }),
  restoreScratchItem: endpoint({
    operationId: 'restoreScratchItem',
    availability: 'development',
    method: 'POST',
    path: '/v1/dev/scratch/items/:id/restore',
    action: 'receipt',
    params: scratchParams,
    responses: { 200: json(scratchResult) },
    errors: ['not_found'],
  }),
  listSources: endpoint({
    operationId: 'listSources',
    method: 'GET',
    path: '/v1/sources',
    responses: { 200: json(sourceList) },
  }),
  startSlackSetup: endpoint({
    operationId: 'startSlackSetup',
    method: 'GET',
    path: '/v1/sources/slack/setup',
    responses: { 200: json(slackSetup) },
  }),
  submitSlackTokens: endpoint({
    operationId: 'submitSlackTokens',
    method: 'POST',
    path: '/v1/sources/slack/tokens',
    action: 'receipt',
    body: slackTokens,
    responses: { 200: json(slackSubmitResult) },
    errors: ['slack_source_exists', 'not_found', 'source_state_conflict'],
  }),
  recheckSource: endpoint({
    operationId: 'recheckSource',
    method: 'POST',
    path: '/v1/sources/:id/recheck',
    action: 'receipt',
    params: sourceIdParams,
    responses: { 200: json(sourceResult) },
    errors: ['not_found', 'source_state_conflict'],
  }),
  disconnectSource: endpoint({
    operationId: 'disconnectSource',
    method: 'POST',
    path: '/v1/sources/:id/disconnect',
    action: 'receipt',
    params: sourceIdParams,
    responses: { 204: { schema: z.undefined(), mediaType: '' } },
    errors: ['not_found', 'source_state_conflict'],
  }),
  forgetSlackSetup: endpoint({
    operationId: 'forgetSlackSetup',
    method: 'POST',
    path: '/v1/sources/:id/forget-setup',
    action: 'receipt',
    params: sourceIdParams,
    responses: { 204: { schema: z.undefined(), mediaType: '' } },
    errors: ['not_found', 'source_state_conflict'],
  }),
} as const satisfies Record<string, RouteDefinition>;

export type OperationId = keyof typeof routes;
export type RouteInput<
  K extends OperationId,
  L extends 'params' | 'query' | 'body',
> =
  (typeof routes)[K] extends Record<L, infer S extends z.ZodType>
    ? z.input<S>
    : undefined;
type Responses<K extends OperationId> = (typeof routes)[K]['responses'];
type ReplySchema<T> = T extends { schema: infer S extends z.ZodType }
  ? S
  : never;
export type RouteOutput<K extends OperationId> = z.output<
  ReplySchema<Responses<K>[keyof Responses<K>]>
>;

export type ContractReply = { status: number; body?: unknown };

export function validateError(
  route: RouteDefinition,
  status: number,
  body: unknown,
): ErrorResponse {
  const error = errorResponse.parse(body);
  if (
    !route.errors.includes(error.error.code) ||
    errors[error.error.code][0] !== status
  )
    throw new Error('Unexpected error reply');
  return error;
}

export function validateReply(
  route: RouteDefinition,
  { status, body }: ContractReply,
): unknown {
  const response = route.responses[status];
  if (response) {
    const parsed = response.schema.safeParse(body);
    if (parsed.success) return parsed.data;
  }
  return validateError(route, status, body);
}
