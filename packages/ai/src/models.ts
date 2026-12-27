import {
  ConfigError,
  type Destination,
  type LanguageSettings,
} from './config.js';

type Provider = Pick<Destination, 'protocol' | 'baseAddress'>;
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

export function supportsNativeSchema(target: Provider, model: string) {
  return (
    new URL(target.baseAddress).origin === 'https://api.openai.com' &&
    /^(gpt-4o|gpt-4\.1|gpt-5)(-|$)/.test(model)
  );
}

export function unsupportedLanguageSettings(
  target: Provider,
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

/** Reject options the adapter cannot express. Model-dependent facts are
 * applied when the saved model list is known. */
export function validateSettings(
  provider: Provider | null,
  settings: LanguageSettings,
) {
  if (
    provider === null
      ? Object.values(settings).some((value) => value !== undefined)
      : provider.protocol === 'openai-compatible' &&
        (settings.thinking || settings.effort === 'max')
  )
    throw new ConfigError('invalid_config');
}
