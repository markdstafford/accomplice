import { ConfigError, type Settings, type Target } from './config.js';
import type { Kind } from './tasks.js';

type RemoteTarget = Extract<Target, { kind: 'remote' }>;
type LanguageSettings = Exclude<Settings, { dimension: number }>;
type Effort = NonNullable<LanguageSettings['effort']>;

export type LanguageCapabilities = {
  effort?: boolean | undefined;
  effortLevels?: Partial<Record<Effort, boolean | undefined>> | undefined;
  thinking?: boolean | undefined;
};

// Fallback facts, not an allowlist of accepted model IDs. A new model is
// unverified until discovery or inference supplies evidence about it.
const claudeFallbacks: readonly [RegExp, LanguageCapabilities][] = [
  [/^claude-(opus|sonnet|haiku)-5-5($|-)/, { effort: true, thinking: true }],
  [/^claude-(opus-4-[5678]|sonnet-4-6)($|-)/, { effort: true, thinking: true }],
  [/^claude-sonnet-4-5($|-)/, { effort: true, thinking: false }],
  [/^claude-haiku-4-5($|-)/, { effort: false, thinking: false }],
];
const openAiFallbacks: readonly [RegExp, LanguageCapabilities][] = [
  [/^(o[134]|gpt-5)($|-)/, { effort: true }],
  [/^gpt-(4o|4\.1)($|-)/, { effort: false }],
];

export function supportsNativeSchema(target: RemoteTarget, model: string) {
  return (
    new URL(target.baseAddress).origin === 'https://api.openai.com' &&
    /^(gpt-4o|gpt-4\.1|gpt-5)(-|$)/.test(model)
  );
}

export function unsupportedLanguageSettings(
  target: RemoteTarget,
  model: string,
  settings: LanguageSettings,
  discovered: LanguageCapabilities = {},
) {
  const table =
    target.protocol === 'anthropic-messages'
      ? claudeFallbacks
      : openAiFallbacks;
  const fallback = table.find(([pattern]) => pattern.test(model))?.[1];
  const effort = settings.effort;
  return (
    (!!effort &&
      (discovered.effortLevels?.[effort] ??
        discovered.effort ??
        fallback?.effort) === false) ||
    (!!settings.thinking &&
      (discovered.thinking ?? fallback?.thinking) === false)
  );
}

export function validateOperation(
  kind: Kind,
  target: Target,
  settings: Settings,
) {
  if (target.kind === 'local') {
    if (kind !== 'embedding') throw new ConfigError('invalid_config');
    return;
  }
  if (target.kind === 'subscription') {
    if (kind !== 'language' || 'dimension' in settings)
      throw new ConfigError('invalid_config');
    return;
  }
  if (kind === 'embedding' && target.protocol === 'anthropic-messages')
    throw new ConfigError('invalid_config');
  // Reject options this adapter cannot express. Model-dependent fallback
  // facts are applied during discovery, where reported capabilities can win.
  if (
    target.protocol === 'openai-compatible' &&
    !('dimension' in settings) &&
    (settings.thinking || settings.effort === 'max')
  )
    throw new ConfigError('invalid_config');
}
