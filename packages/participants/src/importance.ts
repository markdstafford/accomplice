export const importanceLevels = ['low', 'medium', 'high'] as const;
export type Importance = (typeof importanceLevels)[number];
export const relationshipLabels = [
  'manager',
  'report',
  'peer',
  'team',
  'vip',
  'external',
] as const;
export type Label = (typeof relationshipLabels)[number];

const hour = 3_600_000;
export const defaultImportanceTuning = {
  revision: 'reply-turns/v1',
  windowMs: 30 * 24 * hour,
  horizonMs: 48 * hour,
  minimum: 5,
  upRate: 0.7,
  downRate: 0.2,
  upMedianMs: hour,
  downMedianMs: 24 * hour,
  start: 'low' as Importance,
};
export type ImportanceTuning = typeof defaultImportanceTuning;
export function validateTuning(tuning: ImportanceTuning): void {
  if (
    !tuning.revision ||
    !importanceLevels.includes(tuning.start) ||
    ![
      tuning.windowMs,
      tuning.horizonMs,
      tuning.minimum,
      tuning.upMedianMs,
      tuning.downMedianMs,
    ].every((n) => Number.isSafeInteger(n) && n > 0) ||
    tuning.horizonMs > tuning.windowMs ||
    tuning.downMedianMs > tuning.horizonMs ||
    !(
      0 <= tuning.downRate &&
      tuning.downRate < tuning.upRate &&
      tuning.upRate <= 1
    ) ||
    tuning.upMedianMs >= tuning.downMedianMs
  )
    throw new TypeError('Invalid participant importance tuning');
}
export interface OpensInput {
  read(
    viewer: string,
    from: number,
    through: number,
  ): readonly {
    participantId: string;
    timestamp: number;
    materialRef: string;
  }[];
}
export interface ReplyMessage {
  id: string;
  /** Exact decimal source time, in seconds. */
  timestamp: string;
  stream: string;
  channel: boolean;
  author: string | null;
  mentionsSelf: boolean;
}
export interface ReplyCounts {
  eligible: number;
  answered: number;
  medianMs: number | null;
}
const nanos = (timestamp: string) => {
  const [seconds, fraction] = timestamp.split('.') as [string, string];
  return (
    BigInt(seconds) * 1_000_000_000_000n + BigInt(fraction.padEnd(12, '0'))
  );
};
const units = 1_000_000_000n;

export function replyTurns(
  messages: readonly ReplyMessage[],
  self: string | null,
  now: number,
  tuning = defaultImportanceTuning,
) {
  validateTuning(tuning);
  const from = BigInt(now - tuning.windowMs) * units;
  const through = BigInt(now) * units;
  const horizon = BigInt(tuning.horizonMs) * units;
  const streams = new Map<string, (ReplyMessage & { at: bigint })[]>();
  const counts = new Map<string, { eligible: number; delays: number[] }>();
  let nextAt: number | null = null;
  const schedule = (at: bigint) => {
    const due = Number(at / units) + (at % units ? 1 : 0);
    if (due > now && (nextAt === null || due < nextAt)) nextAt = due;
  };
  const used = new Set<string>();
  if (self !== null)
    for (const message of messages) {
      const at = nanos(message.timestamp);
      if (at > through) {
        schedule(at);
        continue;
      }
      if (at < from) continue;
      const stream = streams.get(message.stream) ?? [];
      stream.push({ ...message, at });
      streams.set(message.stream, stream);
    }
  for (const stream of streams.values()) {
    if (
      stream[0]?.channel &&
      !stream.some((message) => message.author === self || message.mentionsSelf)
    )
      continue;
    stream.sort((a, b) =>
      a.at < b.at ? -1 : a.at > b.at ? 1 : a.id.localeCompare(b.id),
    );
    for (let i = 0; i < stream.length; i++) {
      const current = stream[i]!;
      used.add(current.id);
      schedule(current.at + BigInt(tuning.windowMs) * units + 1n);
      if (current.author === null || current.author === self) continue;
      const next = stream[i + 1];
      if (next?.author === current.author && next.at - current.at < horizon)
        continue;
      if (!next && current.at + horizon > through) {
        schedule(current.at + horizon);
        continue;
      }
      const resolved = counts.get(current.author) ?? {
        eligible: 0,
        delays: [],
      };
      resolved.eligible++;
      if (next?.author === self && next.at - current.at < horizon)
        resolved.delays.push(Number(next.at - current.at) / Number(units));
      counts.set(current.author, resolved);
    }
  }
  const result = new Map(
    [...counts].map(([id, sample]) => [id, summarizeReplies(sample)]),
  );
  return { counts: result, samples: counts, nextAt, used };
}

export function summarizeReplies({
  eligible,
  delays,
}: {
  eligible: number;
  delays: number[];
}): ReplyCounts {
  const sorted = [...delays].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    eligible,
    answered: n,
    medianMs: n ? (sorted[(n - 1) >> 1]! + sorted[n >> 1]!) / 2 : null,
  };
}

export function importanceRule(
  kind: 'person' | 'bot' | 'agent',
  self: boolean,
  labels: readonly Label[],
  counts: ReplyCounts | undefined,
  now: number,
  tuning = defaultImportanceTuning,
) {
  validateTuning(tuning);
  const startingLabels = labels.filter(
    (label) => label === 'manager' || label === 'vip',
  );
  const start = startingLabels.length
    ? 'high'
    : kind === 'bot'
      ? 'low'
      : tuning.start;
  const { eligible, answered, medianMs } = (!self && counts) || {
    eligible: 0,
    answered: 0,
    medianMs: null,
  };
  const rate = eligible ? answered / eligible : 0;
  const index = importanceLevels.indexOf(start);
  const shift =
    eligible < tuning.minimum
      ? 0
      : rate >= tuning.upRate &&
          medianMs !== null &&
          medianMs <= tuning.upMedianMs
        ? 1
        : rate <= tuning.downRate ||
            (medianMs !== null && medianMs >= tuning.downMedianMs)
          ? -1
          : 0;
  const result = importanceLevels[Math.min(2, Math.max(0, index + shift))]!;
  const {
    revision,
    horizonMs,
    minimum,
    upRate,
    downRate,
    upMedianMs,
    downMedianMs,
  } = tuning;
  return {
    kind: 'rule' as const,
    revision,
    start,
    startingLabels,
    eligible,
    answered,
    medianMs,
    from: now - tuning.windowMs,
    through: now,
    horizonMs,
    minimum,
    upRate,
    downRate,
    upMedianMs,
    downMedianMs,
    result,
    selfBehaviorExcluded: self,
    movement: importanceLevels.indexOf(result) - index,
  };
}
