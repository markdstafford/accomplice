import { z } from 'zod';

export const protocols = ['anthropic-messages', 'openai-compatible'] as const;
export const statuses = [
  'unchecked',
  'valid',
  'invalid',
  'missing',
  'pending-download',
] as const;
export const reasons = [
  'missing-credential',
  'choose-model',
  'unchecked',
  'unauthorized',
  'unreachable',
  'model-unavailable',
  'operation-unsupported',
  'invalid-settings',
  'runtime-unavailable',
  'model-file-missing',
] as const;
export type Reason = (typeof reasons)[number];
export type CheckStatus = (typeof statuses)[number];
export interface Check {
  status: CheckStatus;
  reason: Reason | null;
  checkedAt: number | null;
}
export const unchecked: Check = {
  status: 'unchecked',
  reason: null,
  checkedAt: null,
};
const name = z.string().trim().min(1).max(256);
const id = z.string().min(1).max(128);
const version = z.int().positive();
export const endpointInput = z.strictObject({
  name,
  protocol: z.enum(protocols),
  baseAddress: z.string().trim().min(1).max(2048),
  credentialId: id.nullable(),
  allowInsecureLoopback: z.boolean().optional(),
});
export type EndpointInput = z.infer<typeof endpointInput>;
export type Destination = Omit<
  EndpointInput,
  'name' | 'allowInsecureLoopback'
> & { allowInsecureLoopback: boolean };
export const languageSettings = z.strictObject({
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  thinking: z.literal('adaptive').optional(),
  maxOutputTokens: version.optional(),
});
export const embeddingSettings = z.strictObject({
  dimension: version,
  unitRecipeId: name,
  topicRecipeId: name,
});
export function supportsEmbeddingSettings(settings: unknown): boolean {
  const parsed = embeddingSettings.safeParse(settings);
  return (
    parsed.success &&
    parsed.data.dimension <= 4096 &&
    parsed.data.unitRecipeId === 'unit:v2' &&
    parsed.data.topicRecipeId === 'topic:v2'
  );
}
const localInput = z.strictObject({
  kind: z.literal('local'),
  runtime: z.literal('node-llama-cpp'),
  fileName: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}\.gguf$/),
  checksum: z.string().regex(/^(sha256:[a-f0-9]{64}|owner-pending-checksum)$/),
});
/** A model on one of the owner's connections. The connection holds the rest. */
export const connectionTarget = z.strictObject({
  kind: z.literal('remote'),
  connectionId: id,
});
export type ConnectionTarget = z.infer<typeof connectionTarget>;
// Targets saved before connections existed. They explain old results and are
// never used to send.
const historicalRemote = z.strictObject({
  kind: z.literal('remote'),
  endpointId: id,
  pinnedModelVersion: name.optional(),
  protocol: z.enum(protocols),
  baseAddress: z.string(),
  credentialId: id.nullable(),
  allowInsecureLoopback: z.boolean(),
});
const historicalSubscription = z.strictObject({
  kind: z.literal('subscription'),
  connectionId: z.literal('claude-team'),
  bindingRevision: version,
});
export const profileInput = z.strictObject({
  name,
  kind: z.literal('language'),
  model: name,
  target: connectionTarget,
  settings: languageSettings,
});
export type ProfileInput = z.infer<typeof profileInput>;
export type LanguageSettings = z.infer<typeof languageSettings>;
export const targetSnapshot = z.union([
  connectionTarget,
  historicalRemote,
  localInput,
  historicalSubscription,
]);
export type Target = z.infer<typeof targetSnapshot>;
export const targetSettings = z.union([languageSettings, embeddingSettings]);
export type Settings = z.infer<typeof targetSettings>;
export const onConnection = (target: Target): target is ConnectionTarget =>
  target.kind === 'remote' && 'connectionId' in target;
export class ConfigError extends Error {
  constructor(
    readonly code:
      | 'invalid_config'
      | 'not_found'
      | 'ai_edit_conflict'
      | 'ai_account_connected'
      | 'ai_action_unsupported',
  ) {
    super(code);
  }
}

export function normalizeEndpoint(input: EndpointInput): Destination {
  let url: URL;
  try {
    url = new URL(input.baseAddress);
  } catch {
    throw new ConfigError('invalid_config');
  }
  const mode = input.allowInsecureLoopback ?? false;
  // Check the lexical host as URL canonicalizes alternate IPv4 representations.
  const authority = /^(https?):\/\/([^/?#\\]+)/i.exec(input.baseAddress);
  if (
    !authority ||
    url.username ||
    url.password ||
    /[@?#\\]/.test(input.baseAddress) ||
    [...input.baseAddress].some(
      (c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127,
    ) ||
    (url.protocol !== 'https:' && url.protocol !== 'http:')
  )
    throw new ConfigError('invalid_config');
  if (
    url.protocol === 'http:'
      ? input.protocol !== 'openai-compatible' ||
        input.credentialId !== null ||
        !mode ||
        !/^(127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(authority[2]!)
      : mode
  )
    throw new ConfigError('invalid_config');
  return {
    protocol: input.protocol,
    baseAddress: url.href.replace(/\/+$/, ''),
    credentialId: input.credentialId,
    allowInsecureLoopback: mode,
  };
}
export function sameDestination(a: Destination, b: Destination): boolean {
  return (
    a.protocol === b.protocol &&
    a.baseAddress === b.baseAddress &&
    a.credentialId === b.credentialId &&
    a.allowInsecureLoopback === b.allowInsecureLoopback
  );
}
