import { shellIcons } from '@accomplice/ui';

export const shellActions = {
  views: { label: 'Views', icon: shellIcons.views },
  appSettings: { label: 'App settings', icon: shellIcons.appSettings },
  browse: { label: 'Browse all conversations', icon: shellIcons.browse },
  sources: { label: 'Open Sources' },
  warning: { label: 'Source warning', icon: shellIcons.sourceWarning },
  retry: { label: 'Retry' },
} as const;
