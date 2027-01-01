// Spec-derived inventory. Do not import gallery data: deleting a fixture must fail.
export const actions = ['button', 'icon'] as const;
export const variants = ['primary', 'secondary', 'ghost', 'danger'] as const;
export const actionStates = [
  'default',
  'hover',
  'focus',
  'press',
  'disabled',
  'busy',
] as const;
export const fields = ['text', 'secret'] as const;
export const fieldStates = [
  'default',
  'focus',
  'filled',
  'placeholder',
  'disabled',
  'invalid',
  'help',
] as const;
export const choices = ['switch', 'checkbox', 'radio', 'segment'] as const;
export const choiceStates = [
  'off',
  'on',
  'focus',
  'selected-focus',
  'disabled',
] as const;
export const badgeTones = ['ok', 'warn', 'danger', 'accent', 'plain'] as const;
export const iconToggles = [
  'off',
  'pressed',
  'pressed-focus',
  'disabled-pressed',
] as const;
export const overlays = {
  select: ['combobox', 'Tree type', 'listbox', 'Tree type'],
  menu: ['button', 'Open example menu', 'menu', 'Tree menu'],
  'icon-menu': ['button', 'More sample actions', 'menu', 'Sample actions'],
  'context-menu': [
    'button',
    'Example context target',
    'menu',
    'Tree context menu',
  ],
  dialog: ['button', 'Open example dialog', 'dialog', 'Review sample'],
  popover: ['button', 'Open example popover', 'dialog', 'Sample details'],
  tooltip: ['button', 'Tooltip example', 'tooltip', 'Sample tooltip'],
} as const;

export const requiredSpecimens = [
  ...actions.flatMap((kind) =>
    variants.flatMap((variant) =>
      actionStates.map((state) => [kind, variant, state].join('-')),
    ),
  ),
  ...iconToggles.map((state) => 'icon-toggle-' + state),
  ...fields.flatMap((kind) => fieldStates.map((state) => kind + '-' + state)),
  ...choices.flatMap((kind) => choiceStates.map((state) => kind + '-' + state)),
  ...badgeTones.flatMap((tone) => [
    'badge-' + tone + '-plain',
    'badge-' + tone + '-dot',
  ]),
  ...Object.keys(overlays),
  'button-become-busy',
  'form-base',
  'form-help',
  'form-error',
  'form-saved',
  'section-label',
  'card',
  'panel',
  'tag',
  'select-value',
  'banner-warn',
  'banner-danger',
  'banner-dismiss',
  'hover-popover',
  'scrolling-popover',
  'progress-bar',
  'row-read',
  'row-unread',
  'row-selected',
  'row-focus',
  'row-selected-focus',
  'nav-current',
  'chip-active',
  'toast',
  'undo',
  'undo-next',
  'state-empty',
  'state-waiting',
  'state-error',
  'state-error-two-actions',
  'skeleton-row',
  'skeleton-preview',
  'keys-key',
  'keys-combination',
  'keys-sequence',
  'keys-alternatives',
  'keys-binding',
  'shortcut-rows',
  'settings',
  'first-run',
  'live-view',
  'reading-timeline',
  'shell-in-place',
  'shell-overlay',
  'shell-peek',
  'shell-stacked',
  'shell-empty',
  'shell-error',
  'shell-loading',
];
