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
  typeface: 'inter',
  density: 'compact',
};
