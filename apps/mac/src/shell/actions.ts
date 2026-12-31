import { shellIcons } from '@accomplice/ui';

export const shellActions = {
  views: { label: 'Views', icon: shellIcons.views },
  appSettings: { label: 'App settings', icon: shellIcons.appSettings },
  browse: { label: 'All conversations', icon: shellIcons.browse },
  problems: { label: 'Problems', icon: shellIcons.sourceWarning },
  update: { label: 'Update', icon: shellIcons.download },
  updateFailed: { label: 'Update failed', icon: shellIcons.serviceDown },
  fullChangelog: { label: 'Full changelog', icon: shellIcons.externalLink },
  deferUpdate: { label: 'Not now' },
  restartUpdate: { label: 'Restart to update' },
  resumeUpdate: { label: 'Resume Update' },
  retryUpdate: { label: 'Try again' },
  cancelUpdate: { label: 'Cancel' },
  retry: { label: 'Retry' },
} as const;
