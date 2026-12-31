import { registerLifecycleTuning } from '@accomplice/lifecycle';
import { registerConversationTuning } from '@accomplice/conversations';
import { backfillDays } from '@accomplice/source-slack';
import {
  appearanceKeys,
  conversationPreferenceKeys,
  conversationPreferenceSchemas,
  appearanceSchemas,
  managerFieldLabel,
  motionPreference,
  servicePreferenceKeys,
  servicePreferenceSchemas,
  shortcutsPreference,
} from '@accomplice/contract';
import { NamespaceRegistry, secretRef } from '@accomplice/store';
import { z } from 'zod';
import { normalizeTimeZone } from '@accomplice/views';

export type Composition = 'standard' | 'development';
type Register = (registry: NamespaceRegistry) => void;

function registerDevelopment(registry: NamespaceRegistry): void {
  registry.register(
    'dev.test',
    z.strictObject({ enabled: z.boolean(), credential: secretRef.optional() }),
  );
}

export function composeNamespaces(
  composition: Composition,
  registrations: readonly Register[] = [],
): NamespaceRegistry {
  const registry = new NamespaceRegistry();
  registry.register('ui', motionPreference, 'motion');
  registry.registerKey('ui', 'shortcuts', shortcutsPreference);
  registry.registerKey(
    'ui',
    'timeZone',
    z
      .string()
      .max(128)
      .transform((value, ctx) => {
        const zone = normalizeTimeZone(value);
        if (zone) return zone;
        ctx.addIssue({ code: 'custom', message: 'Expected an IANA time zone' });
        return z.NEVER;
      }),
  );
  for (const key of appearanceKeys)
    registry.registerKey('ui', key, appearanceSchemas[key]);
  for (const key of conversationPreferenceKeys)
    registry.registerKey('ui', key, conversationPreferenceSchemas[key]);
  for (const key of servicePreferenceKeys)
    registry.registerKey('ui', key, servicePreferenceSchemas[key]);
  registry.register('slack', backfillDays, 'backfillDays');
  registry.registerKey('slack', 'managerFieldLabel', managerFieldLabel);
  registerConversationTuning(registry);
  registerLifecycleTuning(registry);
  if (composition === 'development') registerDevelopment(registry);
  for (const register of registrations) register(registry);
  return registry;
}
