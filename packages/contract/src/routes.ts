import {
  viewDefinition,
  viewDirectory,
  viewPatch,
  previewParams,
  previewQuery,
  previewBody,
  previewEmojiInput,
  previewEmojiOutput,
} from './views.js';
import * as profile from './profile.js';
import * as setup from './onboarding.js';
import * as attention from './attention.js';
import * as topics from './topics.js';
import {
  conversationCatalogResponse,
  conversationNotFound,
  conversationParams,
  conversationQuery,
} from './conversations.js';
import * as participants from './participants/index.js';
import { z } from 'zod';
import * as ai from './ai/index.js';
import {
  slackSetup,
  slackSubmitResult,
  slackTokens,
  sourceIdParams,
  sourceList,
  sourceResult,
  sourceSyncResult,
} from './sources/index.js';
import {
  configBody,
  configKeyParams,
  configListResponse,
  configNamespaceParams,
  configRecordResponse,
  errorResponse,
  readyHealthResponse,
  unavailableHealthResponse,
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
  attention_scope_changed: [409, 'This item changed; refresh it and try again'],
  attention_undo_conflict: [
    409,
    'This choice is no longer current; refresh the item',
  ],
  topic_conflict: [409, 'Topic or conversation changed; reload and try again'],
  forbidden: [403, 'Request forbidden'],
  unauthorized: [401, 'Unauthorized'],
  starting: [503, 'Service is starting'],
  not_found: [404, 'Not found'],
  reserved_secret: [403, 'Secret name is reserved'],
  invalid_request: [400, 'Invalid request'],
  invalid_config: [400, 'Invalid configuration'],
  participant_view_changed: [
    409,
    'Participant accounts changed; reload and try again',
  ],
  participant_choice_conflict: [
    409,
    'Choice cannot be assigned to this participant',
  ],
  ai_edit_conflict: [409, 'AI configuration changed; reload and try again'],
  ai_account_connected: [409, 'This account is already connected.'],
  ai_action_unsupported: [422, 'This provider does not support that action'],
  ai_key_rejected: [422, 'The provider did not accept this key'],
  ai_provider_unanswered: [422, 'The provider is not answering'],
  payload_too_large: [413, 'Payload too large'],
  unknown_namespace: [404, 'Unknown configuration namespace'],
  storage_unavailable: [503, 'Storage unavailable'],
  view_catching_up: [409, 'Still catching up'],
  internal_error: [500, 'Internal error'],
  idempotency_key_reused: [409, 'Idempotency key was reused'],
  idempotency_in_progress: [409, 'Action is in progress'],
  slack_source_exists: [409, 'A Slack source already exists'],
  setup_conflict: [409, 'Setup state changed or the step is not ready'],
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

const aiEditErrors = [
  'not_found',
  'invalid_config',
  'ai_edit_conflict',
  'ai_account_connected',
  'ai_action_unsupported',
] as const;
/** Nothing is saved unless the provider accepts the key. */
const aiKeyErrors = [
  ...aiEditErrors,
  'ai_key_rejected',
  'ai_provider_unanswered',
] as const;

const noContent = { schema: z.undefined(), mediaType: '' };

export const routes = {
  health: endpoint({
    operationId: 'health',
    method: 'GET',
    path: '/health',
    responses: {
      200: json(readyHealthResponse),
      503: json(unavailableHealthResponse),
    },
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
  listViews: endpoint({
    operationId: 'listViews',
    method: 'GET',
    path: '/v1/views',
    responses: { 200: json(viewDirectory) },
  }),
  patchView: endpoint({
    operationId: 'patchView',
    method: 'PATCH',
    path: '/v1/views/:viewId',
    params: viewIdParams,
    action: 'receipt',
    body: viewPatch,
    responses: { 200: json(viewDefinition) },
    errors: ['not_found'],
  }),
  getItemPreview: endpoint({
    operationId: 'getItemPreview',
    method: 'GET',
    path: '/v1/items/:id/preview',
    params: previewParams,
    query: previewQuery,
    responses: { 200: json(previewBody) },
    errors: ['not_found'],
  }),
  readPreviewEmoji: endpoint({
    operationId: 'readPreviewEmoji',
    method: 'POST',
    path: '/v1/items/:id/preview/emoji',
    params: previewParams,
    query: previewQuery,
    body: previewEmojiInput,
    responses: { 200: json(previewEmojiOutput) },
    errors: ['not_found'],
  }),
  getViewSnapshot: endpoint({
    operationId: 'getViewSnapshot',
    method: 'GET',
    path: '/v1/views/:viewId/snapshot',
    params: viewIdParams,
    responses: { 200: json(viewSnapshot) },
    errors: ['not_found', 'view_catching_up'],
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
  listAiCredentials: endpoint({
    operationId: 'listAiCredentials',
    method: 'GET',
    path: '/v1/ai/credentials',
    responses: { 200: json(ai.aiItems(ai.aiCredential)) },
  }),
  createAiCredential: endpoint({
    operationId: 'createAiCredential',
    method: 'POST',
    path: '/v1/ai/credentials',
    action: 'receipt',
    body: ai.createCredentialBody,
    errors: aiEditErrors,
    responses: { 201: json(ai.aiCredential) },
  }),
  updateAiCredential: endpoint({
    operationId: 'updateAiCredential',
    method: 'PUT',
    path: '/v1/ai/credentials/:id',
    action: 'receipt',
    params: ai.aiIdParams,
    body: ai.updateCredentialBody,
    errors: aiEditErrors,
    responses: { 200: json(ai.aiCredential) },
  }),
  listAiEndpoints: endpoint({
    operationId: 'listAiEndpoints',
    method: 'GET',
    path: '/v1/ai/endpoints',
    responses: { 200: json(ai.aiItems(ai.aiEndpointRead)) },
  }),
  createAiEndpoint: endpoint({
    operationId: 'createAiEndpoint',
    method: 'POST',
    path: '/v1/ai/endpoints',
    action: 'receipt',
    body: ai.createEndpointBody,
    errors: aiEditErrors,
    responses: { 201: json(ai.aiEndpoint) },
  }),
  updateAiEndpoint: endpoint({
    operationId: 'updateAiEndpoint',
    method: 'PUT',
    path: '/v1/ai/endpoints/:id',
    action: 'receipt',
    params: ai.aiIdParams,
    body: ai.updateEndpointBody,
    errors: aiEditErrors,
    responses: { 200: json(ai.aiEndpoint) },
  }),
  testAiEndpoint: endpoint({
    operationId: 'testAiEndpoint',
    method: 'POST',
    path: '/v1/ai/endpoints/:id/test',
    action: 'receipt',
    params: ai.aiIdParams,
    errors: aiEditErrors,
    responses: { 200: json(ai.aiEndpointTest) },
  }),
  listAiConnections: endpoint({
    operationId: 'listAiConnections',
    method: 'GET',
    path: '/v1/ai/connections',
    query: ai.aiConnectionsQuery,
    responses: { 200: json(ai.aiConnections) },
  }),
  createAiConnection: endpoint({
    operationId: 'createAiConnection',
    method: 'POST',
    path: '/v1/ai/connections',
    action: 'receipt',
    body: ai.createConnectionBody,
    errors: aiKeyErrors,
    responses: { 201: json(ai.aiConnection) },
  }),
  changeAiConnection: endpoint({
    operationId: 'changeAiConnection',
    method: 'POST',
    path: '/v1/ai/connections/:id/actions',
    action: 'receipt',
    params: ai.aiIdParams,
    body: ai.connectionActionBody,
    errors: aiKeyErrors,
    // 202 when something still has to happen. Poll the list to follow it.
    responses: { 200: json(ai.aiConnection), 202: json(ai.aiConnection) },
  }),
  listAiModels: endpoint({
    operationId: 'listAiModels',
    method: 'GET',
    path: '/v1/ai/models',
    query: ai.aiModelsQuery,
    errors: ['invalid_request'],
    responses: { 200: json(ai.aiModels) },
  }),
  getAiConfiguration: endpoint({
    operationId: 'getAiConfiguration',
    method: 'GET',
    path: '/v1/ai/configuration',
    responses: { 200: json(ai.aiConfiguration) },
  }),
  updateAiConfiguration: endpoint({
    operationId: 'updateAiConfiguration',
    method: 'PATCH',
    path: '/v1/ai/configuration',
    action: 'receipt',
    body: ai.updateConfigurationBody,
    errors: aiEditErrors,
    responses: { 200: json(ai.aiConfiguration) },
  }),
  listAiProfiles: endpoint({
    operationId: 'listAiProfiles',
    method: 'GET',
    path: '/v1/ai/profiles',
    responses: { 200: json(ai.aiItems(ai.aiProfile)) },
  }),
  createAiProfile: endpoint({
    operationId: 'createAiProfile',
    method: 'POST',
    path: '/v1/ai/profiles',
    action: 'receipt',
    body: ai.createProfileBody,
    errors: aiEditErrors,
    responses: { 201: json(ai.aiProfile) },
  }),
  updateAiProfile: endpoint({
    operationId: 'updateAiProfile',
    method: 'PUT',
    path: '/v1/ai/profiles/:id',
    action: 'receipt',
    params: ai.aiIdParams,
    body: ai.updateProfileBody,
    errors: aiEditErrors,
    responses: { 200: json(ai.aiProfile) },
  }),
  listAiProfileRevisions: endpoint({
    operationId: 'listAiProfileRevisions',
    method: 'GET',
    path: '/v1/ai/profiles/:id/revisions',
    params: ai.aiIdParams,
    query: ai.aiHistoryQuery,
    errors: ['not_found'],
    responses: { 200: json(ai.aiHistory) },
  }),
  listAiIncompleteChecks: endpoint({
    operationId: 'listAiIncompleteChecks',
    method: 'GET',
    path: '/v1/ai/incomplete-checks',
    query: ai.aiIncompleteChecksQuery,
    errors: ['invalid_request', 'storage_unavailable'],
    responses: { 200: json(ai.aiIncompleteChecks) },
  }),
  listAiReadiness: endpoint({
    operationId: 'listAiReadiness',
    method: 'GET',
    path: '/v1/ai/readiness',
    responses: { 200: json(ai.aiItems(ai.aiReadiness)) },
  }),
  listAiEmbeddingSpaces: endpoint({
    operationId: 'listAiEmbeddingSpaces',
    method: 'GET',
    path: '/v1/ai/embedding-spaces',
    responses: { 200: json(ai.aiItems(ai.aiSpace)) },
  }),
  getAiEmbeddingsStatus: endpoint({
    operationId: 'getAiEmbeddingsStatus',
    method: 'GET',
    path: '/v1/ai/embeddings/status',
    query: ai.aiEmbeddingsStatusQuery,
    responses: {
      200: json(z.union([ai.aiEmbeddingsStatus, ai.aiEmbeddingsProgress])),
    },
  }),
  getAiUsage: endpoint({
    operationId: 'getAiUsage',
    method: 'GET',
    path: '/v1/ai/usage',
    query: ai.aiUsageQuery,
    responses: { 200: json(ai.aiItems(ai.aiUsageGroup)) },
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
  notifySlackClientOpen: endpoint({
    operationId: 'notifySlackClientOpen',
    method: 'POST',
    path: '/v1/sources/slack/client-open',
    action: 'receipt',
    responses: { 204: noContent },
  }),
  syncSource: endpoint({
    operationId: 'syncSource',
    method: 'POST',
    path: '/v1/sources/:id/sync',
    action: 'receipt',
    params: sourceIdParams,
    responses: { 202: json(sourceSyncResult) },
    errors: ['not_found', 'source_state_conflict'],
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
  getConversation: endpoint({
    operationId: 'getConversation',
    method: 'GET',
    path: '/v1/conversations/:address',
    params: conversationParams,
    query: conversationQuery,
    responses: {
      200: json(conversationCatalogResponse),
      404: json(conversationNotFound),
    },
    errors: ['not_found'],
  }),
  getItemAttention: endpoint({
    operationId: 'getItemAttention',
    method: 'GET',
    path: '/v1/items/:id/attention',
    params: attention.attentionParams,
    query: attention.attentionDetailQuery,
    responses: {
      200: json(
        z.union([attention.itemAttention, attention.extendedItemAttention]),
      ),
    },
    errors: ['not_found'],
  }),
  markItemDone: endpoint({
    operationId: 'markItemDone',
    method: 'POST',
    path: '/v1/items/:id/done',
    action: 'receipt',
    params: attention.attentionParams,
    body: attention.attentionChoiceBody,
    responses: { 200: json(attention.attentionActionResult) },
    errors: ['not_found', 'attention_scope_changed'],
  }),
  muteItem: endpoint({
    operationId: 'muteItem',
    method: 'POST',
    path: '/v1/items/:id/mute',
    action: 'receipt',
    params: attention.attentionParams,
    body: attention.attentionChoiceBody,
    responses: { 200: json(attention.attentionActionResult) },
    errors: ['not_found', 'attention_scope_changed'],
  }),
  undoAttentionChoice: endpoint({
    operationId: 'undoAttentionChoice',
    method: 'POST',
    path: '/v1/actions/:actionId/undo',
    action: 'receipt',
    params: attention.attentionUndoParams,
    body: attention.attentionUndoBody,
    responses: { 200: json(attention.attentionActionResult) },
    errors: ['not_found', 'attention_undo_conflict'],
  }),
  openItem: endpoint({
    operationId: 'openItem',
    method: 'POST',
    path: '/v1/items/:id/open',
    action: 'receipt',
    params: attention.attentionParams,
    body: attention.attentionOpenBody,
    responses: { 200: json(attention.attentionActionResult) },
    errors: ['not_found', 'attention_scope_changed'],
  }),
  getSettings: endpoint({
    operationId: 'getSettings',
    method: 'GET',
    path: '/v1/settings',
    responses: { 200: json(attention.serviceSettings) },
  }),
  getAttentionPolicy: endpoint({
    operationId: 'getAttentionPolicy',
    method: 'GET',
    path: '/v1/attention/policy',
    query: attention.attentionQuery,
    responses: { 200: json(attention.attentionPolicy) },
    errors: [],
  }),
  getAttentionTodo: endpoint({
    operationId: 'getAttentionTodo',
    method: 'GET',
    path: '/v1/attention/todo',
    query: attention.attentionQuery,
    responses: { 200: json(attention.attentionTodo) },
    errors: [],
  }),
  listParticipants: endpoint({
    operationId: 'listParticipants',
    method: 'GET',
    path: '/v1/participants',
    query: participants.participantListQuery,

    responses: { 200: json(participants.participantPage) },
    errors: [],
  }),
  getParticipant: endpoint({
    operationId: 'getParticipant',
    method: 'GET',
    path: '/v1/participants/:participantId',
    params: participants.participantParams,

    responses: { 200: json(participants.participantDetail) },
    errors: ['not_found'],
  }),
  getAccountParticipant: endpoint({
    operationId: 'getAccountParticipant',
    method: 'GET',
    path: '/v1/accounts/:accountId/participant',
    params: participants.accountParticipantParams,
    responses: { 200: json(participants.participantIdentity) },
    errors: ['not_found'],
  }),
  setParticipantLabel: endpoint({
    operationId: 'setParticipantLabel',
    method: 'PUT',
    path: '/v1/participants/:participantId/labels/:label',
    params: participants.participantLabelParams,
    body: participants.participantLabelBody,
    action: 'receipt',
    responses: { 204: { schema: z.undefined(), mediaType: '' } },
    errors: ['not_found', 'participant_view_changed'],
  }),
  setParticipantImportance: endpoint({
    operationId: 'setParticipantImportance',
    method: 'PUT',
    path: '/v1/participants/:participantId/importance',
    params: participants.participantParams,
    body: participants.participantImportanceBody,
    action: 'receipt',
    responses: { 204: { schema: z.undefined(), mediaType: '' } },
    errors: ['not_found', 'participant_view_changed'],
  }),
  assignParticipantChoice: endpoint({
    operationId: 'assignParticipantChoice',
    method: 'POST',
    path: '/v1/participants/:participantId/choices/:choiceId/assignment',
    params: participants.participantChoiceParams,
    body: participants.participantRevision,
    action: 'receipt',
    responses: { 204: { schema: z.undefined(), mediaType: '' } },
    errors: [
      'not_found',
      'participant_view_changed',
      'participant_choice_conflict',
    ],
  }),
  listTopics: endpoint({
    operationId: 'listTopics',
    method: 'GET',
    path: '/v1/topics',
    query: topics.topicQuery,
    responses: { 200: json(topics.topicPage) },
    errors: ['not_found', 'topic_conflict'],
  }),
  createTopic: endpoint({
    operationId: 'createTopic',
    method: 'POST',
    path: '/v1/topics',
    body: topics.topicCreate,
    action: 'receipt',
    responses: { 201: json(topics.topicDetail) },
    errors: ['not_found', 'topic_conflict'],
  }),
  getTopic: endpoint({
    operationId: 'getTopic',
    method: 'GET',
    path: '/v1/topics/:topicId',
    params: topics.topicParams,
    query: topics.topicQuery,
    responses: { 200: json(topics.topicDetail) },
    errors: ['not_found', 'topic_conflict'],
  }),
  updateTopic: endpoint({
    operationId: 'updateTopic',
    method: 'PATCH',
    path: '/v1/topics/:topicId',
    params: topics.topicParams,
    body: topics.topicPatch,
    action: 'receipt',
    responses: { 200: json(topics.topicDetail) },
    errors: ['not_found', 'topic_conflict'],
  }),
  archiveTopic: endpoint({
    operationId: 'archiveTopic',
    method: 'POST',
    path: '/v1/topics/:topicId/archive',
    params: topics.topicParams,
    body: topics.topicRevision,
    action: 'receipt',
    responses: { 200: json(topics.topicDetail) },
    errors: ['not_found', 'topic_conflict'],
  }),
  deleteTopic: endpoint({
    operationId: 'deleteTopic',
    method: 'DELETE',
    path: '/v1/topics/:topicId',
    params: topics.topicParams,
    body: topics.topicRevision,
    action: 'receipt',
    responses: { 204: { schema: z.undefined(), mediaType: '' } },
    errors: ['not_found', 'topic_conflict'],
  }),
  mergeTopic: endpoint({
    operationId: 'mergeTopic',
    method: 'POST',
    path: '/v1/topics/:topicId/merge',
    params: topics.topicParams,
    body: topics.topicMerge,
    action: 'receipt',
    responses: { 200: json(topics.topicDetail) },
    errors: ['not_found', 'topic_conflict'],
  }),
  listTopicMappings: endpoint({
    operationId: 'listTopicMappings',
    method: 'GET',
    path: '/v1/topics/:topicId/mappings',
    params: topics.topicParams,
    query: topics.topicQuery,
    responses: { 200: json(topics.mappingPage) },
    errors: ['not_found', 'topic_conflict'],
  }),
  addTopicMapping: endpoint({
    operationId: 'addTopicMapping',
    method: 'POST',
    path: '/v1/topics/:topicId/mappings',
    params: topics.topicParams,
    body: topics.mappingWrite,
    action: 'receipt',
    responses: {
      200: json(topics.mappingResult),
      201: json(topics.mappingResult),
    },
    errors: ['not_found', 'topic_conflict'],
  }),
  updateTopicMapping: endpoint({
    operationId: 'updateTopicMapping',
    method: 'PATCH',
    path: '/v1/topics/:topicId/mappings/:mappingId',
    params: topics.mappingParams,
    body: topics.mappingWrite,
    action: 'receipt',
    responses: { 200: json(topics.mappingResult) },
    errors: ['not_found', 'topic_conflict'],
  }),
  deleteTopicMapping: endpoint({
    operationId: 'deleteTopicMapping',
    method: 'DELETE',
    path: '/v1/topics/:topicId/mappings/:mappingId',
    params: topics.mappingParams,
    body: topics.topicRevision,
    action: 'receipt',
    responses: { 204: { schema: z.undefined(), mediaType: '' } },
    errors: ['not_found', 'topic_conflict'],
  }),
  listTopicMappingOptions: endpoint({
    operationId: 'listTopicMappingOptions',
    method: 'GET',
    path: '/v1/topic-mapping-options',
    query: topics.mappingOptionsQuery,
    responses: { 200: json(topics.mappingOptions) },
    errors: ['not_found', 'topic_conflict'],
  }),
  listConversationTopics: endpoint({
    operationId: 'listConversationTopics',
    method: 'GET',
    path: '/v1/conversations/:address/topics',
    params: conversationParams,
    responses: { 200: json(topics.topicDecisions) },
    errors: ['not_found', 'topic_conflict'],
  }),
  setConversationTopic: endpoint({
    operationId: 'setConversationTopic',
    method: 'PUT',
    path: '/v1/conversations/:address/topics',
    params: conversationParams,
    body: topics.topicChoice,
    action: 'receipt',
    responses: { 200: json(topics.topicDecision) },
    errors: ['not_found', 'topic_conflict'],
  }),
  getProfile: endpoint({
    operationId: 'getProfile',
    method: 'GET',
    path: '/v1/profile',
    responses: { 200: json(profile.profile) },
  }),
  getProfileSuggestions: endpoint({
    operationId: 'getProfileSuggestions',
    method: 'GET',
    path: '/v1/profile/suggestions',
    responses: { 200: json(profile.profileSuggestions) },
  }),
  putProfileManager: endpoint({
    operationId: 'putProfileManager',
    method: 'PUT',
    path: '/v1/profile/manager',
    body: participants.participantParams,
    action: 'receipt',
    responses: { 204: noContent },
    errors: ['not_found'],
  }),
  addProfileVip: endpoint({
    operationId: 'addProfileVip',
    method: 'POST',
    path: '/v1/profile/vips/:participantId',
    params: participants.participantParams,
    action: 'receipt',
    responses: { 204: noContent },
    errors: ['not_found'],
  }),
  removeProfileVip: endpoint({
    operationId: 'removeProfileVip',
    method: 'DELETE',
    path: '/v1/profile/vips/:participantId',
    params: participants.participantParams,
    action: 'receipt',
    responses: { 204: noContent },
    errors: ['not_found'],
  }),
  addImportantPlace: endpoint({
    operationId: 'addImportantPlace',
    method: 'POST',
    path: '/v1/profile/important-places/:placeId',
    params: profile.profilePlaceParams,
    action: 'receipt',
    responses: { 204: noContent },
    errors: ['not_found'],
  }),
  removeImportantPlace: endpoint({
    operationId: 'removeImportantPlace',
    method: 'DELETE',
    path: '/v1/profile/important-places/:placeId',
    params: profile.profilePlaceParams,
    action: 'receipt',
    responses: { 204: noContent },
    errors: ['not_found'],
  }),
  getOnboarding: endpoint({
    operationId: 'getOnboarding',
    method: 'GET',
    path: '/v1/onboarding',
    responses: { 200: json(setup.onboarding) },
  }),
  actOnboardingStep: endpoint({
    operationId: 'actOnboardingStep',
    method: 'POST',
    path: '/v1/onboarding/steps/:step',
    params: setup.onboardingParams,
    body: setup.onboardingAction,
    action: 'receipt',
    responses: { 200: json(setup.onboarding) },
    errors: ['setup_conflict'],
  }),
  getSlackSetupProgress: endpoint({
    operationId: 'getSlackSetupProgress',
    method: 'GET',
    path: '/v1/sources/slack/setup-progress',
    responses: { 200: json(setup.slackSetupProgress) },
  }),
  putSlackSetupProgress: endpoint({
    operationId: 'putSlackSetupProgress',
    method: 'PUT',
    path: '/v1/sources/slack/setup-progress',
    body: setup.slackSetupAction,
    action: 'receipt',
    responses: { 200: json(setup.slackSetupProgress) },
    errors: ['setup_conflict'],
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
  query?: unknown,
): unknown {
  const response = route.responses[status];
  if (response) {
    const schema =
      status === 200 && route.operationId === 'getAiEmbeddingsStatus'
        ? ai.aiEmbeddingsStatusQuery.parse(query ?? {}).detail === 'progress'
          ? ai.aiEmbeddingsProgress
          : ai.aiEmbeddingsStatus
        : status === 200 && route.operationId === 'getItemAttention'
          ? attention.attentionDetailQuery.parse(query ?? {}).includeChoiceState
            ? attention.extendedItemAttention
            : attention.itemAttention
          : response.schema;
    const parsed = schema.safeParse(body);
    if (parsed.success) return parsed.data;
  }
  return validateError(route, status, body);
}
