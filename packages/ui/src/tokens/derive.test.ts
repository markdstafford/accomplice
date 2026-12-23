import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { renderThemeCss } from '../../scripts/generate-theme.ts';
import { applyPalette } from '../index.ts';
import { deriveTheme } from './derive.ts';
import type { Palette, Theme } from './derive.ts';
import { avatarRoles, pairings } from './pairings.ts';
import {
  accentNames,
  avatarHueOrder,
  schemes,
  shippedTheme,
} from './shipped.ts';
import { themeVariables } from './variables.ts';

function relativeLuminance(hex: string) {
  const linear = (at: number) => {
    const channel = Number(`0x${hex.substring(at, at + 2)}`) / 255;
    return channel > 0.04045
      ? Math.pow((channel + 0.055) / 1.055, 2.4)
      : channel / 12.92;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

function contrast(a: string, b: string) {
  const light = relativeLuminance(a) + 0.05;
  const dark = relativeLuminance(b) + 0.05;
  return light > dark ? light / dark : dark / light;
}

const backgrounds = [
  'bg',
  'bg-sunken',
  'bg-deep',
  'overlay-bg',
  'accent-tint',
  'accent-tint-strong',
  'ok-tint',
  'warn-tint',
  'danger-tint',
] as const;
const required = {
  text: backgrounds,
  bg: ['text'],
  'text-muted': backgrounds,
  'accent-text': [
    'bg',
    'bg-sunken',
    'bg-deep',
    'overlay-bg',
    'accent-tint',
    'accent-tint-strong',
  ],
  'ok-text': ['bg', 'bg-sunken', 'bg-deep', 'overlay-bg', 'ok-tint'],
  'warn-text': ['bg', 'bg-sunken', 'bg-deep', 'overlay-bg', 'warn-tint'],
  'danger-text': [
    'bg',
    'bg-sunken',
    'bg-deep',
    'overlay-bg',
    'danger-tint',
    'danger-hover',
  ],
  'on-accent': ['accent', 'accent-hover'],
  accent: backgrounds,
  'accent-hover': backgrounds,
  'border-control': backgrounds,
  ring: backgrounds,
} as const;

const expectedPairs: (typeof pairings)[number][] = Object.entries(
  required,
).flatMap(([foreground, surfaces]) =>
  surfaces.map((background) => ({
    foreground: foreground as keyof typeof required,
    background,
    minimum: ['accent', 'accent-hover', 'ring', 'border-control'].includes(
      foreground,
    )
      ? 3
      : 4.5,
  })),
);
for (const foreground of avatarRoles) {
  for (const background of ['bg', 'bg-sunken', 'bg-deep'] as const)
    expectedPairs.push({ foreground, background, minimum: 4.5 });
}

for (const foreground of [
  'accent-text',
  'ok-text',
  'warn-text',
  'danger-text',
] as const) {
  for (const background of foreground === 'danger-text'
    ? (['bg', 'bg-sunken', 'bg-deep', 'overlay-bg'] as const)
    : (['overlay-bg'] as const)) {
    expectedPairs.push({ foreground, background, minimum: 3 });
  }
}

test('the lab inventory covers each required usage and excludes decorative edges', () => {
  expect(pairings).toHaveLength(expectedPairs.length);
  expect(pairings).toEqual(expect.arrayContaining(expectedPairs));
});

function check(name: string, { colors }: Theme) {
  for (const { foreground, background, minimum } of expectedPairs) {
    const measured = contrast(colors[foreground], colors[background]);
    expect(
      measured,
      `${name}: ${foreground} on ${background} measured ${measured}:1`,
    ).toBeGreaterThanOrEqual(minimum);
  }
}

test.each(
  schemes.flatMap((scheme) =>
    accentNames.map((accent) => [scheme, accent] as const),
  ),
)('%s / %s meets all emitted contrast targets', (scheme, accent) => {
  const theme = shippedTheme(scheme, accent);
  check(`${scheme === 'light' ? 'Latte' : 'Macchiato'} / ${accent}`, theme);
  const avatar = avatarRoles.map((role) => theme.colors[role]);
  expect(new Set(avatar).size).toBe(avatarRoles.length);
  expect(avatar).not.toContain(theme.colors.accent);
  expect(avatar).not.toContain(theme.colors['accent-text']);
  expect(new Set(avatarHueOrder)).toEqual(new Set(accentNames));
  expect(avatarHueOrder.slice(0, 2)).toEqual(['blue', 'flamingo']);
  expect(
    contrast(theme.colors.accent, theme.colors['accent-hover']),
  ).toBeGreaterThanOrEqual(1.12);
  expect(
    contrast(theme.colors['danger-tint'], theme.colors['danger-hover']),
  ).toBeGreaterThanOrEqual(1.12);
});

const light: Palette = {
  page: '#ffffff',
  sunken: '#fefefe',
  deep: '#fdfdfd',
  accent: '#4e2077',
  text: '#151515',
  muted: '#404040',
  ok: '#003011',
  warn: '#542000',
  danger: '#870020',
  border: '#cccccc',
  borderStrong: '#dddddd',
};

test.each([
  ['very light', light],
  [
    'very dark',
    {
      ...light,
      page: '#020202',
      sunken: '#010101',
      deep: '#000000',
      overlayTones: ['#080808'],
    },
  ],
  [
    'low saturation',
    {
      ...light,
      page: '#93959a',
      sunken: '#77797a',
      deep: '#747576',
      accent: '#949399',
    },
  ],
  [
    'near clashing',
    {
      ...light,
      accent: '#00ffff',
      ok: '#00ff00',
      warn: '#ffff00',
      danger: '#ff0000',
    },
  ],
  [
    'mixed luminance',
    { ...light, page: '#171823', sunken: '#eeeeee', deep: '#747474' },
  ],
] as const)('%s is deterministic and contrast safe', (name, palette) => {
  const theme = deriveTheme(palette);
  check(name, theme);
  expect(deriveTheme(palette)).toEqual(theme);
});

test('passing swatches and the preferred shipped muted tones survive unchanged', () => {
  const theme = deriveTheme(light);
  expect(theme.colors.text).toBe(light.text);
  expect(theme.colors.accent).toBe(light.accent);
  expect(theme.colors['accent-text']).toBe(light.accent);
  expect(shippedTheme('light').colors['text-muted']).toBe('#5c5f77');
  expect(shippedTheme('dark').colors['text-muted']).toBe('#a5adcb');
});

test('keeps hue when correcting saturated swatches at the edge of sRGB', () => {
  const color = deriveTheme({ ...light, accent: '#f80808' }).colors[
    'accent-text'
  ];
  const [r, g, b] = [1, 3, 5].map((i) =>
    parseInt(color.slice(i, i + 2), 16),
  ) as [number, number, number];
  expect(r).toBeGreaterThan(2 * Math.max(g, b));
  expect(Math.abs(g - b)).toBeLessThan(20);
  expect(color).not.toBe('#f80808');
});

test('checks adjacent sRGB bytes instead of rounding a failing contrast ratio', () => {
  const palette = {
    ...light,
    sunken: light.page,
    deep: light.page,
    accent: light.page,
    ok: light.page,
    warn: light.page,
    danger: light.page,
  };
  expect(contrast('#777777', '#ffffff')).toBeLessThan(4.5);
  expect(deriveTheme({ ...palette, text: '#777777' }).colors.text).toBe(
    '#767676',
  );
  expect(deriveTheme({ ...palette, text: '#767676' }).colors.text).toBe(
    '#767676',
  );
});

test('overlay treatment depends on tone order, not theme name or edge contrast', () => {
  const flat = deriveTheme(light);
  expect(flat.overlay).toBe('edge');
  expect(flat.colors['overlay-bg']).toBe(light.page);
  expect(themeVariables(flat)['--overlay-border']).toBe(
    '1px solid var(--color-border-strong)',
  );
  expect(flat.colors['border-strong']).toBe(light.borderStrong);
  expect(contrast(flat.colors['border-strong'], flat.colors.bg)).toBeLessThan(
    3,
  );
  const raised = deriveTheme({
    ...light,
    page: '#161616',
    sunken: '#131313',
    deep: '#101010',
    overlayTones: ['#323232', '#242424'],
  });
  expect(raised.overlay).toBe('elevated');
  expect(raised.colors['overlay-bg']).toBe('#242424');
  expect(themeVariables(raised)['--overlay-border']).toBe('none');
  expect(shippedTheme('light').overlay).toBe('edge');
  expect(shippedTheme('dark').overlay).toBe('elevated');
});

test('weakens a conflicting tint before replacing structural colors', () => {
  const page = '#7a7a7a';
  const theme = deriveTheme({
    ...light,
    page,
    sunken: page,
    deep: page,
    accent: '#000000',
    ok: page,
    warn: page,
    danger: page,
  });
  check('weakens tint', theme);
  expect(theme.colors.bg).toBe(page);
  expect(theme.colors['accent-tint-strong']).not.toBe('#696969');
  expect(relativeLuminance(theme.colors['accent-tint-strong'])).toBeLessThan(
    relativeLuminance(theme.colors['accent-tint']),
  );
});

test('impossible simultaneous backgrounds normalize to a single band and reserve the overlay step', () => {
  const mixed = {
    ...light,
    page: '#111111',
    deep: '#000000',
    sunken: '#ffffff',
    overlayTones: ['#747474'],
  };
  const dark = deriveTheme(mixed);
  expect(dark.overlay).toBe('elevated');
  expect(dark.colors.bg).toBe(mixed.page);
  expect(relativeLuminance(dark.colors['overlay-bg'])).toBeGreaterThan(
    relativeLuminance(dark.colors.bg),
  );
  expect(
    Math.max(
      ...backgrounds.map((role) => relativeLuminance(dark.colors[role])),
    ),
  ).toBeLessThanOrEqual(0.15);

  const bright = deriveTheme({ ...light, sunken: '#000000', deep: '#7d7d7d' });
  expect(bright.overlay).toBe('edge');
  expect(bright.colors.bg).toBe(light.page);
  expect(bright.colors['overlay-bg']).toBe(bright.colors.bg);
  expect(
    Math.min(
      ...backgrounds.map((role) => relativeLuminance(bright.colors[role])),
    ),
  ).toBeGreaterThanOrEqual(0.25);
});

test('rejects ambiguous and incomplete palettes without changing the active CSS scope', () => {
  const setProperty = vi.fn();
  const target = { style: { setProperty } } as unknown as HTMLElement;
  expect(applyPalette(target, light)).toBe(true);
  const writes = setProperty.mock.calls.length;
  for (const invalid of [
    null,
    {},
    { ...light, accent: '#ffff' },
    { ...light, accent: 'rgb(255 0 0)' },
    { ...light, overlayTones: ['transparent'] },
  ]) {
    expect(() => deriveTheme(invalid as Palette)).toThrow(TypeError);
    expect(applyPalette(target, invalid as Palette)).toBe(false);
  }
  expect(setProperty).toHaveBeenCalledTimes(writes);
});

test('checked-in default CSS matches the generator and runtime values', () => {
  const css = readFileSync(
    new URL('../../styles/theme.generated.css', import.meta.url),
    'utf8',
  );
  expect(css).toBe(renderThemeCss());
  for (const scheme of schemes) {
    const block = css
      .split(`[data-ui-theme="${scheme}"] {\n`)[1]
      ?.split('\n}')[0];
    expect(block).toContain(`color-scheme: ${scheme};`);
    for (const [role, value] of Object.entries(
      themeVariables(shippedTheme(scheme)),
    )) {
      expect(block).toContain(`${role}: ${value};`);
    }
  }
});
