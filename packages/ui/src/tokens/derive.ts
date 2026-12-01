import {
  blend,
  luminance,
  matcher,
  nearestPassing,
  normalizeSurfaces,
  parseColor,
  ratio,
} from './contrast.ts';
import type { Color } from './contrast.ts';
import { pairings } from './pairings.ts';
import type { ColorRole, DerivedForeground, Surface } from './pairings.ts';

const sourceRoles = [
  'page',
  'sunken',
  'deep',
  'text',
  'muted',
  'accent',
  'ok',
  'warn',
  'danger',
  'border',
  'borderStrong',
] as const;

export type Palette = Record<(typeof sourceRoles)[number], string> & {
  /** Ordered from least to most prominent, before the baseline muted tone. */
  mutedTones?: readonly string[];
  overlayTones?: readonly string[];
};

export type Theme = Readonly<{
  colors: Readonly<Record<ColorRole, Color>>;
  overlay: 'edge' | 'elevated';
}>;

function readPalette(palette: Palette) {
  if (!palette || typeof palette !== 'object' || Array.isArray(palette)) {
    throw new TypeError('Expected a palette object');
  }
  const colors = Object.fromEntries(
    sourceRoles.map((role) => [role, parseColor(palette[role], role)]),
  ) as Record<(typeof sourceRoles)[number], Color>;
  function tones(role: 'mutedTones' | 'overlayTones') {
    const list = palette[role];
    if (list === undefined) return [];
    if (!Array.isArray(list))
      throw new TypeError(`Expected a list for ${role}`);
    return Array.from(list, (tone) => parseColor(tone, role));
  }
  return {
    ...colors,
    mutedTones: tones('mutedTones'),
    overlayTones: tones('overlayTones'),
  };
}

export function deriveTheme(input: Palette): Theme {
  const p = readPalette(input);
  const lighter = [p.sunken, p.deep, ...p.overlayTones]
    .filter((color) => luminance(color) > luminance(p.page))
    .sort((a, b) => luminance(a) - luminance(b))[0];
  const overlay = lighter ? 'elevated' : 'edge';
  const makeSurfaces = (tintStrength: number): Record<Surface, Color> => ({
    bg: p.page,
    'bg-sunken': p.sunken,
    'bg-deep': p.deep,
    'overlay-bg': lighter ?? p.page,
    'accent-tint': blend(p.page, p.accent, 0.08 * tintStrength),
    'accent-tint-strong': blend(p.page, p.accent, 0.14 * tintStrength),
    'ok-tint': blend(p.page, p.ok, 0.08 * tintStrength),
    'warn-tint': blend(p.page, p.warn, 0.08 * tintStrength),
    'danger-tint': blend(p.page, p.danger, 0.08 * tintStrength),
  });

  function resolve(surfaces: Record<Surface, Color>) {
    const colors: Partial<Record<ColorRole, Color>> = {
      ...surfaces,
      border: p.border,
      'border-strong': p.borderStrong,
    };
    const sources: Record<DerivedForeground, Color> = {
      text: p.text,
      'text-muted': p.muted,
      accent: p.accent,
      'accent-text': p.accent,
      'on-accent': p.page,
      'ok-text': p.ok,
      'warn-text': p.warn,
      'danger-text': p.danger,
      'border-control': p.borderStrong,
      ring: p.accent,
    };
    // Accent fill resolves before on-accent text. The inverted tooltip uses
    // the already enforced text-on-bg constraint in reverse.
    for (const foreground of Object.keys(sources) as DerivedForeground[]) {
      const rows = pairings.filter(
        (pairing) => pairing.foreground === foreground,
      );
      const passes = matcher(
        rows.map(({ background }) => colors[background]!),
        rows[0]!.minimum,
      );
      const chosen =
        (foreground === 'text-muted'
          ? [...p.mutedTones, p.muted].find(passes)
          : undefined) ?? nearestPassing(sources[foreground], passes);
      if (!chosen) return undefined;
      colors[foreground] = chosen;
    }
    return colors as Theme['colors'];
  }

  const colors =
    resolve(makeSurfaces(1)) ??
    resolve(makeSurfaces(0.5)) ??
    resolve(makeSurfaces(0.25)) ??
    resolve(normalizeSurfaces(makeSurfaces(0.25), p.page));
  if (!colors) throw new Error('Could not derive contrast-safe theme');
  for (const { foreground, background, minimum } of pairings) {
    const measured = ratio(colors[foreground], colors[background]);
    if (measured < minimum)
      throw new Error(
        `${foreground} on ${background}: ${measured} < ${minimum}`,
      );
  }
  return { colors, overlay };
}
