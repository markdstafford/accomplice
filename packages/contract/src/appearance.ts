import { z } from 'zod';

export const appearanceSchemas = {
  themeMode: z.enum(['system', 'light', 'dark']),
  accent: z.enum([
    'rosewater',
    'flamingo',
    'pink',
    'mauve',
    'red',
    'maroon',
    'peach',
    'yellow',
    'green',
    'teal',
    'sky',
    'sapphire',
    'blue',
    'lavender',
  ]),
  appIcon: z.enum(['check', 'stack']),
  typeface: z.enum(['inter', 'system']),
  density: z.enum(['compact', 'regular']),
};
export type AppearanceKey = keyof typeof appearanceSchemas;
export type AppearanceValues = {
  [K in AppearanceKey]: z.infer<(typeof appearanceSchemas)[K]>;
};
export const appearanceKeys = Object.keys(appearanceSchemas) as AppearanceKey[];
export const appearanceDefaults: AppearanceValues = {
  themeMode: 'system',
  accent: 'mauve',
  appIcon: 'check',
  typeface: 'inter',
  density: 'compact',
};

export const conversationPreferenceSchemas = {
  conversationAvatars: z.boolean(),
  conversationDates: z.enum(['both', 'relative', 'calendar']),
  conversationTimeFormat: z.enum(['system', '12-hour', '24-hour']),
  conversationPlaceDividerAlignment: z.enum(['right', 'center']),
  conversationFollowUpTimes: z.enum(['hover-or-focus', 'always']),
};
export type ConversationPreferenceKey =
  keyof typeof conversationPreferenceSchemas;
export type ConversationPreferences = {
  [K in ConversationPreferenceKey]: z.infer<
    (typeof conversationPreferenceSchemas)[K]
  >;
};
export const conversationPreferenceKeys = Object.keys(
  conversationPreferenceSchemas,
) as ConversationPreferenceKey[];
export const conversationPreferenceDefaults: ConversationPreferences = {
  conversationAvatars: true,
  conversationDates: 'both',
  conversationTimeFormat: 'system',
  conversationPlaceDividerAlignment: 'right',
  conversationFollowUpTimes: 'hover-or-focus',
};

export function readConversationPreferences(
  values: Partial<ConversationPreferences>,
): ConversationPreferences {
  return Object.fromEntries(
    conversationPreferenceKeys.map((key) => [
      key,
      values[key] ?? conversationPreferenceDefaults[key],
    ]),
  ) as ConversationPreferences;
}

/** Preferences about the local service rather than how the app looks. */
export const servicePreferenceSchemas = { logRejectedEvents: z.boolean() };
export type ServicePreferenceKey = keyof typeof servicePreferenceSchemas;
export type ServicePreferences = {
  [K in ServicePreferenceKey]: z.infer<(typeof servicePreferenceSchemas)[K]>;
};
export const servicePreferenceKeys = Object.keys(
  servicePreferenceSchemas,
) as ServicePreferenceKey[];
export const servicePreferenceDefaults: ServicePreferences = {
  logRejectedEvents: false,
};
export const rejectedEventLogKey =
  'logRejectedEvents' satisfies ServicePreferenceKey;
