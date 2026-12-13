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

export function contentState(state: ConnectionState, view: ViewPresentation) {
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
      detail: 'Background work is off. Your data was kept.',
      action: 'background',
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
    return {
      kind: 'empty',
      title: 'No items yet',
      detail: 'New items will appear here when they’re available.',
    } as const;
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
}: {
  state: ReturnType<typeof contentState>;
  stacked: boolean;
  previewWidth: number;
  previewHidden: boolean;
  retry: MouseEventHandler<HTMLButtonElement>;
  openBackground?: () => void;
  openLoginItems?: () => void;
}) {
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
  if (state.kind === 'live') return null;
  const backgroundAction = openBackground && {
    label: 'Open Background Service Settings',
    onClick: openBackground,
  };
  const action =
    state.kind === 'error'
      ? { label: shellActions.retry.label, onClick: retry }
      : state.kind === 'notice' && state.action === 'approval' && openLoginItems
        ? { label: 'Open Login Items', onClick: openLoginItems }
        : state.kind === 'notice'
          ? backgroundAction
          : undefined;
  const secondaryAction =
    (state.kind === 'error' && state.serviceDown) ||
    (state.kind === 'notice' && state.action === 'approval' && openLoginItems)
      ? backgroundAction
      : undefined;
  return (
    <CenterPane>
      <StatePane
        kind={state.kind === 'notice' ? 'empty' : state.kind}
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
