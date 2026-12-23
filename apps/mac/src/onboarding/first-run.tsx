import { retryContentRead } from '../connection/async.js';
import {
  Button,
  SettingsActions,
  IconButton,
  Popover,
  RadioGroup,
  SettingsPage,
  ShellIndicator,
  Skeleton,
  StatePane,
  shellIcons,
  type SetupSectionState,
} from '@accomplice/ui';
import {
  onboardingStep,
  type Onboarding,
  type OnboardingAction,
  type OnboardingStep,
  type Source,
} from '@accomplice/contract';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { ApiError } from '@accomplice/sdk';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AiSettings } from '../ai/settings.js';
import type { Session } from '../live/use-live-view.js';
import {
  ImportantChannels,
  PeopleEditor,
  useProfileSuggestions,
  type EditorGate,
  type ProfileContext,
} from '../profile/editors.js';
import { sourceWarning } from '../shell/source-health.js';
import { Sources } from '../sources/sources.js';
import { TopicsSettings } from '../topics/settings.js';

export const stepTitles: Record<OnboardingStep, string> = {
  welcome: 'Welcome',
  'choose-source': 'Choose a source',
  'connect-slack': 'Connect Slack',
  'important-channels': 'Important channels',
  'ai-setup': 'Set up AI',
  manager: 'Manager',
  vips: 'VIPs',
  'owned-topics': 'Topics you own',
};

export function useOnboarding(
  cache: QueryClient,
  session: Session | undefined,
  healthy: boolean,
  revisit: boolean,
) {
  const query = useQuery(
    {
      queryKey: ['onboarding', session?.id],
      enabled: healthy && !!session,
      queryFn: ({ signal }) =>
        retryContentRead(
          signal,
          (signal) => session!.client.getOnboarding({ signal }),
          2,
        ),
      refetchInterval: ({ state }) =>
        revisit || state.data?.finishedAt == null ? 5000 : false,
      retry: false,
    },
    cache,
  );
  const [accepted, setAccepted] = useState<{
    sessionId: number;
    base: Onboarding | undefined;
    value: Onboarding;
  }>();
  // Give action results to navigation in the same render, without waiting
  // for the query observer's notification. Subsequent reads still own refresh.
  const current =
    accepted &&
    accepted.sessionId === session?.id &&
    accepted.base === query.data
      ? accepted.value
      : query.data;
  function accept(value: Onboarding) {
    if (!session) return;
    const queryKey = ['onboarding', session.id];
    void cache.cancelQueries({ queryKey });
    setAccepted({ sessionId: session.id, base: query.data, value });
    cache.setQueryData(queryKey, value);
  }
  return { ...query, data: current, accept };
}

export function FirstRunLoading({
  failed,
  retry,
}: {
  failed: boolean;
  retry(): void;
}) {
  return (
    <SettingsPage
      title="Get started"
      sections={[]}
      current=""
      select={() => {}}
      setup={{}}
      nativeDrag
    >
      {failed ? (
        <StatePane
          kind="error"
          title="Could not load first run"
          detail="Your saved progress is not shown until the service can confirm it."
          action={{ label: 'Retry', onClick: retry }}
        />
      ) : (
        <Skeleton kind="row" label="Loading first-run progress" />
      )}
    </SettingsPage>
  );
}

function OwnedTopics({ context }: { context: ProfileContext }) {
  const starters = useProfileSuggestions(context);
  return (
    <TopicsSettings
      client={context.session.client}
      setup
      report={context.report}
      starters={starters.isError ? [] : starters.data?.topicStarters}
    />
  );
}

export function FirstRun({
  session,
  cache,
  value,
  accept,
  refresh,
  revisit,
  leave,
  finish,
  openSlack,
  accessEpoch,
  importedCount,
  profileHeld,
  profileRetry,
  readFailed,
}: {
  session: Session;
  cache: QueryClient;
  value: Onboarding;
  accept(value: Onboarding): void;
  refresh(): void;
  revisit: boolean;
  leave(): void;
  finish(): void;
  openSlack(): Promise<void>;
  accessEpoch: number;
  profileHeld: boolean;
  profileRetry?: (() => void) | undefined;
  readFailed: boolean;
  importedCount?: number | undefined;
}) {
  const [section, setSection] = useState<OnboardingStep>(
    () => value.nextStep ?? 'owned-topics',
  );
  const [visitRevision, resetVisit] = useState(0);
  const [choice, setChoice] = useState(value.selectedSource === 'slack');
  const [ready, setReady] = useState(false);
  const [warningOpen, setWarningOpen] = useState(false);
  const warningNavigated = useRef(false);
  const [gate, setGate] = useState<EditorGate>();
  const currentGate = useRef<EditorGate>(undefined);
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const intent = useRef<{
    step: OnboardingStep;
    action: OnboardingAction;
    identity: string;
  }>(undefined);
  const [error, setError] = useState('');
  const [showPending, setShowPending] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const report = useCallback((next: EditorGate) => {
    currentGate.current = next;
    setGate(next);
  }, []);
  const reportBusy = useCallback(
    (pending: boolean) => {
      if (pending) report('pending');
      else if (currentGate.current === 'pending') report(undefined);
    },
    [report],
  );
  const reportFailure = useCallback(
    (failed: boolean) => report(failed ? 'failed' : undefined),
    [report],
  );
  useLayoutEffect(() => {
    heading.current?.focus();
  }, [section, visitRevision]);

  const sourceQuery = useQuery({
    queryKey: ['onboarding-sources', session.id],
    enabled: value.selectedSource === 'slack' && section !== 'connect-slack',
    queryFn: ({ signal }) => session.client.listSources({ signal }),
    refetchInterval: section === 'connect-slack' ? false : 5000,
    retry: false,
  });
  const [check, setCheck] = useState<{
    epoch: number;
    source?: Source | undefined;
  }>();
  const source =
    section === 'connect-slack' && check?.epoch === accessEpoch
      ? check.source
      : sourceQuery.isError
        ? undefined
        : sourceQuery.data?.sources[0];
  const record = useCallback(
    (next: Source | undefined) => {
      setCheck({ epoch: accessEpoch, source: next });
      if (next)
        cache.setQueryData(['onboarding-sources', session.id], {
          sources: [next],
        });
      void cache.invalidateQueries({ queryKey: ['onboarding', session.id] });
    },
    [accessEpoch, cache, session.id],
  );
  const languageReady = useCallback(
    (isReady: boolean) => {
      setReady(isReady);
      if (isReady)
        void cache.invalidateQueries({ queryKey: ['onboarding', session.id] });
    },
    [cache, session.id],
  );
  const context = {
    session,
    accessEpoch,
    report,
    held: profileHeld,
    accessRetry: profileRetry,
  };
  const current = value.steps.find(({ id }) => id === section)!;
  const pending = value.steps.filter(
    (row) =>
      row.applicable && row.status === 'pending' && row.id !== 'owned-topics',
  );
  function open(next: OnboardingStep) {
    if (writing.current || currentGate.current === 'pending') return;
    report(undefined);
    setError('');
    setShowPending(false);
    setReady(false);
    if (next === 'choose-source') setChoice(value.selectedSource === 'slack');
    if (next === section) resetVisit((n) => n + 1);
    setSection(next);
  }
  async function act(body: OnboardingAction) {
    if (
      writing.current ||
      currentGate.current === 'pending' ||
      (body.action !== 'skip' &&
        (currentGate.current === 'failed' || currentGate.current === 'draft'))
    )
      return;
    if (body.action === 'finish' && pending.length) {
      setShowPending(true);
      return;
    }
    let action = intent.current;
    if (
      action?.step !== section ||
      JSON.stringify(action.action) !== JSON.stringify(body)
    ) {
      action = { step: section, action: body, identity: crypto.randomUUID() };
      intent.current = action;
    }
    writing.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await session.client.actOnboardingStep({
        params: { step: section },
        body,
        identity: action.identity,
      });
      accept(result);
      intent.current = undefined;
      writing.current = false;
      if (body.action === 'finish') finish();
      else open(result.nextStep ?? 'owned-topics');
    } catch (problem) {
      if (problem instanceof ApiError && problem.code === 'setup_conflict') {
        intent.current = undefined;
        refresh();
        if (body.action === 'finish') setShowPending(true);
        else
          setError(
            'This step is not ready. Review the current state and try again.',
          );
      } else setError('Could not save this step. Try again.');
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  const steps = value.steps.filter(({ applicable }) => applicable);
  const nav: Record<string, SetupSectionState> = {};
  for (const row of steps)
    nav[stepTitles[row.id]] = {
      status: row.status,
      ...(row.id === 'connect-slack' || row.id === 'important-channels'
        ? { source: 'Slack' }
        : {}),
    };
  const warning = sourceWarning(source, Date.now());
  const guarded = gate === 'pending' || busy;
  const slackReady =
    source?.status === 'connected' && source.health.live.status === 'current';
  const showPrimary =
    (section !== 'connect-slack' && section !== 'ai-setup') ||
    current.status === 'completed' ||
    (section === 'connect-slack' ? slackReady : ready);
  const primary =
    section === 'welcome'
      ? 'Get started'
      : section === 'owned-topics'
        ? 'Finish'
        : 'Continue';
  const primaryAction: OnboardingAction =
    section === 'choose-source'
      ? { action: 'select-source', source: 'slack' }
      : section === 'owned-topics'
        ? { action: 'finish' }
        : { action: 'complete' };
  return (
    <SettingsPage
      title={'Get started › ' + stepTitles[section]}
      sections={Object.keys(nav)}
      current={stepTitles[section]}
      heading={heading}
      setup={nav}
      nativeDrag
      back={
        revisit
          ? () => {
              if (!guarded && currentGate.current !== 'pending') leave();
            }
          : undefined
      }
      select={(name) => {
        const next = onboardingStep.options.find(
          (id) => stepTitles[id] === name,
        );
        if (next && next !== section) open(next);
      }}
      actions={
        warning && (
          <ShellIndicator tone="warn">
            <Popover
              title="Slack source warning"
              description={warning.detail}
              open={warningOpen}
              onOpenChange={setWarningOpen}
              onCloseAutoFocus={(event) => {
                if (warningNavigated.current) {
                  event.preventDefault();
                  warningNavigated.current = false;
                }
              }}
              trigger={
                <IconButton
                  variant="ghost"
                  label="Source warning"
                  icon={shellIcons.sourceWarning}
                />
              }
            >
              <Button
                disabled={guarded}
                onClick={() => {
                  warningNavigated.current = true;
                  setWarningOpen(false);
                  open('connect-slack');
                }}
              >
                Go to Connect Slack
              </Button>
            </Popover>
          </ShellIndicator>
        )
      }
    >
      {section === 'welcome' && <h2>Welcome to Accomplice</h2>}
      {section === 'choose-source' && <h2>Choose a source</h2>}
      {section === 'important-channels' && (
        <>
          <h2>Which channels matter most?</h2>
          <p>Conversations in these channels get more weight.</p>
        </>
      )}
      {section === 'manager' && <h2>Who is your manager?</h2>}
      {section === 'vips' && <h2>Who are your VIPs?</h2>}
      {section === 'ai-setup' && <h2>Set up AI</h2>}
      {readFailed && (
        <StatePane
          kind="error"
          title="Could not refresh setup progress"
          detail="Your confirmed choices remain saved."
          action={{ label: 'Retry', onClick: refresh }}
        />
      )}
      {section === 'welcome' && (
        <p>Accomplice shows conversations that may need your attention.</p>
      )}
      {section === 'choose-source' && (
        <>
          <RadioGroup
            label="Source"
            value={choice ? 'slack' : ''}
            onValueChange={() => setChoice(true)}
            options={[{ value: 'slack', label: 'Slack' }]}
          />
          <p>Other sources: Coming later</p>
        </>
      )}
      {section === 'connect-slack' && (
        <>
          <Sources
            inline
            primaryEditor={!showPrimary}
            client={session.client}
            openSlack={openSlack}
            onSourceHealth={record}
            reportBusy={reportBusy}
            reportFailure={reportFailure}
          />
          {source?.status === 'connected' && importedCount !== undefined && (
            <p role="status">Recent conversations imported: {importedCount}.</p>
          )}
        </>
      )}
      {section === 'important-channels' &&
        (sourceQuery.isError ? (
          <StatePane
            kind="error"
            title="Could not check Slack"
            detail="Your saved choices are unchanged."
            action={{
              label: 'Retry',
              onClick: () => void sourceQuery.refetch(),
            }}
          />
        ) : !sourceQuery.data ? (
          <Skeleton kind="row" label="Loading Slack connection" />
        ) : (
          <ImportantChannels
            {...context}
            source={source}
            openSlack={() => open('connect-slack')}
          />
        ))}
      {section === 'ai-setup' && (
        <>
          <p>
            Summaries, asks, and model rules wait for AI. Slack, views, and
            formal rules still work. Embeddings aren’t required to continue.
          </p>
          <AiSettings
            cache={cache}
            session={session}
            healthy
            setupOnly
            primaryEditor={!showPrimary}
            reportReady={languageReady}
            reportBusy={reportBusy}
            reportFailure={reportFailure}
          />
        </>
      )}
      {section === 'manager' && <PeopleEditor {...context} kind="manager" />}
      {section === 'vips' && <PeopleEditor {...context} kind="vip" />}
      {section === 'owned-topics' && (
        <OwnedTopics key={visitRevision} context={context} />
      )}
      {gate === 'draft' && (
        <p role="status">Create or discard the topic draft before finishing.</p>
      )}
      {gate === 'failed' && (
        <p role="status">
          Retry or discard the attempted edit before continuing.
        </p>
      )}
      {error && <p role="status">{error}</p>}
      {showPending && pending.length > 0 && (
        <div>
          <p role="status">
            Still to do: {pending.map(({ id }) => stepTitles[id]).join(', ')}.
          </p>
          <Button variant="ghost" onClick={() => open(pending[0]!.id)}>
            Go to {stepTitles[pending[0]!.id]}
          </Button>
        </div>
      )}
      <SettingsActions pinned>
        {showPrimary && (
          <Button
            variant="primary"
            busy={busy}
            disabled={
              gate !== undefined || (section === 'choose-source' && !choice)
            }
            onClick={() => void act(primaryAction)}
          >
            {primary}
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={guarded}
          onClick={() => void act({ action: 'skip' })}
        >
          Skip
        </Button>
      </SettingsActions>
    </SettingsPage>
  );
}
