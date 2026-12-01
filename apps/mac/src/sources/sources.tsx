import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type RefObject,
} from 'react';
import {
  accessGuidance,
  type AccessIssue,
  type SlackSetup,
  type Source,
  type SourceHealth,
} from '@accomplice/contract';
import { ApiError, type RestClient } from '@accomplice/sdk';

const date = (value: number) => new Date(value).toLocaleString();

function Coverage({
  live,
  history,
  accessCheckPending,
  conversationCheckPending,
  coverageLimits,
}: SourceHealth) {
  return (
    <dl>
      <dt>Live coverage</dt>
      <dd>
        {live.status === 'not-started' && 'Not started'}
        {live.status === 'current' && `Live since ${date(live.since)}`}
        {live.status === 'behind' && `Behind: ${live.reason}`}
        {live.status === 'needs-attention' && (
          <>
            {`Needs your attention: ${live.reason}`}
            <br />
            {live.action}
          </>
        )}
      </dd>
      {accessCheckPending ? (
        <>
          <dt>Slack access</dt>
          <dd>Slack results are temporarily hidden while we check access.</dd>
        </>
      ) : (
        conversationCheckPending && (
          <>
            <dt>Slack access</dt>
            <dd>Checking access to new Slack conversations.</dd>
          </>
        )
      )}
      <dt>History</dt>
      <dd>
        {history.status === 'not-started' && 'Not started'}
        {history.status === 'loading' && (
          <>
            Loading: {history.completed}
            {history.total !== undefined && ` of ${history.total}`}{' '}
            {history.unit}
            {history.oldestCoveredAt !== null && (
              <div>Oldest covered point: {date(history.oldestCoveredAt)}</div>
            )}
          </>
        )}
        {history.status === 'complete' &&
          `Complete from ${date(history.period.from)} to ${date(history.period.to)}`}
        {history.status === 'limited' && (
          <>
            Limited
            <ul>
              {history.limits.map((limit, i) => (
                <li key={i}>
                  {limit.description}
                  {'period' in limit
                    ? ` (${date(limit.period.from)} to ${date(limit.period.to)})`
                    : ` (${limit.changeKind})`}
                </li>
              ))}
            </ul>
          </>
        )}
        {(history.status === 'complete' || history.status === 'limited') && (
          <div>
            Places found during initial Slack setup and threads found in their
            history. Places added later and replies Slack does not surface in
            history are not included.
          </div>
        )}
      </dd>
      {!!coverageLimits?.length && (
        <>
          <dt>Coverage limits</dt>
          <dd>
            <ul>
              {coverageLimits.map(({ kind, period, description }) => (
                <li key={kind + period.from}>
                  {description} ({date(period.from)} to {date(period.to)})
                </li>
              ))}
            </ul>
          </dd>
        </>
      )}
    </dl>
  );
}
type Screen =
  | { kind: 'list' }
  | {
      kind: 'form';
      setup: SlackSetup;
      source?: Source;
    }
  | { kind: 'disconnect' | 'forget'; source: Source };

export function Sources({
  client,
  openSlack,
  headingRef,
  onSourceHealth,
}: {
  client: RestClient;
  openSlack: () => Promise<void>;
  headingRef?: RefObject<HTMLHeadingElement | null>;
  onSourceHealth?: (source: Source | undefined) => void;
}) {
  const [rows, setRows] = useState<Source[]>();
  const [screen, setScreen] = useState<Screen>({ kind: 'list' });
  const [pending, setPending] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [message, setMessage] = useState('');
  const [issue, setIssue] = useState<AccessIssue>();
  const [retryAt, setRetryAt] = useState<number>();
  const [needsRetry, setNeedsRetry] = useState(false);
  const [now, setNow] = useState(Date.now);
  const lifetime = useRef<AbortController>(null);
  const running = useRef(false);
  const read = useRef(0);
  const uncertain = useRef<string | undefined>(undefined);
  const localHeading = useRef<HTMLHeadingElement>(null);
  const heading = headingRef ?? localHeading;
  const user = useRef<HTMLInputElement>(null);
  const app = useRef<HTMLInputElement>(null);
  const healthObserver = useRef(onSourceHealth);

  // Shell epochs can change without replacing the Sources client or its
  // in-flight actions. Only forward reads that still belong to that epoch.
  useLayoutEffect(() => {
    healthObserver.current = onSourceHealth;
  }, [onSourceHealth]);

  const refresh = useCallback(
    async (life: AbortSignal) => {
      const ticket = ++read.current;
      const observe = healthObserver.current;
      try {
        const result = await client.listSources({
          signal: AbortSignal.any([life, AbortSignal.timeout(5000)]),
        });
        if (life.aborted || ticket !== read.current) return;
        setRows(result.sources);
        if (observe === healthObserver.current) observe?.(result.sources[0]);
        setUnavailable(false);
        setNow(Date.now());
        return result.sources;
      } catch {
        if (!life.aborted && ticket === read.current) {
          if (user.current) user.current.value = '';
          if (app.current) app.current.value = '';
          setUnavailable(true);
          if (observe === healthObserver.current) observe?.(undefined);
        }
      }
    },
    [client],
  );

  // Release the screen's request before the shell resumes its source read.
  useLayoutEffect(() => {
    const live = new AbortController();
    lifetime.current = live;
    const poll = () => {
      setNow(Date.now());
      if (!running.current) void refresh(live.signal);
    };
    poll();
    const interval = setInterval(poll, 5000);
    return () => {
      live.abort();
      clearInterval(interval);
      lifetime.current = null;
    };
  }, [refresh]);
  useEffect(() => {
    heading.current?.focus();
  }, [heading, screen.kind]);

  function go(next: Screen) {
    setScreen(next);
    setMessage('');
    setIssue(undefined);
    setRetryAt(undefined);
    setNeedsRetry(false);
    uncertain.current = undefined;
  }

  async function run(
    progress: string,
    work: (life: AbortSignal) => Promise<void>,
  ) {
    const life = lifetime.current?.signal;
    if (!life || life.aborted || running.current) return;
    running.current = true;
    ++read.current; // An older poll cannot overwrite an action's refresh.
    setPending(true);
    setMessage(progress);
    try {
      await work(life);
    } catch {
      if (!life.aborted) {
        setMessage('Could not complete the action. Try again.');
        await refresh(life);
      }
    } finally {
      running.current = false;
      if (!life.aborted) setPending(false);
    }
  }

  const bounded = (life: AbortSignal, ms: number) =>
    AbortSignal.any([life, AbortSignal.timeout(ms)]);

  function start(source?: Source) {
    void run('Loading Slack setup…', async (life) => {
      const setup = await client.startSlackSetup({
        signal: bounded(life, 5000),
      });
      if (!life.aborted)
        go({ kind: 'form', setup, ...(source ? { source } : {}) });
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (
      screen.kind !== 'form' ||
      running.current ||
      pending ||
      unavailable ||
      (retryAt ?? 0) > Date.now() ||
      !user.current ||
      !app.current
    )
      return;
    const body = {
      userToken: user.current.value,
      appToken: app.current.value,
      ...(screen.source ? { sourceId: screen.source.id } : {}),
    };
    user.current.value = '';
    app.current.value = '';
    setIssue(undefined);
    setRetryAt(undefined);
    setNeedsRetry(false);
    const identity = uncertain.current ?? crypto.randomUUID();
    const target = screen.source;
    void run('Checking Slack access…', async (life) => {
      try {
        const result = await client.submitSlackTokens({
          identity,
          body,
          signal: bounded(life, 40_000),
        });
        // Drop the submitted bytes before fetching the committed projection.
        body.userToken = '';
        body.appToken = '';
        if (life.aborted) return;
        uncertain.current = undefined;
        await refresh(life);
        if (life.aborted) return;
        if (result.outcome === 'connected') {
          go({ kind: 'list' });
          setMessage('Slack access verified.');
        } else if (result.outcome === 'needs-attention') {
          setIssue(result.issue);
          setMessage('');
        } else {
          setRetryAt(result.notice.retryAt);
          setNeedsRetry(true);
          setMessage("Couldn't check Slack access. Please try again.");
        }
      } catch (error) {
        body.userToken = '';
        body.appToken = '';
        if (life.aborted) return;
        const definitive =
          error instanceof ApiError &&
          error.code !== 'idempotency_in_progress' &&
          error.status < 500;
        uncertain.current = definitive ? undefined : identity;
        const current = await refresh(life);
        if (life.aborted) return;
        const source = current?.[0];
        if (
          source?.status === 'connected' &&
          !source.canReplaceCredentials &&
          (!target || source.id === target.id)
        ) {
          go({ kind: 'list' });
          setMessage('Refreshed the saved Slack connection.');
        } else {
          setMessage(
            definitive
              ? "Couldn't save the credentials. Review the current source before trying again."
              : 'Could not confirm the result. Re-enter the same pair to retry after the current source refreshes.',
          );
        }
      }
    });
  }

  function change(kind: 'disconnect' | 'forget' | 'recheck', source: Source) {
    void run(
      kind === 'recheck'
        ? 'Checking saved Slack access…'
        : kind === 'disconnect'
          ? 'Disconnecting Slack…'
          : 'Forgetting Slack setup…',
      async (life) => {
        const input = {
          params: { id: source.id },
          signal: bounded(life, 40_000),
        };
        if (kind === 'disconnect') await client.disconnectSource(input);
        else if (kind === 'forget') await client.forgetSlackSetup(input);
        else await client.recheckSource(input);
        await refresh(life);
        if (life.aborted) return;
        go({ kind: 'list' });
        setMessage(
          kind === 'recheck'
            ? 'Slack access check finished.'
            : kind === 'disconnect'
              ? 'Slack disconnected.'
              : 'Slack setup forgotten.',
        );
      },
    );
  }

  const source = rows?.[0];
  const offline = unavailable || rows === undefined;
  const currentDelay = source?.health.rateLimitDelay;
  const visibleDelay =
    currentDelay && currentDelay.retryAt > now ? currentDelay : undefined;
  const visibleDeadline = visibleDelay?.retryAt;
  useEffect(() => {
    if (visibleDeadline === undefined) return;
    const timeout = setTimeout(
      () => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(0, visibleDeadline - Date.now())),
    );
    return () => clearTimeout(timeout);
  }, [visibleDeadline, now]);
  const validationDelayed =
    (source?.health.validationNotice?.retryAt ?? 0) > now;
  const guidance = issue && accessGuidance(issue);
  const issueStep =
    issue?.code === 'missing-scopes' && issue.credentialRole !== 'app'
      ? 1
      : issue?.code === 'wrong-token-type' && issue.credentialRole !== 'app'
        ? 2
        : 3;
  const issueMessage = guidance && (
    <p role="status">
      Needs your attention: {guidance.reason}. {guidance.action}
      {issue?.code === 'workspace-mismatch' &&
        screen.kind === 'form' &&
        screen.source &&
        (screen.source.canForgetSetup
          ? ' To use a different account, go back and choose Forget setup.'
          : ' This source can reconnect only to its original workspace and account.')}
    </p>
  );

  return (
    <section aria-label="Sources">
      <h2 ref={heading} tabIndex={-1}>
        {screen.kind === 'list'
          ? 'Sources'
          : screen.kind === 'form'
            ? 'Set up Slack'
            : screen.kind === 'forget'
              ? 'Forget Slack setup?'
              : 'Disconnect Slack?'}
      </h2>
      {offline && (
        <p role="status">
          {unavailable
            ? 'Local Accomplice service is unavailable. Source status is not up to date.'
            : 'Loading sources…'}
        </p>
      )}
      {screen.kind === 'list' &&
        !offline &&
        (source ? (
          <>
            <h3>Slack</h3>
            <p>
              {source.status === 'connected' ? 'Connected as' : 'Disconnected:'}{' '}
              {source.slackUserDisplayName ?? source.slackUserId} in{' '}
              {source.workspaceName}
            </p>
            <Coverage {...source.health} />
            {source.health.validationNotice && !validationDelayed && (
              <p role="status">Couldn’t check Slack access. We’ll try again.</p>
            )}
            {visibleDelay && (
              <p role="status">
                {visibleDelay.reason} Next check: {date(visibleDelay.retryAt)}.
              </p>
            )}
            {source.status === 'connected' ? (
              <>
                <button
                  disabled={pending || validationDelayed}
                  onClick={() => change('recheck', source)}
                >
                  Recheck
                </button>
                {source.canReplaceCredentials && (
                  <button disabled={pending} onClick={() => start(source)}>
                    Replace credentials
                  </button>
                )}
                <button
                  disabled={pending}
                  onClick={() => go({ kind: 'disconnect', source })}
                >
                  Disconnect
                </button>
              </>
            ) : (
              <>
                <button disabled={pending} onClick={() => start(source)}>
                  Reconnect
                </button>
                {source.canForgetSetup && (
                  <button
                    disabled={pending}
                    onClick={() => go({ kind: 'forget', source })}
                  >
                    Forget setup
                  </button>
                )}
              </>
            )}
          </>
        ) : (
          <fieldset disabled={pending}>
            <legend>Add source</legend>
            <button onClick={() => start()}>Slack</button>
          </fieldset>
        ))}
      {screen.kind === 'form' && (
        <>
          <ol>
            <li>
              <h3>Create your Slack app</h3>
              <p>
                This internal app is for your account only. Don’t share it with
                coworkers. Your workspace admin may need to approve it. Choose
                “From an app manifest” in Slack and paste this manifest.
              </p>
              <button
                disabled={pending}
                onClick={() =>
                  void run('Opening Slack…', async (life) => {
                    await openSlack();
                    if (!life.aborted)
                      setMessage('Opened Slack in your browser.');
                  })
                }
              >
                Open Slack to create app
              </button>
              <button
                disabled={pending}
                onClick={() =>
                  void run('Copying manifest…', async (life) => {
                    await navigator.clipboard.writeText(screen.setup.manifest);
                    if (!life.aborted) setMessage('Manifest copied.');
                  })
                }
              >
                Copy manifest
              </button>
              <details>
                <summary>Manifest and permissions</summary>
                <ul>
                  {screen.setup.scopeExplanations.map(
                    ({ scope, description }) => (
                      <li key={scope}>
                        <code>{scope}</code>: {description}
                      </li>
                    ),
                  )}
                </ul>
                <pre className="slack-manifest">{screen.setup.manifest}</pre>
              </details>
              {issueStep === 1 && issueMessage}
            </li>
            <li>
              <h3>Install it and copy your user token</h3>
              <p>
                Install the app in the intended workspace. In OAuth &amp;
                Permissions, copy the User OAuth Token, not a bot token.
              </p>
              {issueStep === 2 && issueMessage}
            </li>
            <li>
              <h3>Create the app-level token and enter both tokens</h3>
              <p>
                In Basic Information for the same app, create an app-level token
                with <code>connections:write</code>. This permission opens
                Slack’s Socket Mode connection.
              </p>
              <form onSubmit={submit} autoComplete="off">
                <fieldset disabled={pending || offline || (retryAt ?? 0) > now}>
                  <legend>Slack credentials</legend>
                  <label>
                    User OAuth Token{' '}
                    <input
                      ref={user}
                      type="password"
                      maxLength={4096}
                      required
                      autoComplete="off"
                    />
                  </label>
                  <label>
                    App-level token{' '}
                    <input
                      ref={app}
                      type="password"
                      maxLength={4096}
                      required
                      autoComplete="off"
                    />
                  </label>
                  <button type="submit">
                    {uncertain.current || needsRetry
                      ? 'Retry check'
                      : 'Check and save'}
                  </button>
                </fieldset>
              </form>
              {issueStep === 3 && issueMessage}
              {retryAt !== undefined && retryAt > now && (
                <p role="status">
                  Slack limited this check. Try again after {date(retryAt)}.
                </p>
              )}
            </li>
          </ol>
          <button onClick={() => go({ kind: 'list' })} disabled={pending}>
            Back to Sources
          </button>
        </>
      )}
      {(screen.kind === 'disconnect' || screen.kind === 'forget') && (
        <>
          <p>
            {screen.kind === 'disconnect'
              ? 'Remove the saved Slack credentials from Accomplice? Your Slack app stays installed.'
              : 'Remove the saved connection details? You can then set up another Slack account.'}
          </p>
          <button disabled={pending} onClick={() => go({ kind: 'list' })}>
            Cancel
          </button>
          <button
            disabled={pending || offline}
            onClick={() => change(screen.kind, screen.source)}
          >
            {screen.kind === 'disconnect'
              ? 'Confirm disconnect'
              : 'Confirm forget setup'}
          </button>
        </>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
