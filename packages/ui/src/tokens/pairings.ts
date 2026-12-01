const surfaces = [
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
export type Surface = (typeof surfaces)[number];
export type Foreground =
  | 'text'
  | 'text-muted'
  | 'accent-text'
  | 'ok-text'
  | 'warn-text'
  | 'danger-text'
  | 'on-accent'
  | 'accent'
  | 'border-control'
  | 'ring';
export type Pairing = Readonly<{
  foreground: Foreground;
  background: Surface | 'accent';
  minimum: 4.5 | 3;
}>;
export type ColorRole = Surface | Foreground | 'border' | 'border-strong';

const against = (
  foreground: Foreground,
  minimum: Pairing['minimum'],
  backgrounds: readonly Pairing['background'][],
): Pairing[] =>
  backgrounds.map((background) => ({ foreground, background, minimum }));

export const pairings: readonly Pairing[] = [
  ...against('text', 4.5, surfaces),
  ...against('text-muted', 4.5, surfaces),
  ...against('accent-text', 4.5, ['bg', 'accent-tint', 'accent-tint-strong']),
  ...against('ok-text', 4.5, ['bg', 'ok-tint']),
  ...against('warn-text', 4.5, ['bg', 'warn-tint']),
  ...against('danger-text', 4.5, ['bg', 'danger-tint']),
  ...against('on-accent', 4.5, ['accent']),
  ...against('accent', 3, surfaces),
  ...against('border-control', 3, surfaces),
  ...against('ring', 3, surfaces),
];
