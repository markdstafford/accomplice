import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  shortcutAction,
  type ItemRef,
  type ShortcutOverrides,
} from '@accomplice/contract';
import { ApiError, itemReadIsCurrent } from '@accomplice/sdk';
import {
  ActionFailure,
  Button,
  CenterPane,
  Keys,
  TriageActions,
  TriageCompletion,
  TriagePanel,
  type RowMotionPlayback,
} from '@accomplice/ui';
import { interactiveOverlay, type Commands } from '../keyboard/dispatch.js';
import { controlHint, hintFor } from '../keyboard/hints.js';
import { focusAvailable } from '../shell/focus.js';
import { useItemActions } from './item-actions.js';
import { itemKey } from './reducer.js';
import {
  confirmDecision,
  currentItem,
  moveQueue,
  tallyQueue,
  withdrawFromQueue,
  type TriageQueue,
} from './triage-session.js';
import type { Session, ViewPresentation } from './use-live-view.js';

const fixed = (
  id: 'dismiss' | 'activate' | 'nextItem' | 'previousItem',
  key: string,
) => shortcutAction(id).fixed?.some((candidate) => candidate === key);
const empty = () => [];

export type TriageEntry = {
  initial: TriageQueue;
  viewId: string;
  name: string;
  generation: number;
  baseline: ReadonlyMap<string, number>;
  sessionId: number;
};
export function TriageMode({
  entry,
  view,
  session,
  access,
  motion,
  shortcuts,
  commands,
  exit,
  openSource,
  supersede,
  onCompletion,
}: {
  entry: TriageEntry;
  view: ViewPresentation;
  session: Session;
  access: ReadonlyMap<string, number>;
  motion: RowMotionPlayback;
  shortcuts: ShortcutOverrides;
  commands: RefObject<Commands>;
  exit: () => void;
  openSource: ((url: string) => Promise<void>) | undefined;
  supersede: (ref: ItemRef, submitted: number) => void;
  onCompletion: (complete: boolean) => void;
}) {
  const [stored, setQueue] = useState(entry.initial);
  // The access ledger survives SDK snapshot replacement. Never resurrect a ref
  // even if it becomes readable again before the session ends.
  const withdrawn = new Set(
    [...access]
      .filter(([key, position]) => position > (entry.baseline.get(key) ?? -1))
      .map(([key]) => key),
  );
  const queue = withdrawFromQueue(stored, withdrawn);
  const ref = currentItem(queue);
  const key = ref && itemKey(ref);
  const interaction = useRef(0);
  const [verified, setVerified] = useState(entry.generation);
  const [failure, setFailure] = useState(false);
  const [retry, setRetry] = useState(0);
  const live =
    view.status === 'live' && view.viewId === entry.viewId ? view : undefined;
  const latest = useRef({ live, queue });
  latest.current = { live, queue };
  const ready = !!live && live.generation === verified;
  const mounted = useRef(false);
  const back = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (queue !== stored) {
      if (key !== (currentItem(stored) && itemKey(currentItem(stored)!)))
        interaction.current++;
      setQueue((current) => withdrawFromQueue(current, withdrawn));
    }
  }, [queue, stored, key]);

  const generation = live?.generation;
  useEffect(() => {
    if (generation === undefined || generation === verified) return;
    const controller = new AbortController();
    const current = () =>
      !controller.signal.aborted &&
      latest.current.live?.generation === generation;
    setFailure(false);
    async function reconcile() {
      for (const candidate of latest.current.queue.refs) {
        if (!current()) return;
        const k = itemKey(candidate);
        if (
          latest.current.live?.projection.items.some(
            ({ itemRef }) => itemKey(itemRef) === k,
          )
        )
          continue;
        try {
          const preview = await session.client.getItemPreview({
            params: { id: candidate.id },
            query: { view: entry.viewId },
            signal: controller.signal,
          });
          if (!current()) return;
          const view = latest.current.live!;
          if (
            itemKey(preview.itemRef) !== k ||
            !view.marker ||
            !itemReadIsCurrent(
              preview.marker,
              view.marker,
              view.projection.invalidations?.get(k) ?? view.withdrawnAt.get(k),
            )
          )
            throw new Error('Preview was not verified');
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'not_found')
            throw error;
          if (current())
            setQueue((prev) => withdrawFromQueue(prev, new Set([k])));
        }
      }
      if (!current()) return;
      setVerified(generation!);
    }
    void reconcile().catch(() => {
      if (current()) setFailure(true);
    });
    return () => controller.abort();
  }, [entry.viewId, generation, retry, session, verified]);

  const row = ref && { itemRef: ref, fields: {} };
  const actions = useItemActions({
    live: ready ? live : undefined,
    session,
    row,
    shown: ready,
    shortcuts,
    openSource,
    interaction,
    previousOrder: { current: [] },
    visibleSlots: empty,
    advance: () => {},
    restore: () => {},
    refresh: () => {},
    triage: {
      supersede,
      confirmed: (ref, choice, advance) => {
        if (!mounted.current) return;
        setQueue((prev) => confirmDecision(prev, ref, choice, advance));
      },
      unavailable: (ref) => {
        if (mounted.current)
          setQueue((prev) => withdrawFromQueue(prev, new Set([itemKey(ref)])));
      },
    },
  });
  const complete = ready && !ref;
  useLayoutEffect(() => onCompletion(complete), [complete, onCompletion]);
  function move(delta: -1 | 1) {
    if (!ready || !ref || (delta < 0 && queue.cursor === 0)) return;
    interaction.current++;
    setQueue((current) => moveQueue(current, delta));
  }
  useLayoutEffect(() => {
    commands.current = {
      nextItem: {
        available: () => ready && !!ref,
        run: () => move(1),
        repeats: true,
      },
      previousItem: {
        available: () => ready && !!ref && queue.cursor > 0,
        run: () => move(-1),
        repeats: true,
      },
      done: {
        available: () => ready && actions.canChoose,
        run: actions.keyboard.done,
      },
      mute: {
        available: () => ready && actions.canChoose,
        run: actions.keyboard.mute,
      },
      openInSource: {
        available: () => ready && actions.canOpenSource,
        run: actions.keyboard.openInSource,
      },
    };
    return () => {
      commands.current = {};
    };
  });
  useLayoutEffect(() => {
    if (complete) focusAvailable(back.current);
  }, [complete]);

  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        interactiveOverlay() ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      if (
        fixed('dismiss', event.key) ||
        (complete && fixed('activate', event.key))
      ) {
        event.preventDefault();
        exit();
      } else if (
        fixed('nextItem', event.key) ||
        fixed('previousItem', event.key)
      ) {
        if (ready && ref) {
          event.preventDefault();
          move(fixed('nextItem', event.key) ? 1 : -1);
        }
      }
    }
    // Capture fixed keys before Radix tooltips can consume Escape; interactive
    // overlays keep their normal local dismissal and activation.
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  });

  if (!ready)
    return (
      <CenterPane>
        {failure ? (
          <ActionFailure
            action="check access to triage items"
            retry={() => setRetry((n) => n + 1)}
          />
        ) : (
          <p role="status">Checking access to triage items…</p>
        )}
      </CenterPane>
    );
  if (complete)
    return (
      <TriageCompletion
        name={entry.name}
        {...tallyQueue(queue)}
        back={exit}
        button={back}
      />
    );
  const titles = new Map(
    live.projection.items.map((row) => [
      itemKey(row.itemRef),
      row.fields.title,
    ]),
  );
  return (
    <TriagePanel
      entries={queue.refs.map((candidate) => {
        const candidateKey = itemKey(candidate);
        const title =
          candidateKey === key
            ? (actions.preview?.title ?? titles.get(candidateKey))
            : titles.get(candidateKey);
        return {
          key: candidateKey,
          outcome: queue.outcomes.get(candidateKey),
          title: typeof title === 'string' ? title : undefined,
        };
      })}
      cursor={queue.cursor}
      playback={motion}
      actions={
        <TriageActions>
          {(['done', 'mute', 'openInSource'] as const).map((id) => (
            <Button
              key={id}
              aria-label={shortcutAction(id).label}
              {...(controlHint(shortcuts, id).shortcut
                ? { 'aria-keyshortcuts': controlHint(shortcuts, id).shortcut }
                : {})}
              variant={id === 'done' ? 'primary' : 'secondary'}
              disabled={
                id === 'openInSource'
                  ? !actions.canOpenSource
                  : !actions.canChoose
              }
              onClick={actions.buttons[id]}
            >
              {shortcutAction(id).label} <Keys hint={hintFor(shortcuts, id)} />
            </Button>
          ))}
        </TriageActions>
      }
    >
      {actions.previewNode ?? <p role="status">Loading preview…</p>}
      {actions.failure?.content}
    </TriagePanel>
  );
}
