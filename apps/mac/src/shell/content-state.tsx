import { useLayoutEffect, useState, type MouseEventHandler } from 'react';
import {
  CenterPane,
  PaneFrame,
  PreviewPane,
  Skeleton,
  StatePane,
} from '@accomplice/ui';
import type { ConnectionState } from '../connection/controller.js';
import type { ViewPresentation } from '../live/use-live-view.js';
import type { AiReadiness } from '../ai/readiness.js';
import type { ImportState } from './source-health.js';
import {
  approvalMessage,
  pausedTitle,
  preparationTitle,
} from '../settings/background-service.js';
import { shellActions } from './actions.js';

const messages = {
  connecting: 'Connecting to Accomplice…',
  'waiting-for-keychain': 'Waiting for Keychain access…',
  starting: 'Starting Accomplice…',
  ready: 'Accomplice is ready.',
  reconnecting: 'Reconnecting…',
  'not-installed': 'Accomplice service isn’t installed.',
  unavailable: 'Accomplice service is unavailable.',
  'maintenance-hold': pausedTitle,
  'preparation-required': preparationTitle,
  'approval-required': approvalMessage,
  removed: 'Background service removed',
  'removal-pending': 'Background service removal incomplete',
  'setup-pending': 'Background service setup incomplete',
};

/** What the app knows about why a view has nothing in it. */
export type EmptyContext = {
  /** The view's directory key and name, if it is in the directory. */
  key?: string | undefined;
  name?: string | undefined;
  /** Undefined while the first read is out, null if it could not be read. */
  importing: ImportState | null | undefined;
  ai: AiReadiness | null | undefined;
  /** The view had items earlier in this session. */
  cleared: boolean;
};

const nothingYet = {
  kind: 'empty',
  title: 'No items yet',
  detail: 'New items will appear here when they’re available.',
} as const;

/** To do comes from asks, which only AI finds, so it stays empty without it. */
export function emptyState(context: EmptyContext) {
  const todo = context.key === 'todo';
  // Saying "nothing yet" and correcting it a moment later reads as a glitch.
  if (context.importing === undefined || (todo && context.ai === undefined))
    return { ...nothingYet, pending: true } as const;
  const needsAi = todo && context.ai !== 'ready' && context.ai !== null;
  const [aiProblem, aiFix] =
    context.ai === 'unavailable'
      ? ['isn’t working right now', 'Check it']
      : context.ai === 'off'
        ? ['is off', 'Turn it on']
        : ['isn’t set up yet', 'Set it up'];
  if (context.importing === 'stopped')
    return {
      kind: 'empty',
      waiting: true,
      title: 'The Slack import isn’t finished',
      detail:
        'It stopped because Accomplice can’t reach Slack. Check it in Settings › Sources.' +
        (needsAi ? ` To do also needs AI, which ${aiProblem}.` : ''),
      ...(todo && { showAll: true }),
    } as const;
  if (context.importing === 'running')
    return {
      kind: 'empty',
      waiting: true,
      title: 'Still importing from Slack',
      detail: needsAi
        ? `Conversations imported so far are in All. To do also needs AI, which ${aiProblem}.`
        : todo
          ? 'Items that need you will appear here. Conversations imported so far are in All.'
          : 'Conversations will appear here as they arrive.',
      ...(todo && { showAll: true }),
    } as const;
  if (needsAi)
    return {
      kind: 'empty',
      waiting: true,
      title: 'To do needs AI',
      detail: `AI ${aiProblem}. ${aiFix} in Settings › AI. Until then, your conversations are in All.`,
      showAll: true,
    } as const;
  // All empties only when conversations go away, which nobody cleared.
  if (context.cleared && context.name && context.key !== 'all')
    return {
      kind: 'empty',
      title: `${context.name} is clear`,
      detail: 'New items will appear here when they arrive.',
    } as const;
  return nothingYet;
}

export function contentState(
  state: ConnectionState,
  view: ViewPresentation,
  empty?: EmptyContext,
) {
  if (
    state.replacement?.state === 'getting-ready' ||
    state.replacement?.state === 'saving-copy'
  )
    return {
      kind: 'replacement',
      status: 'loading',
      title: state.replacement.version
        ? `Updating to Accomplice ${state.replacement.version}`
        : 'Updating Accomplice',
      detail:
        state.replacement.state === 'saving-copy'
          ? 'Saving a copy of your data…'
          : 'Getting your data ready…',
    } as const;
  if (state.replacement?.state === 'wrong-copy')
    return {
      kind: 'replacement',
      status: 'wrong-copy',
      title: 'An older copy of Accomplice opened',
      detail:
        'The update is installed and your data is safe. Quit Accomplice, restart your Mac, then open it from Applications.',
    } as const;
  if (state.replacement?.state === 'pending') {
    const { approval, resume, command } = state.replacement;
    return {
      kind: 'update-start',
      title: approval
        ? 'Allow Accomplice in Login Items to finish.'
        : 'Accomplice hasn’t finished starting its background service.',
      detail: resume
        ? approval
          ? 'Return here after you allow it.'
          : 'Resume Update to continue.'
        : `${approval ? 'After you allow it, run' : 'Run'} ${command} in Terminal.`,
      action: approval ? 'approval' : resume ? 'resume' : null,
    } as const;
  }
  if (state.replacement?.state === 'retired')
    return {
      kind: 'update-start',
      title: state.replacement.restored
        ? 'Accomplice couldn’t start after restoring your data.'
        : 'Accomplice couldn’t start after updating.',
      detail: [
        state.replacement.restored &&
          'Use a fixed newer build with your saved copy.',
        state.replacement.restart &&
          'Restart your Mac before running this recovery command.',
        `Run ${state.replacement.command} in Terminal.`,
      ]
        .filter(Boolean)
        .join(' '),
      action: null,
    } as const;
  if (state.replacement?.state === 'migration-failed')
    return {
      kind: 'replacement',
      status: 'migration-failed',
      title: 'Accomplice couldn’t update your data',
      detail: state.replacement.backupVerified
        ? 'The copy saved before the update is safe. You can go back to the previous version and keep working.'
        : 'Check the saved copy before going back to the previous version.',
    } as const;
  if (state.phase === 'approval-required')
    return {
      kind: 'notice',
      title: approvalMessage,
      detail: 'After you allow it, Accomplice will connect automatically.',
      action: 'approval',
    } as const;
  if (state.phase === 'preparation-required')
    return {
      kind: 'notice',
      title: preparationTitle,
      detail:
        'Browse is unavailable until offline database preparation finishes.',
      action: 'background',
    } as const;
  if (
    state.phase === 'maintenance-hold' ||
    state.phase === 'removed' ||
    state.phase === 'removal-pending' ||
    state.phase === 'setup-pending'
  )
    return {
      kind: 'notice',
      title: messages[state.phase],
      detail:
        state.phase === 'maintenance-hold'
          ? 'Run tools/reingestion/installed.sh check in Terminal to see what to do next.'
          : 'Background work is off. Your data was kept.',
      action: state.phase === 'maintenance-hold' ? 'terminal' : 'background',
    } as const;
  if (state.failure === 'view')
    return {
      kind: 'error',
      serviceDown: false,
      title: 'Couldn’t load this view',
      detail:
        'Accomplice is reachable, but this view couldn’t load. No rows are shown.',
    } as const;
  if (state.phase === 'not-installed' || state.phase === 'unavailable')
    return {
      kind: 'error',
      serviceDown: true,
      title: messages[state.phase],
      detail:
        state.guidance ??
        'No items are shown while the service is unavailable.',
    } as const;
  if (state.healthy && view.status === 'catching-up')
    return { kind: 'loading', message: 'Still catching up…' } as const;
  if (state.phase !== 'ready' || !state.healthy || view.status === 'held')
    return {
      kind: 'loading',
      message: state.healthy ? 'Catching up…' : messages[state.phase],
    } as const;
  if (view.status === 'absent')
    return {
      kind: 'empty',
      title: 'No views available',
      detail:
        state.background && state.background !== 'development'
          ? 'There are no views to display yet.'
          : 'No scratch view is available from the service.',
    } as const;
  if (view.status === 'live' && view.projection.items.length === 0)
    return empty ? emptyState(empty) : nothingYet;
  return { kind: 'live', message: messages.ready } as const;
}

export function ContentFallback({
  state,
  stacked,
  previewWidth,
  previewHidden,
  retry,
  openBackground,
  openLoginItems,
  resumeUpdate,
  showAll,
  showInApplications,
}: {
  state: ReturnType<typeof contentState>;
  stacked: boolean;
  previewWidth: number;
  previewHidden: boolean;
  retry: MouseEventHandler<HTMLButtonElement>;
  openBackground?: () => void;
  openLoginItems?: () => void;
  resumeUpdate?: () => void;
  showAll?: () => void;
  showInApplications?: () => void;
}) {
  const [recoveryHelp, setRecoveryHelp] = useState(false);
  if (state.kind === 'update-start') {
    const action =
      state.action === 'approval' && openLoginItems
        ? { label: 'Open Login Items', onClick: openLoginItems }
        : state.action === 'resume' && resumeUpdate
          ? { label: shellActions.resumeUpdate.label, onClick: resumeUpdate }
          : undefined;
    return (
      <CenterPane>
        <StatePane
          kind="error"
          title={state.title}
          detail={state.detail}
          {...(action && { action })}
        />
      </CenterPane>
    );
  }
  if (state.kind === 'replacement') {
    const action =
      state.status === 'wrong-copy' && showInApplications
        ? { label: 'Show in Applications', onClick: showInApplications }
        : state.status === 'migration-failed'
          ? { label: 'How to go back', onClick: () => setRecoveryHelp(true) }
          : undefined;
    return (
      <CenterPane>
        <StatePane
          kind={state.status === 'loading' ? 'waiting' : 'error'}
          title={state.title}
          detail={
            recoveryHelp && state.status === 'migration-failed'
              ? 'Quit Accomplice and run tools/reingestion/installed.sh check in Terminal. It will tell you which recovery command to run.'
              : state.detail
          }
          {...(action && { action })}
        />
      </CenterPane>
    );
  }
  // This fallback stays outside the session-keyed list. Only ending the
  // loading interval unmounts the timer.
  if (state.kind === 'loading')
    return (
      <LoadingPanes
        stacked={stacked}
        previewWidth={previewWidth}
        previewHidden={previewHidden}
      />
    );
  if (state.kind === 'live' || ('pending' in state && state.pending))
    return null;
  const backgroundAction = openBackground && {
    label: 'Open Background Service Settings',
    onClick: openBackground,
  };
  const action =
    state.kind === 'error'
      ? { label: shellActions.retry.label, onClick: retry }
      : state.kind === 'notice' && state.action === 'approval' && openLoginItems
        ? { label: 'Open Login Items', onClick: openLoginItems }
        : state.kind === 'notice' && state.action !== 'terminal'
          ? backgroundAction
          : 'showAll' in state && showAll
            ? { label: 'Show all conversations', onClick: showAll }
            : undefined;
  const secondaryAction =
    (state.kind === 'error' && state.serviceDown) ||
    (state.kind === 'notice' && state.action === 'approval' && openLoginItems)
      ? backgroundAction
      : undefined;
  return (
    <CenterPane>
      <StatePane
        kind={
          'waiting' in state
            ? 'waiting'
            : state.kind === 'notice'
              ? 'empty'
              : state.kind
        }
        title={state.title}
        detail={state.detail}
        {...(action && { action })}
        {...(secondaryAction && { secondaryAction })}
      />
    </CenterPane>
  );
}

function LoadingPanes({
  stacked,
  previewWidth,
  previewHidden,
}: {
  stacked: boolean;
  previewWidth: number;
  previewHidden: boolean;
}) {
  const [show, setShow] = useState(false);
  useLayoutEffect(() => {
    const timer = setTimeout(() => setShow(true), 200);
    return () => clearTimeout(timer);
  }, []);
  if (!show) return null;
  return (
    <PaneFrame
      stacked={stacked}
      previewWidth={previewWidth}
      previewHidden={previewHidden}
      list={Array.from({ length: 5 }, (_, index) => (
        <Skeleton key={index} kind="row" decorative />
      ))}
      preview={
        <PreviewPane aria-hidden="true">
          <Skeleton kind="preview" decorative />
        </PreviewPane>
      }
    />
  );
}
