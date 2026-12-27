import type { Source } from '@accomplice/contract';
import { useCallback, useLayoutEffect, useState } from 'react';
import type { Session } from '../live/use-live-view.js';
import { bounded } from '../connection/async.js';

type SourceWarning = {
  detail: string;
  /** All that the banner says about it. */
  headline: string;
  /** Only the owner can fix it. Accomplice keeps trying the others. */
  owner: boolean;
  until?: number;
};

export function sourceWarning(
  source: Source | undefined,
  now: number,
): SourceWarning | undefined {
  if (!source) return;
  const { health } = source;
  const attention = 'Slack needs attention.';
  const owner = (detail: string, headline = attention) => ({
    detail,
    headline,
    owner: true,
  });
  const retrying = (detail: string) => ({
    detail,
    headline: attention,
    owner: false,
  });
  if (source.status === 'disconnected')
    return owner('Slack is disconnected.', 'Slack is disconnected.');
  if (health.accessIssue)
    return owner(
      'Accomplice no longer has the Slack access it needs. Check Sources for next steps.',
    );
  if (health.accessCheckPending)
    return retrying(
      'Accomplice is checking whether it still has access to Slack.',
    );
  if (health.validationNotice)
    return retrying(
      'Accomplice couldn’t check Slack access. It will try again.',
    );
  if (health.live.status === 'needs-attention')
    return owner('Slack updates need attention. Check Sources for next steps.');
  if (health.live.status === 'behind')
    return retrying('Slack updates are behind. Check Sources for progress.');
  if (health.rateLimitDelay && health.rateLimitDelay.retryAt > now)
    return {
      ...retrying('Slack is limiting how often Accomplice can read updates.'),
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
  sourcesOpen: boolean,
) {
  /** The last good answer. Null means that no source is set up. */
  const [report, setReport] = useState<{
    session: Session;
    source: Source | null;
    warning: SourceWarning | undefined;
    /** The read itself found no trouble. A delay that ran out proves less. */
    healthy: boolean;
  }>();
  const current = report && report.session === session ? report : undefined;
  const warning = current?.warning;
  const [history, setHistory] = useState<{
    session: Session;
    importing: ImportState | null;
  }>();
  const importing =
    history && history.session === session ? history.importing : undefined;
  const record = useCallback(
    (source: Source | undefined, failed = false) => {
      if (!session) return;
      // One failed read does not make the last answer wrong.
      setHistory((last) =>
        failed
          ? last?.session === session
            ? last
            : { session, importing: null }
          : { session, importing: importState(source) },
      );
      if (failed) return;
      const warning = sourceWarning(source, Date.now());
      setReport({
        session,
        source: source ?? null,
        warning,
        healthy: !warning,
      });
    },
    [session],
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
        setReport((last) =>
          last && last.warning === warning
            ? { ...last, warning: undefined }
            : last,
        );
      else timer = setTimeout(expire, Math.min(2_147_483_647, remaining));
    }
    expire();
    return () => clearTimeout(timer);
  }, [warning]);

  return {
    source: current?.source,
    healthy: current?.healthy,
    warning,
    importing,
    record,
  };
}
