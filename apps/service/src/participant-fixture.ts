import type { VipReader } from '@accomplice/source-slack';

/** Private emitted-fixture composition; the normal boot path never selects it. */
export function syntheticParticipantDirectory(): {
  interval: number;
  vip: VipReader;
} {
  return {
    interval: 1500,
    async vip(record) {
      if (
        record.identity.workspaceId !== 'TACME' ||
        record.identity.slackUserId !== 'UPRIYA' ||
        record.identity.appId !== 'AAPPCOMP'
      )
        throw new Error('Wrong synthetic Slack binding');
      return { complete: true, members: ['UMANAGER'] };
    },
  };
}
