import type { Source } from '@accomplice/contract';
import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import type { Session } from '../live/use-live-view.js';
import { bounded } from '../connection/async.js';

type SourceWarning = { detail: string; until?: number };

export function sourceWarning(
  source: Source | undefined,
  now: number,
): SourceWarning | undefined {
  if (!source) return;
  const { health } = source;
  if (source.status === 'disconnected')
    return { detail: 'Slack is disconnected. Reconnect it in Sources.' };
  if (health.accessIssue)
    return {
      detail:
        'Accomplice no longer has the Slack access it needs. Check Sources for next steps.',
    };
  if (health.accessCheckPending)
    return {
      detail: 'Accomplice is checking whether it still has access to Slack.',
    };
  if (health.validationNotice)
    return {
      detail: 'Accomplice couldn’t check Slack access. It will try again.',
    };
  if (health.live.status === 'needs-attention')
    return {
      detail: 'Slack updates need attention. Check Sources for next steps.',
    };
  if (health.live.status === 'behind')
    return { detail: 'Slack updates are behind. Check Sources for progress.' };
  if (health.rateLimitDelay && health.rateLimitDelay.retryAt > now)
    return {
      detail: 'Slack is limiting how often Accomplice can read updates.',
      until: health.rateLimitDelay.retryAt,
    };
}

/** `stopped` is an unfinished import that cannot go on without the user. */
export type ImportState = 'running' | 'stopped' | 'idle';

export function importState(source: Source | undefined): ImportState {
  const history = source?.health.history.status;
  if (!source || (history !== 'loading' && history !== 'not-started'))
    return 'idle';
  return source.status === 'connected' && !source.health.accessIssue
    ? 'running'
    : 'stopped';
}

const pollMs = 30_000;
const timeoutMs = 5_000;

export function useSourceHealth(
  session: Session | undefined,
  generation: number | undefined,
  sourcesOpen: boolean,
) {
  // Invalidate the visible report in render, before polling cleanup runs.
  const epoch = useMemo(() => ({ session, generation }), [session, generation]);
  const [report, setReport] = useState<{
    epoch: typeof epoch;
    warning: SourceWarning;
  }>();
  const warning = report?.epoch === epoch ? report.warning : undefined;
  // Unlike a warning, this is not about the view on screen. Keep it through
  // view changes, so an empty view does not lose its reason while rechecking.
  const [history, setHistory] = useState<{
    session: Session;
    importing: ImportState | null;
  }>();
  const importing =
    history && history.session === session ? history.importing : undefined;
  const record = useCallback(
    (source: Source | undefined, failed = false) => {
      if (session)
        // One failed read does not make the last answer wrong.
        setHistory((last) =>
          failed
            ? last?.session === session
              ? last
              : { session, importing: null }
            : { session, importing: importState(source) },
        );
      const warning = session && sourceWarning(source, Date.now());
      setReport(warning ? { epoch, warning } : undefined);
    },
    [epoch, session],
  );

  useLayoutEffect(() => {
    if (!session) {
      setReport(undefined);
      return;
    }
    if (sourcesOpen) return;
    const client = session.client;
    let active: AbortController | undefined;
    let interval: ReturnType<typeof setInterval> | undefined;
    function stop() {
      active?.abort();
      active = undefined;
      clearInterval(interval);
      interval = undefined;
    }
    function start() {
      if (document.hidden) {
        stop();
        return;
      }
      if (active) return;
      const lifetime = new AbortController();
      active = lifetime;
      let reading = false;
      async function read() {
        if (reading || lifetime.signal.aborted || document.hidden) return;
        reading = true;
        try {
          const result = await bounded(lifetime.signal, timeoutMs, (signal) =>
            client.listSources({ signal }),
          );
          if (!lifetime.signal.aborted) record(result.sources[0]);
        } catch {
          if (!lifetime.signal.aborted) record(undefined, true);
        } finally {
          reading = false;
        }
      }
      void read();
      interval = setInterval(() => void read(), pollMs);
    }
    start();
    document.addEventListener('visibilitychange', start);
    window.addEventListener('pagehide', stop);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', start);
      window.removeEventListener('pagehide', stop);
    };
  }, [record, session, sourcesOpen]);

  useLayoutEffect(() => {
    if (warning?.until === undefined) return;
    const until = warning.until;
    let timer: ReturnType<typeof setTimeout>;
    function expire() {
      const remaining = until - Date.now();
      if (remaining <= 0)
        setReport((last) => (last?.warning === warning ? undefined : last));
      else timer = setTimeout(expire, Math.min(2_147_483_647, remaining));
    }
    expire();
    return () => clearTimeout(timer);
  }, [warning]);

  return { warning, importing, record };
}
