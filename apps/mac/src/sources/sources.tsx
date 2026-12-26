import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  accessGuidance,
  checklistStep,
  type SlackSetupProgress,
  type AccessIssue,
  type SlackSetup,
  type Source,
  type SourceHealth,
  type SlackReconciliationStatus,
} from '@accomplice/contract';
import { ApiError, type RestClient } from '@accomplice/sdk';
import {
  Button,
  SettingsActions,
  Checklist,
  ChecklistStep,
  CodeExcerpt,
  Confirmation,
  FieldNote,
  type FieldFeedback,
  SecretField,
} from '@accomplice/ui';
import { focusAvailable } from '../shell/focus.js';

function issueStepFor(issue: AccessIssue) {
  if (issue.code === 'missing-scopes' && issue.credentialRole !== 'app')
    return 1;
  if (issue.code === 'wrong-token-type' && issue.credentialRole !== 'app')
    return 2;
  return 3;
}

const date = (value: number) => new Date(value).toLocaleString();

const recentStatus = {
  'not-started': 'Not checked yet',
  queued: 'Queued',
  running: 'Checking Slack',
  delayed: 'Waiting',
  checked: 'Checked',
  partial: 'Some history could not be checked',
  unavailable: 'Check unavailable',
} as const;
const sampledStatus = {
  'not-started': 'Not checked yet',
  queued: 'Queued',
  running: 'Checking Slack',
  delayed: 'Waiting',
  partial: 'Partially checked',
  complete: 'Selection checked',
} as const;
const intervalReason = {
  pending: 'Queued',
  access: 'Waiting for access',
  'provider-limit': 'Slack did not provide complete history',
  pagination: 'Pagination could not finish',
  retry: 'Waiting to retry',
  uncertain: 'Approximate range still to check',
} as const;
const dates = (from: number, to: number) => `${date(from)} to ${date(to)}`;
const syncHelp =
  'Starts or joins the background check for new Slack messages. You can keep using Accomplice while it catches up.';

function BackgroundCoverage({ state }: { state: SlackReconciliationStatus }) {
  const { recent, older, recovered, gap } = state;
  return (
    <>
      <dt>Slack socket</dt>
      <dd>
        {state.opening !== null
          ? `Connected since ${date(state.opening)}`
          : 'Not connected'}
        <div>
          {state.lastAcceptedEvent === null
            ? 'No event recorded yet.'
            : `Last accepted event: ${date(state.lastAcceptedEvent)}`}
        </div>
      </dd>
      <dt>Known delivery gap</dt>
      <dd>
        {gap ? (
          <>
            {gap.to === null
              ? `Since ${date(gap.from)}`
              : dates(gap.from, gap.to)}
            {gap.pending ? ' · Recovery pending' : ' · Recovery finished'}
          </>
        ) : (
          'No known gap'
        )}
      </dd>
      <dt>History catch-up</dt>
      <dd>
        <div>
          {recent.checked
            ? `Last checked: ${dates(recent.checked.from, recent.checked.to)} · ${recent.checked.places} conversations (${recent.checked.scope === 'partial' ? 'partial scope' : 'all known eligible'})`
            : 'Not checked yet.'}
        </div>
        {recent.phase !== 'not-started' && (
          <div>
            {recent.phase === 'delayed' && recent.retryAt !== undefined
              ? `Waiting until ${date(recent.retryAt)}`
              : recentStatus[recent.phase]}
          </div>
        )}
        {recent.successorPending && <div>Another check is queued.</div>}
        {recent.discovery === 'pending' && (
          <div>Still looking for conversations.</div>
        )}
        {recent.discovery === 'partial' && (
          <div>Slack did not provide a complete conversation list.</div>
        )}
        {recent.outstandingPlaces > 0 && (
          <div>
            Known conversations with work left: {recent.outstandingPlaces}.
          </div>
        )}
        {recent.oldestPendingAt !== null && (
          <div>
            Oldest known unchecked time: {date(recent.oldestPendingAt)}.
          </div>
        )}
        {recent.olderHistoryUnknown && (
          <div>Older history may be unavailable or unchecked.</div>
        )}
        {!!recent.intervals.length && (
          <ul>
            {recent.intervals.map(({ from, to, reason, retryAt }, index) => (
              <li key={`${from}:${to}:${index}`}>
                {intervalReason[reason]}: {dates(from, to)}
                {retryAt !== undefined && ` · Retry at ${date(retryAt)}`}
              </li>
            ))}
          </ul>
        )}
      </dd>
      <dt>Older replies and edits</dt>
      <dd>
        <div>
          Edits: {sampledStatus[older.edits.phase]}
          {older.edits.checked &&
            ` · Last checked selection: ${dates(older.edits.checked.from, older.edits.checked.to)}`}
        </div>
        <div>
          Replies: {sampledStatus[older.replies.phase]}
          {older.replies.checked &&
            ` · Last checked selection: ${dates(older.replies.checked.from, older.replies.checked.to)}`}
        </div>
        <div>
          Older threads and edits outside the selection may be missed.
          Background checks can’t verify deleted messages.
        </div>
      </dd>
      <dt>Recovered messages</dt>
      <dd>
        New messages found by background checks: {recovered.count} since{' '}
        {date(recovered.since)}.
      </dd>
    </>
  );
}

function Coverage({
  live,
  history,
  accessCheckPending,
  conversationCheckPending,
  coverageLimits,
  reconciliation,
  connected,
}: SourceHealth & { connected: boolean }) {
  const limits = new Map<string, Set<string>>();
  for (const limit of [
    ...(history.status === 'limited' ? history.limits : []),
    ...(coverageLimits ?? []),
  ]) {
    const details = limits.get(limit.description) ?? new Set<string>();
    details.add(
      'period' in limit
        ? `${date(limit.period.from)} – ${date(limit.period.to)}`
        : limit.changeKind,
    );
    limits.set(limit.description, details);
  }
  const settled = history.status === 'limited' || history.status === 'complete';
  return (
    <dl>
      <dt>Sync status</dt>
      <dd>
        {live.status === 'not-started' && 'Not started'}
        {live.status === 'current' && `Live since ${date(live.since)}`}
        {live.status === 'behind' &&
          (live.reason.toLowerCase() === 'catching up'
            ? 'Catching up'
            : `Behind — ${live.reason}`)}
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
            Older history is still loading: {history.completed}
            {history.total !== undefined && ` of ${history.total}`}{' '}
            {history.unit}
            {history.oldestCoveredAt !== null && (
              <div>Oldest covered point: {date(history.oldestCoveredAt)}</div>
            )}
          </>
        )}
        {history.status === 'complete' &&
          `Complete from ${date(history.period.from)} to ${date(history.period.to)}`}
        {history.status === 'limited' && 'Limited'}
        {limits.size > 0 && <div>Some messages or changes may be missing.</div>}
        {(settled || limits.size > 0) && (
          <details>
            <summary>Coverage details</summary>
            {!!limits.size && (
              <ul>
                {[...limits].map(([description, details]) => (
                  <li key={description}>
                    <details>
                      <summary>{description}</summary>
                      {[...details].map((detail) => (
                        <div key={detail}>{detail}</div>
                      ))}
                    </details>
                  </li>
                ))}
              </ul>
            )}
            {settled && (
              <p>
                Places found during initial Slack setup and threads found in
                their history. Places added later and replies Slack does not
                surface in history are not included.
              </p>
            )}
          </details>
        )}
      </dd>
      {reconciliation ? (
        <BackgroundCoverage state={reconciliation} />
      ) : (
        connected && (
          <>
            <dt>History catch-up</dt>
            <dd>Background check status unavailable.</dd>
          </>
        )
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
  onSourceHealth,
  inline = false,
  primaryEditor = false,
  reportBusy,
  reportFailure,
  renderImportant,
}: {
  client: RestClient;
  openSlack: () => Promise<void>;
  onSourceHealth?: (source: Source | undefined) => void;
  inline?: boolean;
  primaryEditor?: boolean;
  reportBusy?: (busy: boolean) => void;
  reportFailure?: (failed: boolean) => void;
  renderImportant?: (source: Source) => ReactNode;
}) {
  const [rows, setRows] = useState<Source[]>();
  const [screen, setScreen] = useState<Screen>({ kind: 'list' });
  const [pending, setPending] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const syncInFlight = useRef<AbortSignal | null>(null);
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
  const heading = useRef<HTMLHeadingElement>(null);
  const setupHeading = useRef<HTMLHeadingElement>(null);
  const stepFocus = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);
  const focusScreen = useRef(false);
  const confirmInvoker = useRef<HTMLButtonElement | null>(null);
  const [openStep, setOpenStep] = useState<number>();
  const [currentStep, setCurrentStep] = useState(1);
  const [progress, setProgress] = useState<SlackSetupProgress>();
  const confirmed = useRef<SlackSetupProgress>(undefined);
  const [progressNote, setProgressNote] = useState<FieldFeedback | null>(null);
  const autoStarted = useRef(false);
  const completed = [
    progress?.appCreated ? 1 : 0,
    progress?.appInstalled ? 2 : 0,
  ];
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
    setSyncing(false);
    setSyncMessage('');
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
  useLayoutEffect(() => {
    if (focusScreen.current)
      focusAvailable(
        screen.kind === 'form' ? setupHeading.current : heading.current,
      );
    if (focusStep.current) focusAvailable(stepFocus.current);
    focusScreen.current = focusStep.current = false;
  });

  function go(next: Screen) {
    if (next.kind === 'form' || screen.kind === 'form')
      focusScreen.current = true;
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
    reportBusy?.(true);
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
      if (!life.aborted) {
        setPending(false);
        reportBusy?.(false);
      }
    }
  }

  const bounded = (life: AbortSignal, ms: number) =>
    AbortSignal.any([life, AbortSignal.timeout(ms)]);

  function start(source?: Source, automatic = false) {
    void run('Loading Slack setup…', async (life) => {
      const signal = bounded(life, 5000);
      const [setup, progress] = await Promise.all([
        client.startSlackSetup({ signal }),
        client.getSlackSetupProgress({ signal }),
      ]);
      if (!life.aborted) {
        acceptProgress(progress);
        go({ kind: 'form', setup, ...(source ? { source } : {}) });
        if (automatic) focusScreen.current = focusStep.current = false;
      }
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
          showStep(issueStepFor(result.issue));
          setMessage('');
        } else {
          setRetryAt(result.notice.retryAt);
          setNeedsRetry(true);
          showStep(3);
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

  async function sync(source: Source) {
    const life = lifetime.current?.signal;
    if (!life || life.aborted || syncInFlight.current === life) return;
    syncInFlight.current = life;
    setSyncing(true);
    setSyncMessage('');
    try {
      const { outcome } = await client.syncSource({
        params: { id: source.id },
        signal: bounded(life, 5000),
      });
      if (!life.aborted) {
        setSyncMessage(
          outcome === 'queued'
            ? 'Slack sync queued'
            : 'Joined the current Slack sync',
        );
        if (!running.current) void refresh(life);
      }
    } catch {
      if (!life.aborted)
        setSyncMessage('Could not confirm the Slack sync request. Try again.');
    } finally {
      if (syncInFlight.current === life) syncInFlight.current = null;
      if (!life.aborted) setSyncing(false);
    }
  }

  const source = rows?.[0];
  const offline = unavailable || rows === undefined;
  useEffect(() => {
    if (
      !inline ||
      offline ||
      source?.status === 'connected' ||
      autoStarted.current
    )
      return;
    autoStarted.current = true;
    start(source, true);
  });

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
  const issueStep = issue && issueStepFor(issue);
  function showStep(step: number) {
    focusStep.current = true;
    setCurrentStep(step);
    setOpenStep(step);
  }
  function acceptProgress(next: SlackSetupProgress) {
    confirmed.current = next;
    setProgress(next);
    showStep(checklistStep.options.indexOf(next.currentStep) + 1);
  }
  function visit(step: number, mark = false, identity = crypto.randomUUID()) {
    const progress = confirmed.current;
    if (!progress) return;
    void run('Saving checklist position…', async (life) => {
      setProgressNote({ kind: 'pending' });
      const body = {
        revision: progress.revision,
        action: mark ? ('mark-done' as const) : ('visit' as const),
        step: checklistStep.options[step - 1]!,
      };
      try {
        const result = await client.putSlackSetupProgress({
          identity,
          body,
          signal: bounded(life, 5000),
        });
        if (!life.aborted) {
          acceptProgress(result);
          reportFailure?.(false);
          setProgressNote({ kind: 'saved', at: Date.now() });
          setMessage('');
        }
      } catch (error) {
        if (life.aborted) return;
        const conflict =
          error instanceof ApiError && error.code === 'setup_conflict';
        reportFailure?.(true);
        setProgressNote({
          kind: 'failed',
          retry: () =>
            visit(step, mark, conflict ? crypto.randomUUID() : identity),
        });
        setMessage('');
        if (conflict)
          acceptProgress(
            await client.getSlackSetupProgress({ signal: bounded(life, 5000) }),
          );
      }
    });
  }
  function markDone(step: number) {
    visit(step, true);
  }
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
      {(!inline || source || screen.kind !== 'form') && (
        <h2 ref={heading} tabIndex={-1}>
          {inline ? 'Connect Slack' : 'Connected sources'}
        </h2>
      )}
      {offline && (
        <p role="status">
          {unavailable
            ? 'Local Accomplice service is unavailable. Source status is not up to date.'
            : 'Loading sources…'}
        </p>
      )}
      {!offline &&
        (source ? (
          <>
            <h3>Slack</h3>
            <p>
              {source.status === 'connected' ? 'Connected as' : 'Disconnected:'}{' '}
              {source.slackUserDisplayName ?? source.slackUserId} in{' '}
              {source.workspaceName}
            </p>
            <Coverage
              {...source.health}
              connected={source.status === 'connected'}
            />
            {source.status === 'connected' && renderImportant?.(source)}
            {source.status === 'connected' &&
              !source.grantedScopes.includes('emoji:read') && (
                <p>
                  For custom emoji pictures, add the emoji permission in Slack,
                  reinstall the app, then choose Recheck.
                </p>
              )}
            {source.health.validationNotice && !validationDelayed && (
              <p role="status">Couldn’t check Slack access. We’ll try again.</p>
            )}
            {visibleDelay && (
              <p role="status">
                {visibleDelay.reason} Next check: {date(visibleDelay.retryAt)}.
              </p>
            )}
            {screen.kind !== 'form' && (
              <SettingsActions>
                {source.status === 'connected' ? (
                  <>
                    <Button
                      disabled={pending || validationDelayed}
                      onClick={() => change('recheck', source)}
                    >
                      Recheck
                    </Button>
                    {source.health.reconciliation && (
                      <Button
                        busy={syncing}
                        disabled={!!source.health.accessIssue}
                        aria-describedby="slack-sync-help"
                        onClick={() => void sync(source)}
                      >
                        Sync now
                      </Button>
                    )}
                    {source.canReplaceCredentials && (
                      <Button disabled={pending} onClick={() => start(source)}>
                        Replace credentials
                      </Button>
                    )}
                    <Button
                      disabled={pending}
                      onClick={(event) => {
                        confirmInvoker.current = event.currentTarget;
                        go({ kind: 'disconnect', source });
                      }}
                    >
                      Disconnect
                    </Button>
                  </>
                ) : (
                  <>
                    <Button disabled={pending} onClick={() => start(source)}>
                      Reconnect
                    </Button>
                    {source.canForgetSetup && (
                      <Button
                        disabled={pending}
                        onClick={(event) => {
                          confirmInvoker.current = event.currentTarget;
                          go({ kind: 'forget', source });
                        }}
                      >
                        Forget setup
                      </Button>
                    )}
                  </>
                )}
              </SettingsActions>
            )}
            {source.health.reconciliation &&
              source.status === 'connected' &&
              screen.kind !== 'form' && <p id="slack-sync-help">{syncHelp}</p>}
          </>
        ) : (
          <>
            {(!inline || screen.kind !== 'form') && (
              <p>No sources connected yet.</p>
            )}
            {screen.kind !== 'form' && (
              <fieldset disabled={pending}>
                <legend>Add source</legend>
                <Button onClick={() => start()}>Slack</Button>
              </fieldset>
            )}
          </>
        ))}
      {screen.kind === 'form' && (
        <>
          <h2 ref={setupHeading} tabIndex={-1}>
            Set up Slack
          </h2>
          <p>
            Follow the steps in Slack. We only verify your connection after you
            submit both tokens.
          </p>
          <Button disabled={pending} onClick={() => visit(3)}>
            I already have both tokens
          </Button>
          <Checklist>
            <ChecklistStep
              title="Create your Slack app"
              current={currentStep === 1}
              complete={completed.includes(1)}
              open={openStep === 1}
              toggle={() =>
                openStep === 1 ? setOpenStep(undefined) : visit(1)
              }
              headingRef={openStep === 1 ? stepFocus : undefined}
            >
              <p>
                This internal app is for your account only. Don’t share it with
                coworkers. Your workspace admin may need to approve it. Choose
                “From an app manifest” in Slack and paste this manifest.
              </p>
              <SettingsActions>
                <Button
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
                </Button>
                <Button
                  disabled={pending}
                  onClick={() =>
                    void run('Copying manifest…', async (life) => {
                      await navigator.clipboard.writeText(
                        screen.setup.manifest,
                      );
                      if (!life.aborted) setMessage('Manifest copied.');
                    })
                  }
                >
                  Copy manifest
                </Button>
              </SettingsActions>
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
                <CodeExcerpt>{screen.setup.manifest}</CodeExcerpt>
              </details>
              {issueStep === 1 && issueMessage}
              <Button
                variant={
                  primaryEditor && openStep === 1 ? 'primary' : 'secondary'
                }
                disabled={pending}
                onClick={() => markDone(1)}
              >
                Mark app creation done
              </Button>
            </ChecklistStep>
            <ChecklistStep
              title="Install it and copy your user token"
              current={currentStep === 2}
              complete={completed.includes(2)}
              open={openStep === 2}
              toggle={() =>
                openStep === 2 ? setOpenStep(undefined) : visit(2)
              }
              headingRef={openStep === 2 ? stepFocus : undefined}
            >
              <p>
                Install the app in the intended workspace. In OAuth &amp;
                Permissions, copy the User OAuth Token, not a bot token.
              </p>
              {issueStep === 2 && issueMessage}
              <Button
                variant={
                  primaryEditor && openStep === 2 ? 'primary' : 'secondary'
                }
                disabled={pending}
                onClick={() => markDone(2)}
              >
                Mark installation done
              </Button>
            </ChecklistStep>
            <ChecklistStep
              title="Create the app-level token and enter both tokens"
              current={currentStep === 3}
              complete={false}
              open={openStep === 3}
              toggle={() =>
                openStep === 3 ? setOpenStep(undefined) : visit(3)
              }
              headingRef={openStep === 3 ? stepFocus : undefined}
            >
              <p>
                In Basic Information for the same app, create an app-level token
                with <code>connections:write</code>. This permission opens
                Slack’s Socket Mode connection.
              </p>
              <form onSubmit={submit} autoComplete="off">
                <fieldset disabled={pending || offline || (retryAt ?? 0) > now}>
                  <legend>Slack credentials</legend>
                  <SecretField
                    ref={user}
                    label="User OAuth Token"
                    maxLength={4096}
                    required
                    disabled={pending || offline}
                  />
                  <SecretField
                    ref={app}
                    label="App-level token"
                    maxLength={4096}
                    required
                    disabled={pending || offline}
                  />
                  <Button
                    type="submit"
                    variant={
                      primaryEditor && openStep === 3 ? 'primary' : 'secondary'
                    }
                  >
                    {uncertain.current || needsRetry
                      ? 'Retry check'
                      : 'Check and save'}
                  </Button>
                </fieldset>
              </form>
              {issueStep === 3 && issueMessage}
              {retryAt !== undefined && retryAt > now && (
                <p role="status">
                  Slack limited this check. Try again after {date(retryAt)}.
                </p>
              )}
            </ChecklistStep>
          </Checklist>
          <FieldNote feedback={progressNote} />
          {!inline && (
            <Button onClick={() => go({ kind: 'list' })} disabled={pending}>
              Back to Sources
            </Button>
          )}
        </>
      )}
      <Confirmation
        open={screen.kind === 'disconnect' || screen.kind === 'forget'}
        onOpenChange={(open) => {
          if (!open && !pending) go({ kind: 'list' });
        }}
        title={
          screen.kind === 'forget' ? 'Forget Slack setup?' : 'Disconnect Slack?'
        }
        description={
          screen.kind === 'forget'
            ? 'Remove the saved connection details? You can then set up another Slack account.'
            : 'Remove the saved Slack credentials from Accomplice? Your Slack app stays installed.'
        }
        confirmLabel={
          screen.kind === 'forget'
            ? 'Confirm forget setup'
            : 'Confirm disconnect'
        }
        disabled={pending || offline}
        restoreFocus={() => {
          if (!focusAvailable(confirmInvoker.current))
            focusAvailable(heading.current);
        }}
        confirm={() => {
          if (screen.kind === 'disconnect' || screen.kind === 'forget')
            change(screen.kind, screen.source);
        }}
      />
      <p role="status">{message}</p>
      <p role="status">{syncMessage}</p>
    </section>
  );
}
