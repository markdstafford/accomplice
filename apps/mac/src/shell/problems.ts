import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { resetText, type DailyLimit } from '../ai/daily-limit.js';
import type { Connection } from '../ai/labels.js';
import { providerNames, providerStop } from '../ai/providers.js';
import { retryContentRead } from '../connection/async.js';
import type { Session } from '../live/use-live-view.js';
import type { useSourceHealth } from './source-health.js';

export type ProblemPage = 'Sources' | 'AI';
/** One thing that stopped, from when it stops until it works again. */
export type Problem = {
  /** Stays the same while the reason changes, and says nothing private. */
  key: string;
  page: ProblemPage;
  /** What the toolbar's list says. */
  text: string;
  /** The start of a banner about this one alone. */
  headline: string;
  /** Only the owner can fix it. */
  owner: boolean;
  /** It holds back something in use, so a banner may say so. */
  urgent: boolean;
  /** The list always shows it, however many others there are. */
  always?: boolean;
};
/** What the shell knows about AI: each provider, and today's checks. */
export type AiHealth = {
  connections: readonly Connection[];
  dailyLimit: DailyLimit;
};
type SourceHealth = Pick<
  ReturnType<typeof useSourceHealth>,
  'source' | 'warning' | 'healthy'
>;

const sourceKey = (id: string) => 'source:' + id;
const providerKey = (id: string) => 'provider:' + id;
const dailyKey = (date: string) => 'ai-daily-limit:' + date;
const reviewKey = (id: string, call: string) => 'review:' + id + ':' + call;

/** The limit works as the owner set it, so this is never a banner. */
function dailyPause(limit: DailyLimit, now: number): Problem {
  const headline = "AI reached today's limit.";
  return {
    key: dailyKey(limit.localDate),
    page: 'AI',
    text: `${headline} It continues ${resetText(limit, now)}.`,
    headline,
    owner: false,
    urgent: false,
    always: true,
  };
}

export function currentProblems(
  { source, warning }: Omit<SourceHealth, 'healthy'>,
  health: AiHealth | undefined,
  now: number,
): Problem[] {
  const { connections = [], dailyLimit } = health ?? {};
  const active = connections.filter(({ state }) => state === 'active');
  const names = providerNames(active);
  const ai = active.flatMap((connection): Problem[] => {
    const stop = providerStop(connection, names, now);
    const { id, health, reason, review } = connection;
    if (!stop || !health) return [];
    const owner = health.disposition === 'owner';
    return [
      {
        key:
          reason === 'review-required' && review
            ? reviewKey(id, review.call)
            : providerKey(id),
        page: 'AI',
        text: stop.text,
        headline: stop.headline,
        owner,
        urgent: owner && health.usedByEnabledCheck,
      },
    ];
  });
  return [
    ...(source && warning
      ? [
          {
            key: sourceKey(source.id),
            page: 'Sources' as const,
            text: warning.detail,
            headline: warning.headline,
            owner: warning.owner,
            urgent: warning.owner,
          },
        ]
      : []),
    ...ai.filter(({ owner }) => owner),
    ...ai.filter(({ owner }) => !owner),
    ...(dailyLimit?.enabled && dailyLimit.reached
      ? [dailyPause(dailyLimit, now)]
      : []),
  ];
}

/**
 * Whether a good read shows that a dismissed problem ended. A reason that
 * changed, or a read that failed, does not.
 */
export function hasEnded(
  key: string,
  { source, healthy }: Omit<SourceHealth, 'warning'>,
  ai: AiHealth | undefined,
) {
  const family = key.slice(0, key.indexOf(':'));
  const rest = key.slice(family.length + 1);
  // A connection's id may have a colon. A held call's id does not.
  const id = family === 'review' ? rest.slice(0, rest.lastIndexOf(':')) : rest;
  if (family === 'source')
    return source !== undefined && (source?.id !== id || !!healthy);
  if (!ai) return false;
  if (family === 'ai-daily-limit')
    return !ai.dailyLimit.reached || ai.dailyLimit.localDate !== rest;
  const connection = ai.connections.find((item) => item.id === id);
  if (!connection || connection.state === 'disconnected') return true;
  return family === 'review'
    ? connection.review?.call !== rest.slice(id.length + 1)
    : connection.state === 'active' && connection.reason === null;
}

/** What the banner says about these problems, and where it leads. */
export function bannerFor(problems: readonly Problem[]) {
  const slack = problems.find(({ page }) => page === 'Sources');
  const ai = problems.filter(({ page }) => page === 'AI');
  const [first] = ai;
  if (!slack && !first) return;
  const providers = `${ai.length} AI ${ai.length === 1 ? 'provider' : 'providers'}`;
  const text =
    slack && first
      ? `Slack and ${providers} have stopped.`
      : slack
        ? slack.headline
        : ai.length === 1
          ? first!.headline
          : `${providers} have stopped.`;
  return {
    text: text + ' Some things may be missing or out of date.',
    /** Undefined when they are on both pages. */
    page: slack && first ? undefined : (first ?? slack)!.page,
    keys: problems.map(({ key }) => key),
  };
}

const storageKey = 'accomplice.dismissed-problems';
/** Every key above, as it is read back after a restart. */
export const savedKey =
  /^(?:source|provider|review|ai-daily-limit):[\w.:-]{1,300}$/;
const mostKeys = 200;
function readDismissed(): readonly string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '');
    const { version, keys } = saved as { version?: unknown; keys?: unknown };
    if (version !== 1 || !Array.isArray(keys)) return [];
    return keys
      .filter(
        (key): key is string => typeof key === 'string' && savedKey.test(key),
      )
      .slice(-mostKeys);
  } catch {
    return [];
  }
}
function saveDismissed(keys: readonly string[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ version: 1, keys }));
  } catch {
    // It stays dismissed until this window closes.
  }
}

/** The connections as the shell last read them. Settings writes here too. */
export const connectionHealthKey = (session: Session['id'] | undefined) => [
  'ai',
  session,
  'health',
];

/** Everything that stopped, and what the owner has not dismissed. */
export function useProblems({
  session,
  sources,
  paused,
  cache,
}: {
  session: Session | undefined;
  sources: SourceHealth;
  /** Another page is reading the same things. */
  paused: boolean;
  cache: QueryClient;
}) {
  const client = session?.client;
  const { data: ai, dataUpdatedAt } = useQuery(
    {
      queryKey: connectionHealthKey(session?.id),
      enabled: !!client && !paused,
      queryFn: async ({ signal }): Promise<AiHealth> => {
        const { items, dailyLimit } = await retryContentRead(
          signal,
          (signal) => client!.listAiConnections({ signal }),
          0,
        );
        return { connections: items, dailyLimit };
      },
      refetchInterval: 30_000,
      refetchOnWindowFocus: 'always',
      retry: false,
    },
    cache,
  );
  const [dismissed, setDismissed] = useState(readDismissed);
  const { source, warning, healthy } = sources;
  useLayoutEffect(() => {
    const left = dismissed.filter(
      (key) => !hasEnded(key, { source, healthy }, ai),
    );
    if (left.length === dismissed.length) return;
    setDismissed(left);
    saveDismissed(left);
  }, [dismissed, source, healthy, ai]);
  // A new read moves “in 5 minutes” on, even when nothing else changed.
  const problems = useMemo(
    () => currentProblems({ source, warning }, ai, Date.now()),
    [source, warning, ai, dataUpdatedAt],
  );
  const banner = bannerFor(
    problems.filter(({ key, urgent }) => urgent && !dismissed.includes(key)),
  );
  const dismiss = useCallback((keys: readonly string[]) => {
    setDismissed((last) => {
      const next = [...new Set([...last, ...keys])].slice(-mostKeys);
      saveDismissed(next);
      return next;
    });
  }, []);
  return { problems, banner, dismiss };
}
export type Problems = ReturnType<typeof useProblems>;
