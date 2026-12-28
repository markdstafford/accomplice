import type { RouteOutput } from '@accomplice/contract';

/** Today's checks on all providers together, as last read. */
export type DailyLimit = RouteOutput<'listAiConnections'>['dailyLimit'];

const number = new Intl.NumberFormat('en-US');
export const countText = (count: number) => number.format(count);

const most = 999_999_999;
/** The number in the field: digits alone, or with commas where they belong. */
export function limitIn(text: string) {
  const plain = text.trim();
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(plain)) return;
  const value = Number(plain.replaceAll(',', ''));
  return value >= 1 && value <= most ? value : undefined;
}

/** Two digits are as exact as an average can be. */
const rounded = (value: number) => Number(value.toPrecision(2));
export function conversationsText(limit: number, each: number) {
  const about = limit / each;
  if (about < 1) return 'Less than 1 conversation a day';
  const shown = Math.round(rounded(about));
  return `About ${countText(shown)} ${shown === 1 ? 'conversation' : 'conversations'} a day`;
}
export const explanation = (each: number) =>
  `A check is one question Accomplice asks AI, such as whether a message needs your reply. A conversation takes about ${countText(rounded(each))} on average.`;

/** When the next day starts, in the time zone that the days are counted in. */
export function resetText(
  { resetAtMs, timeZone }: DailyLimit,
  now = Date.now(),
) {
  const dayOf = (at: number) =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      dateStyle: 'short',
    }).format(at);
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  })
    .format(resetAtMs)
    // The time stays on one line.
    .replace(/\s/, '\u00a0');
  const tomorrow =
    Date.parse(dayOf(resetAtMs)) - Date.parse(dayOf(now)) === 86_400_000;
  if (tomorrow && time === '12:00\u00a0AM') return `tomorrow at ${time}`;
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
  }).format(resetAtMs);
  return `on ${date} at ${time}`;
}
