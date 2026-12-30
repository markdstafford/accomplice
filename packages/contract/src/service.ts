import { z } from 'zod';

export const identifier = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
export const configNamespaceParams = z.strictObject({ namespace: identifier });
export const configKeyParams = configNamespaceParams.extend({
  key: identifier,
});
export const secretParams = z.strictObject({ name: identifier });

export const configBody = z.strictObject({ value: z.json() });
export const secretBody = z.strictObject({ value: z.string().min(1) });

export const releaseVersionPattern =
  /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?![\s\S])/;
const healthVersion = {
  version: z.string().regex(releaseVersionPattern),
  contractVersion: z.literal(1),
};
export const healthFailureReason = z.enum([
  'backup_failed',
  'migration_failed',
  'downgrade_blocked',
  'storage_floor_invalid',
  'startup_failed',
]);
export const readyHealthResponse = z.strictObject({
  ...healthVersion,
  status: z.literal('ready'),
  database: z.literal('ok'),
});
export const unavailableHealthResponse = z.union([
  z.strictObject({
    ...healthVersion,
    status: z.enum(['starting', 'updating']),
    database: z.literal('unavailable'),
  }),
  z.strictObject({
    ...healthVersion,
    status: z.literal('error'),
    database: z.literal('unavailable'),
    reason: healthFailureReason,
  }),
]);
export const healthResponse = z.union([
  readyHealthResponse,
  unavailableHealthResponse,
]);
export type HealthFailureReason = z.infer<typeof healthFailureReason>;
export const configRecordResponse = z.object({
  namespace: identifier,
  key: identifier,
  value: z.json(),
  revision: z.int().positive(),
  updatedAtMs: z.int(),
});
export const configListResponse = z.object({
  namespace: identifier,
  records: z.array(configRecordResponse),
});
export const secretResponse = z.object({
  name: identifier,
  present: z.boolean(),
});
export const secretSetResponse = secretResponse.extend({
  present: z.literal(true),
});
export const ordinaryError = z.strictObject({
  code: z.enum([
    'forbidden',
    'unauthorized',
    'starting',
    'not_found',
    'reserved_secret',
    'invalid_request',
    'invalid_config',
    'ai_edit_conflict',
    'ai_account_connected',
    'ai_action_unsupported',
    'ai_key_rejected',
    'ai_provider_unanswered',
    'topic_conflict',
    'attention_scope_changed',
    'attention_undo_conflict',
    'participant_view_changed',
    'participant_choice_conflict',
    'payload_too_large',
    'unknown_namespace',
    'storage_unavailable',
    'view_catching_up',
    'internal_error',
    'idempotency_key_reused',
    'idempotency_in_progress',
    'slack_source_exists',
    'source_state_conflict',
    'setup_conflict',
    'scratch_item_exists',
    'scratch_capacity',
  ]),
  message: z.string(),
});
export const errorResponse = z.strictObject({
  error: ordinaryError,
});

export type ConfigNamespaceParams = z.infer<typeof configNamespaceParams>;
export type ConfigKeyParams = z.infer<typeof configKeyParams>;
export type SecretParams = z.infer<typeof secretParams>;
export type ConfigBody = z.infer<typeof configBody>;
export type SecretBody = z.infer<typeof secretBody>;
export type HealthResponse = z.infer<typeof healthResponse>;
export type ConfigRecordResponse = z.infer<typeof configRecordResponse>;
export type ConfigListResponse = z.infer<typeof configListResponse>;
export type SecretResponse = z.infer<typeof secretResponse>;
export type SecretSetResponse = z.infer<typeof secretSetResponse>;
export type ErrorResponse = z.infer<typeof errorResponse>;
