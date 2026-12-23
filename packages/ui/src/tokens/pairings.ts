import { avatarRoles } from '../timeline-slots.ts';
export { avatarRoles } from '../timeline-slots.ts';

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
export type Surface = (typeof surfaces)[number] | 'danger-hover';
export type DerivedForeground =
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
export type Foreground =
  DerivedForeground | 'accent-hover' | 'bg' | (typeof avatarRoles)[number];
export type Pairing = Readonly<{
  foreground: Foreground;
  background: Surface | 'accent' | 'accent-hover' | 'text';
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
  ...avatarRoles.flatMap((role) =>
    against(role, 4.5, ['bg', 'bg-sunken', 'bg-deep']),
  ),
  ...against('text', 4.5, surfaces),
  ...against('bg', 4.5, ['text']),
  ...against('text-muted', 4.5, surfaces),
  ...against('accent-text', 4.5, [
    'bg',
    'bg-sunken',
    'bg-deep',
    'overlay-bg',
    'accent-tint',
    'accent-tint-strong',
  ]),
  ...against('ok-text', 4.5, [
    'bg',
    'bg-sunken',
    'bg-deep',
    'overlay-bg',
    'ok-tint',
  ]),
  ...against('warn-text', 4.5, [
    'bg',
    'bg-sunken',
    'bg-deep',
    'overlay-bg',
    'warn-tint',
  ]),
  ...against('danger-text', 4.5, [
    'bg',
    'bg-sunken',
    'bg-deep',
    'overlay-bg',
    'danger-tint',
    'danger-hover',
  ]),
  // Tone dots and state marks use the same roles as text; an invalid field
  // edge also has to read against the input fill and the outside surface.
  ...against('accent-text', 3, ['overlay-bg']),
  ...against('ok-text', 3, ['overlay-bg']),
  ...against('warn-text', 3, ['overlay-bg']),
  ...against('danger-text', 3, ['bg', 'bg-sunken', 'bg-deep', 'overlay-bg']),
  ...against('on-accent', 4.5, ['accent', 'accent-hover']),
  ...against('accent', 3, surfaces),
  ...against('accent-hover', 3, surfaces),
  ...against('border-control', 3, surfaces),
  ...against('ring', 3, surfaces),
];
