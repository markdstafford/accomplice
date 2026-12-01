import type { Theme } from './derive.ts';

export function themeVariables(theme: Theme): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(theme.colors).map(([role, color]) => [
        `--color-${role}`,
        color,
      ]),
    ),
    '--color-scrim':
      'color-mix(in srgb, var(--color-bg-deep) 60%, transparent)',
    '--overlay-border':
      theme.overlay === 'edge'
        ? '1px solid var(--color-border-strong)'
        : 'none',
    '--overlay-shadow':
      theme.overlay === 'edge'
        ? 'var(--shadow-overlay-light)'
        : 'var(--shadow-overlay-soft)',
  };
}
