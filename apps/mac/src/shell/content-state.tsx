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
import { shellActions } from './actions.js';

const messages = {
  connecting: 'Connecting to Accomplice…',
  'waiting-for-keychain': 'Waiting for Keychain access…',
  starting: 'Starting Accomplice…',
  ready: 'Accomplice is ready.',
  reconnecting: 'Reconnecting…',
  'not-installed': 'Accomplice service isn’t installed.',
  unavailable: 'Accomplice service is unavailable.',
};

export function contentState(state: ConnectionState, view: ViewPresentation) {
  if (state.phase === 'not-installed' || state.phase === 'unavailable') {
    return state.failure === 'view'
      ? ({
          kind: 'error',
          serviceDown: false,
          title: 'Couldn’t load this view',
          detail:
            'Accomplice is reachable, but this view couldn’t load. No rows are shown.',
        } as const)
      : ({
          kind: 'error',
          serviceDown: true,
          title: messages[state.phase],
          detail:
            state.guidance ??
            'No items are shown while the service is unavailable.',
        } as const);
  }
  if (state.phase !== 'ready' || !state.healthy || view.status === 'held')
    return {
      kind: 'loading',
      message:
        state.phase === 'ready' ? messages.reconnecting : messages[state.phase],
    } as const;
  if (view.status === 'absent')
    return {
      kind: 'empty',
      title: 'No views available',
      detail: 'No scratch view is available from the service.',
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
}: {
  state: ReturnType<typeof contentState>;
  stacked: boolean;
  previewWidth: number;
  previewHidden: boolean;
  retry: MouseEventHandler<HTMLButtonElement>;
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
  return (
    <CenterPane>
      <StatePane
        kind={state.kind}
        title={state.title}
        detail={state.detail}
        {...(state.kind === 'error'
          ? { action: { label: shellActions.retry.label, onClick: retry } }
          : {})}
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
