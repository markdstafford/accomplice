import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { shortcutAction, type ShortcutOverrides } from '@accomplice/contract';
import { ApiError, itemReadIsCurrent } from '@accomplice/sdk';
import {
  ActionFailure,
  Button,
  CenterPane,
  Icon,
  viewIcons,
  Keys,
  TriageActions,
  TriageCompletion,
  TriagePanel,
  type RowMotionPlayback,
  type Notice,
} from '@accomplice/ui';
import { interactiveOverlay, type Commands } from '../keyboard/dispatch.js';
import { controlHint, hintFor } from '../keyboard/hints.js';
import { focusAvailable } from '../shell/focus.js';
import { useItemActions } from './item-actions.js';
import type { TimelineEnvironment } from './conversation-timeline.js';
import type { AttentionActions } from './attention-actions.js';
import { itemKey } from './reducer.js';
import {
  reconcileDecision,
  currentItem,
  moveQueue,
  projectedTitles,
  rememberTitles,
  tallyQueue,
  withdrawFromQueue,
  type TriageQueue,
} from './triage-session.js';
import type {
  ReadPreviewAccess,
  Session,
  ViewPresentation,
} from './use-live-view.js';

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
  /** Content notices the captured titles already reflect. */
  purges: { global: number; items: ReadonlyMap<string, number> };
  sessionId: number;
};
export function TriageMode({
  entry,
  notice,
  view,
  session,
  access,
  motion,
  shortcuts,
  commands,
  exit,
  openSource,
  openMarkdownLink,
  timeline,
  readPreviewAccess,
  attention,
  onCompletion,
}: {
  entry: TriageEntry;
  notice?: Notice | undefined;
  view: ViewPresentation;
  session: Session;
  access: ReadonlyMap<string, number>;
  motion: RowMotionPlayback;
  shortcuts: ShortcutOverrides;
  commands: RefObject<Commands>;
  exit: () => void;
  openSource: ((url: string) => Promise<void>) | undefined;
  openMarkdownLink?: ((url: string) => Promise<void>) | undefined;
  timeline: TimelineEnvironment;
  readPreviewAccess?: ReadPreviewAccess | undefined;
  attention: AttentionActions | undefined;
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
  // A visit lasts while the same item stays current. A reload doesn't end it, so the
  // dwell records one open however often the view reloads.
  const [visit, setVisit] = useState({ key, number: 0 });
  if (visit.key !== key) setVisit({ key, number: visit.number + 1 });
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
  const panel = useRef<HTMLElement>(null);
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
      const titles = new Map<string, string>();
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
          const access = readPreviewAccess?.(k);
          const barrier = Math.max(
            view.previewContentAt ?? -1,
            view.previewPurges?.get(k) ?? -1,
            view.projection.invalidations?.get(k) ?? -1,
            view.withdrawnAt.get(k) ?? -1,
            access?.invalidatedAt ?? -1,
          );
          if (
            itemKey(preview.itemRef) !== k ||
            !view.marker ||
            view.previewHeld ||
            (readPreviewAccess && !access) ||
            !itemReadIsCurrent(
              preview.marker,
              view.marker,
              barrier < 0 ? undefined : barrier,
            )
          )
            throw new Error('Preview was not verified');
          titles.set(k, preview.title);
        } catch (error) {
          if (!(error instanceof ApiError) || error.code !== 'not_found')
            throw error;
          if (current())
            setQueue((prev) => withdrawFromQueue(prev, new Set([k])));
        }
      }
      if (!current()) return;
      setQueue((prev) => rememberTitles(prev, titles));
      setVerified(generation!);
    }
    void reconcile().catch(() => {
      if (current()) setFailure(true);
    });
    return () => controller.abort();
  }, [entry.viewId, generation, readPreviewAccess, retry, session, verified]);

  const row = ref && { itemRef: ref, fields: {} };
  const actions = useItemActions({
    live: ready ? live : undefined,
    session,
    controller: attention,
    row,
    notice,
    shown: ready,
    shortcuts,
    openSource,
    openMarkdownLink,
    timeline,
    readPreviewAccess,
    onPreviewFocusFallback: () => {
      focusAvailable(panel.current);
    },
    interaction,
    selectionRevision: interaction,
    dwellIntent: visit.number,
    requireDwellIntent: true,
    previousOrder: { current: [] },
    visibleSlots: empty,
    onResult: ({ result, navigate }) => {
      if (mounted.current)
        setQueue((prev) => reconcileDecision(prev, result, navigate));
    },
    triage: {
      unavailable: (ref) => {
        if (mounted.current)
          setQueue((prev) => withdrawFromQueue(prev, new Set([itemKey(ref)])));
      },
    },
  });
  const displayedRows = ready ? live.projection.items : undefined;
  const lastProjected = useRef(entry.initial.titles);
  const purges = useRef({
    global: entry.purges.global,
    items: new Map(entry.purges.items),
  });
  const globalPurge = live?.previewResetAt ?? -1;
  const titlePurged = (key: string) =>
    globalPurge > purges.current.global ||
    (live?.previewPurges?.get(key) ?? -1) >
      (purges.current.items.get(key) ?? -1);
  useLayoutEffect(() => {
    const removed = queue.refs.map(itemKey).filter(titlePurged);
    if (globalPurge > purges.current.global)
      purges.current.global = globalPurge;
    for (const [key, position] of live?.previewPurges ?? [])
      if (position > (purges.current.items.get(key) ?? -1))
        purges.current.items.set(key, position);
    const next = displayedRows && projectedTitles(displayedRows);
    const changed = new Map<string, string>();
    if (next) {
      const denied = new Set(removed);
      for (const [key, title] of next)
        if (!denied.has(key) && title !== lastProjected.current.get(key))
          changed.set(key, title);
      lastProjected.current = next;
    }
    // Only changed row titles supersede a preview title. Leaving the view
    // does not erase a title, and new matches do not join the captured queue.
    if (changed.size || removed.length) {
      setQueue((prev) => {
        if (!removed.length) return rememberTitles(prev, changed);
        const titles = new Map(prev.titles);
        for (const key of removed) titles.delete(key);
        return rememberTitles({ ...prev, titles }, changed);
      });
    }
  }, [displayedRows, globalPurge, live?.previewPurges, queue.refs]);
  const preview = actions.admittedPreview;
  useLayoutEffect(() => {
    if (preview)
      setQueue((prev) =>
        rememberTitles(
          prev,
          new Map([[itemKey(preview.itemRef), preview.title]]),
        ),
      );
  }, [preview]);

  const complete = ready && !ref;
  const showItem = ready && !!ref;
  useLayoutEffect(() => {
    if (showItem) focusAvailable(panel.current);
  }, [showItem]);
  useLayoutEffect(() => {
    // The source button unmounts between messages, unlike the action bar.
    if (showItem && document.activeElement === document.body)
      focusAvailable(panel.current);
  }, [showItem, key]);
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
      undo: {
        available: () => ready && actions.canUndo,
        run: actions.keyboard.undo,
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
      <>
        <TriageCompletion
          name={entry.name}
          {...tallyQueue(queue)}
          back={exit}
          button={back}
        />
        {actions.failure?.content}
        {actions.toast}
      </>
    );
  return (
    <TriagePanel
      ref={panel}
      entries={queue.refs.map((candidate) => {
        const candidateKey = itemKey(candidate);
        return {
          key: candidateKey,
          outcome: queue.outcomes.get(candidateKey),
          title: titlePurged(candidateKey)
            ? undefined
            : queue.titles.get(candidateKey),
        };
      })}
      cursor={queue.cursor}
      playback={motion}
      actions={
        <TriageActions>
          {(['done', 'mute'] as const).map((id) => (
            <Button
              key={id}
              aria-label={shortcutAction(id).label}
              aria-pressed={actions.pressed === id}
              {...(controlHint(shortcuts, id).shortcut
                ? { 'aria-keyshortcuts': controlHint(shortcuts, id).shortcut }
                : {})}
              variant={id === 'done' ? 'primary' : 'secondary'}
              disabled={!actions.canChoose}
              onClick={actions.buttons[id]}
            >
              <Icon icon={viewIcons[id]} />
              {shortcutAction(id).label} <Keys hint={hintFor(shortcuts, id)} />
            </Button>
          ))}
        </TriageActions>
      }
    >
      {actions.previewNode ?? <p role="status">Loading preview…</p>}
      {actions.failure?.content}
      {actions.toast}
    </TriagePanel>
  );
}
