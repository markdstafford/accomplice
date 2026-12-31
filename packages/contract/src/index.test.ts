import { expect, test } from 'vitest';
import {
  appearanceKeys,
  conversationPreferenceDefaults,
  conversationPreferenceKeys,
  conversationPreferenceSchemas,
  packageName,
  readConversationPreferences,
  servicePreferenceDefaults,
  servicePreferenceSchemas,
} from './index.js';

test('exports its workspace package name', () => {
  expect(packageName).toBe('@accomplice/contract');
});

test('rejected events are logged only after the owner turns it on', () => {
  expect(servicePreferenceDefaults).toEqual({ logRejectedEvents: false });
  const { logRejectedEvents } = servicePreferenceSchemas;
  expect(logRejectedEvents.parse(true)).toBe(true);
  for (const invalid of [null, 1, 'true', {}])
    expect(logRejectedEvents.safeParse(invalid).success).toBe(false);
});

test('conversation preferences have strict, separate schemas and read-only defaults', () => {
  const values = {
    conversationAvatars: [true, false],
    conversationDates: ['both', 'relative', 'calendar'],
    conversationTimeFormat: ['system', '12-hour', '24-hour'],
    conversationPlaceDividerAlignment: ['right', 'center'],
    conversationFollowUpTimes: ['hover-or-focus', 'always'],
  };
  expect(conversationPreferenceKeys).toEqual(Object.keys(values));
  expect(appearanceKeys).toEqual([
    'themeMode',
    'accent',
    'appIcon',
    'typeface',
    'density',
  ]);
  for (const key of conversationPreferenceKeys) {
    const schema = conversationPreferenceSchemas[key];
    for (const value of values[key]) expect(schema.parse(value)).toBe(value);
    for (const invalid of [null, 1, {}, [], 'unknown', 'true', 'false'])
      expect(schema.safeParse(invalid).success).toBe(false);
    if (key !== 'conversationAvatars')
      expect(schema.safeParse(false).success).toBe(false);
  }
  expect(conversationPreferenceDefaults).toEqual({
    conversationAvatars: true,
    conversationDates: 'both',
    conversationTimeFormat: 'system',
    conversationPlaceDividerAlignment: 'right',
    conversationFollowUpTimes: 'hover-or-focus',
  });
  expect(readConversationPreferences({})).toEqual(
    conversationPreferenceDefaults,
  );
  expect(
    readConversationPreferences({
      conversationAvatars: false,
      conversationDates: 'calendar',
    }),
  ).toEqual({
    ...conversationPreferenceDefaults,
    conversationAvatars: false,
    conversationDates: 'calendar',
  });
});
