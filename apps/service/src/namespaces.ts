import { registerLifecycleTuning } from '@accomplice/lifecycle';
import { registerConversationTuning } from '@accomplice/conversations';
import { backfillDays } from '@accomplice/source-slack';
import {
  appearanceKeys,
  appearanceSchemas,
  managerFieldLabel,
  motionPreference,
  shortcutsPreference,
} from '@accomplice/contract';
import { NamespaceRegistry, secretRef } from '@accomplice/store';
import { z } from 'zod';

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
  for (const key of appearanceKeys)
    registry.registerKey('ui', key, appearanceSchemas[key]);
  registry.register('slack', backfillDays, 'backfillDays');
  registry.registerKey('slack', 'managerFieldLabel', managerFieldLabel);
  registerConversationTuning(registry);
  registerLifecycleTuning(registry);
  if (composition === 'development') registerDevelopment(registry);
  for (const register of registrations) register(registry);
  return registry;
}
