import { useId } from 'react';

const message = new Date('2026-12-18T00:15:00Z');
const followUp = new Date('2026-12-18T00:35:00Z');
const reference = new Date('2026-12-18T19:00:00Z');
const dayMs = 86_400_000;

// Compare civil dates, not elapsed hours: offsets and DST can change the day.
function localDay(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(instant);
  const part = (type: string) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  return Date.UTC(part('year'), part('month') - 1, part('day')) / dayMs;
}

export function ConversationSample({
  locale,
  timeZone,
  showAvatar,
  showRelativeDate,
  showCalendarDate,
  hourCycle,
  centerPlace,
  alwaysShowFollowUpTime,
}: {
  locale: string;
  timeZone: string;
  showAvatar: boolean;
  showRelativeDate: boolean;
  showCalendarDate: boolean;
  hourCycle?: 'h12' | 'h23' | undefined;
  centerPlace: boolean;
  alwaysShowFollowUpTime: boolean;
}) {
  const heading = useId();
  const followUpText = useId();
  const followUpTime = useId();
  const clock = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: hourCycle === 'h23' ? '2-digit' : 'numeric',
    minute: '2-digit',
    ...(hourCycle && { hourCycle }),
  });
  const relative = showRelativeDate
    ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(
        localDay(message, timeZone) - localDay(reference, timeZone),
        'day',
      )
    : undefined;
  const calendar = showCalendarDate
    ? new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'medium' }).format(
        message,
      )
    : undefined;

  return (
    <section className="ac-ui-conversation-sample" aria-labelledby={heading}>
      <h3 id={heading}>Sample conversation</h3>
      <div className="ac-ui-conversation-sample-turn">
        {showAvatar && (
          <span className="ac-ui-conversation-sample-avatar" aria-hidden="true">
            ME
          </span>
        )}
        <div>
          <strong>Morgan Example</strong>
          <p className="ac-ui-conversation-sample-meta">
            {(relative || calendar) && (
              <span>{[relative, calendar].filter(Boolean).join(' · ')}</span>
            )}
            <time dateTime={message.toISOString()}>
              {clock.format(message)}
            </time>
          </p>
          <p>I added the agenda for Friday.</p>
          <div
            className="ac-ui-conversation-sample-follow-up"
            role="group"
            aria-labelledby={followUpText}
            aria-describedby={followUpTime}
            tabIndex={alwaysShowFollowUpTime ? undefined : 0}
          >
            <p id={followUpText}>The room is booked, too.</p>
            <time
              className="ac-ui-conversation-sample-meta"
              id={followUpTime}
              dateTime={followUp.toISOString()}
            >
              {clock.format(followUp)}
            </time>
          </div>
        </div>
      </div>
      <p className="ac-ui-conversation-sample-place" data-center={centerPlace}>
        Slack · #planning
      </p>
    </section>
  );
}
