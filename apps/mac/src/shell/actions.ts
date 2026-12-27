import { shellIcons } from '@accomplice/ui';

export const shellActions = {
  views: { label: 'Views', icon: shellIcons.views },
  appSettings: { label: 'App settings', icon: shellIcons.appSettings },
  browse: { label: 'All conversations', icon: shellIcons.browse },
  problems: { label: 'Problems', icon: shellIcons.sourceWarning },
  retry: { label: 'Retry' },
} as const;
