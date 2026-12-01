import { shellIcons, type KeyHint } from '@accomplice/ui';

const viewsShortcut = '[';
export const shellActions = {
  views: {
    label: 'Views',
    icon: shellIcons.views,
    shortcut: viewsShortcut,
    hint: { kind: 'key', keys: [viewsShortcut] } satisfies KeyHint,
    matches: (event: KeyboardEvent) =>
      event.key === viewsShortcut &&
      !event.repeat &&
      !event.isComposing &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey,
  },
  appSettings: {
    label: 'App settings',
    icon: shellIcons.appSettings,
    shortcut: 'Meta+,',
    hint: { kind: 'combination', keys: ['⌘', ','] } satisfies KeyHint,
    // macOS owns this binding; the toolbar and native menu use one entry.
  },
  browse: { label: 'Browse all conversations', icon: shellIcons.browse },
  sources: { label: 'Open Sources' },
  warning: { label: 'Source warning', icon: shellIcons.sourceWarning },
  retry: { label: 'Retry' },
} as const;
