import {
  useEffect,
  useMemo,
  useState,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react';
import { GitPullRequest, Hash, MessageSquare } from 'lucide-react';
import { avatarRoles } from '../timeline-slots.ts';
import { GuardedLink } from './markdown-body.tsx';

export type TimelinePreferences = {
  locale: string;
  timeZone: string;
  showAvatar: boolean;
  showRelativeDate: boolean;
  showCalendarDate: boolean;
  hourCycle?: 'h12' | 'h23' | undefined;
  centerPlace: boolean;
  alwaysShowFollowUpTime: boolean;
};
type TimelineFormatOptions = Pick<
  TimelinePreferences,
  'locale' | 'timeZone' | 'hourCycle' | 'showRelativeDate' | 'showCalendarDate'
>;

const dayMs = 86_400_000;
export function timelineFormat({
  locale,
  timeZone,
  hourCycle,
  showRelativeDate,
  showCalendarDate,
}: TimelineFormatOptions) {
  const civil = new Intl.DateTimeFormat('en', {
    timeZone,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const clock = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
    hourCycle,
  });
  const cycle = clock.resolvedOptions().hourCycle;
  const times =
    cycle === 'h23' || cycle === 'h24'
      ? new Intl.DateTimeFormat(locale, {
          timeZone,
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: cycle,
        })
      : clock;
  const calendar = (year: boolean) =>
    new Intl.DateTimeFormat(locale, {
      timeZone,
      month: 'short',
      day: 'numeric',
      ...(year && { year: 'numeric' }),
      ...(!showRelativeDate && { weekday: 'short' }),
    });
  const currentYear = calendar(false);
  const otherYear = calendar(true);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  function date(at: number) {
    const parts = civil.formatToParts(at);
    const part = (name: string) =>
      parts.find(({ type }) => type === name)!.value;
    return `${part('year').padStart(4, '0')}-${part('month')}-${part('day')}`;
  }
  return {
    date,
    clock(at: number) {
      const parts = times.formatToParts(at);
      const full = parts.map(({ value }) => value).join('');
      const short = parts
        .filter(
          ({ type, value }, i) =>
            type !== 'dayPeriod' &&
            !(
              type === 'literal' &&
              /^[\s\u200e\u200f\u061c]+$/u.test(value) &&
              (parts[i - 1]?.type === 'dayPeriod' ||
                parts[i + 1]?.type === 'dayPeriod')
            ),
        )
        .map(({ value }) => value)
        .join('')
        .trim();
      return { full, short };
    },
    label(at: number, today: string) {
      const day = date(at);
      const days = (Date.parse(day) - Date.parse(today)) / dayMs;
      const wording = relative.format(days, 'day');
      return [
        showRelativeDate
          ? wording.charAt(0).toLocaleUpperCase(locale) + wording.slice(1)
          : '',
        showCalendarDate
          ? (day.slice(0, 4) === today.slice(0, 4)
              ? currentYear
              : otherYear
            ).format(at)
          : '',
      ]
        .filter(Boolean)
        .join(' · ');
    },
  };
}

export function nextTimelineDay(now: number, date: (at: number) => string) {
  const today = date(now);
  let low = now,
    high = now + 2 * dayMs;
  while (high - low > 1) {
    const middle = Math.floor((high + low) / 2);
    if (date(middle) === today) low = middle;
    else high = middle;
  }
  return high;
}

function useTimelineToday(
  date: (at: number) => string,
  sampleNow: number | undefined,
) {
  const [, refresh] = useState(0);
  useEffect(() => {
    if (sampleNow !== undefined) return;
    let timer: ReturnType<typeof setTimeout>;
    let last = date(Date.now());
    function sync() {
      clearTimeout(timer);
      const at = Date.now();
      const today = date(at);
      if (today !== last) {
        last = today;
        refresh((revision) => revision + 1);
      }
      timer = setTimeout(sync, nextTimelineDay(at, date) - at);
    }
    sync();
    // There is no web event for an OS clock edit; a bounded recheck also
    // catches clock adjustments without relying on a 24-hour duration.
    const check = setInterval(sync, 60_000);
    window.addEventListener('focus', sync);
    window.addEventListener('pageshow', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      clearTimeout(timer);
      clearInterval(check);
      window.removeEventListener('focus', sync);
      window.removeEventListener('pageshow', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [date, sampleNow]);
  return date(sampleNow ?? Date.now());
}

export function timelineHue(slots: Map<string, number>, authorKey: string) {
  let slot = slots.get(authorKey);
  if (slot === undefined) {
    slot = slots.size % avatarRoles.length;
    slots.set(authorKey, slot);
  }
  return slot;
}

export type TimelineAction = {
  url: string;
  open: (url: string) => void;
};
type Place = {
  key: string;
  name: string;
  sourceKind: string;
  action?: TimelineAction | undefined;
};
export type TimelineMessage = {
  id: string;
  at: number;
  shown: boolean;
  author: string | null;
  authorKey: string | null;
  placeKey: string | null;
  slot?: number | undefined;
  onPerson?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  original?: TimelineAction | undefined;
  body: ReactNode;
};

export function timelineRows(
  messages: readonly TimelineMessage[],
  places: ReadonlyMap<string, Place>,
  dateFor: (at: number) => string,
) {
  let previous:
    | { date: string; place?: Place | undefined; message: TimelineMessage }
    | undefined;
  return messages.map((message) => {
    const date = dateFor(message.at);
    const place =
      message.placeKey === null ? undefined : places.get(message.placeKey);
    const elapsed = message.at - (previous?.message.at ?? message.at);
    const dateChange = date !== previous?.date;
    const placeChange = !previous || place?.key !== previous.place?.key;
    const followUp = !!(
      previous?.message.shown &&
      message.shown &&
      !dateChange &&
      !placeChange &&
      place &&
      message.authorKey !== null &&
      message.authorKey === previous.message.authorKey &&
      elapsed >= 0 &&
      elapsed < 1_800_000
    );
    previous = { date, place, message };
    return { message, date, dateChange, place, placeChange, followUp };
  });
}

export function TimelineAvatar({
  name,
  slot,
  photo,
}: {
  name: string;
  slot?: number | undefined;
  photo?: ReactNode;
}) {
  const initials =
    slot === undefined
      ? '·'
      : name
          .trim()
          .split(/\s+/u)
          .slice(0, 2)
          .map((part) => Array.from(part)[0])
          .join('')
          .toLocaleUpperCase();
  return (
    <span aria-hidden="true" className="ac-ui-timeline-avatar" data-slot={slot}>
      {photo ?? initials}
    </span>
  );
}

function PlaceChange({ place }: { place: Place | undefined }) {
  if (!place)
    return (
      <div className="ac-ui-timeline-place">
        <span>Place unavailable</span>
      </div>
    );
  const slack = place.sourceKind === 'slack';
  const github = place.sourceKind === 'github';
  const Icon = slack ? MessageSquare : github ? GitPullRequest : Hash;
  const source = slack ? 'Slack' : github ? 'GitHub' : 'Source';
  return (
    <div className="ac-ui-timeline-place">
      <span>
        <Icon aria-hidden="true" />
        <span className="ac-ui-sr">{source}: </span>
        {place.action ? (
          <GuardedLink
            destination={place.action.url}
            onOpen={place.action.open}
            label={`${source}: ${place.name}`}
          >
            <bdi>{place.name}</bdi>
          </GuardedLink>
        ) : (
          <bdi>{place.name}</bdi>
        )}
      </span>
    </div>
  );
}

function TimelineClock({
  message,
  full,
  short,
  followUp,
}: {
  message: TimelineMessage;
  full: string;
  short: string;
  followUp: boolean;
}) {
  const name = followUp
    ? `${message.author ?? 'Unknown author'}, ${full}`
    : full;
  const time = (
    <time
      dateTime={new Date(message.at).toISOString()}
      tabIndex={message.original ? undefined : 0}
    >
      {!message.original && <span className="ac-ui-sr">{name}</span>}
      <span aria-hidden="true" className="ac-ui-timeline-short">
        {short}
      </span>
      <span aria-hidden="true" className="ac-ui-timeline-full">
        {full}
      </span>
    </time>
  );
  return (
    <span className="ac-ui-timeline-clock">
      {message.original ? (
        <GuardedLink
          destination={message.original.url}
          label={name}
          onOpen={message.original.open}
        >
          {time}
        </GuardedLink>
      ) : (
        time
      )}
    </span>
  );
}

export function ConversationTimeline({
  messages,
  places,
  preferences,
  listRef,
  sampleNow,
}: {
  messages: readonly TimelineMessage[];
  places: ReadonlyMap<string, Place>;
  preferences: TimelinePreferences;
  listRef?: Ref<HTMLOListElement> | undefined;
  sampleNow?: number;
}) {
  const { locale, timeZone, hourCycle, showRelativeDate, showCalendarDate } =
    preferences;
  const format = useMemo(
    () =>
      timelineFormat({
        locale,
        timeZone,
        hourCycle,
        showRelativeDate,
        showCalendarDate,
      }),
    [locale, timeZone, hourCycle, showRelativeDate, showCalendarDate],
  );
  const today = useTimelineToday(format.date, sampleNow);
  if (!messages.length) return null;
  return (
    <div className="ac-ui-timeline">
      <ol
        className="ac-ui-timeline-list"
        role="list"
        aria-label="Messages"
        tabIndex={-1}
        ref={listRef}
        data-avatars={preferences.showAvatar}
        data-center={preferences.centerPlace}
        data-always={preferences.alwaysShowFollowUpTime}
      >
        {timelineRows(messages, places, format.date).map(
          ({ message, place, placeChange, date, dateChange, followUp }) => {
            const name = message.author ?? 'Unknown author';
            return (
              <li
                key={message.id}
                id={'message-' + encodeURIComponent(message.id)}
                data-follow-up={followUp}
              >
                {dateChange && (
                  <div className="ac-ui-timeline-date">
                    <time dateTime={date}>
                      {format.label(message.at, today)}
                    </time>
                  </div>
                )}
                {placeChange && <PlaceChange place={place} />}
                <div className="ac-ui-timeline-message">
                  <div className="ac-ui-timeline-byline">
                    {!followUp && (
                      <>
                        {preferences.showAvatar && (
                          <TimelineAvatar name={name} slot={message.slot} />
                        )}
                        <span className="ac-ui-timeline-author">
                          {message.onPerson ? (
                            <button
                              className="ac-ui-timeline-person"
                              type="button"
                              aria-haspopup="dialog"
                              onClick={message.onPerson}
                            >
                              {name}
                            </button>
                          ) : (
                            name
                          )}
                        </span>
                      </>
                    )}
                    {followUp && <span className="ac-ui-sr">{name}</span>}
                    <TimelineClock
                      message={message}
                      {...format.clock(message.at)}
                      followUp={followUp}
                    />
                  </div>
                  <div className="ac-ui-timeline-body">{message.body}</div>
                </div>
              </li>
            );
          },
        )}
      </ol>
    </div>
  );
}
