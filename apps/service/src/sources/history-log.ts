import type { SlackHistoryEvent } from '@accomplice/source-slack';
import type { FastifyBaseLogger } from 'fastify';

export function logSlackHistory(
  log: Pick<FastifyBaseLogger, 'info' | 'debug'>,
  event: SlackHistoryEvent,
): void {
  if (event.code === 'emoji-pass') {
    log.info({ stage: 'slack-emoji', ...event }, 'Slack emoji pass');
    return;
  }
  if (event.code === 'emoji-picture-refused') {
    log.info(
      { stage: 'slack-emoji', code: event.code, rule: event.rule },
      'Slack emoji picture refused',
    );
    return;
  }
  const stage = 'slack-history';
  const message = 'Slack history';
  if (event.code === 'live-event-rejected') {
    const { code, rejectionSite, problems } = event;
    const { eventType, subtype, messageType, previousMessageType } = event;
    log.info(
      {
        stage,
        code,
        rejectionSite,
        ...(eventType && { eventType }),
        ...(subtype && { subtype }),
        ...(messageType && { messageType }),
        ...(previousMessageType && { previousMessageType }),
        problems: problems.map(({ field, code }) => ({ field, code })),
      },
      message,
    );
    return;
  }
  if (event.code !== 'live-gap-opened') {
    log.debug({ stage, ...event }, message);
    return;
  }

  const fields = { stage, code: event.code, reason: event.reason };
  if (event.reason !== 'rejected-known-event') log.info(fields, message);
  else if (event.rejectionSite === 'decoder')
    log.info(
      {
        ...fields,
        rejectionSite: event.rejectionSite,
        eventFamily: event.eventFamily,
      },
      message,
    );
  else log.info({ ...fields, rejectionSite: event.rejectionSite }, message);
}
