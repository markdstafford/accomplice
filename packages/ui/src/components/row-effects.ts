import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { RowMotionPlayback } from './motion-controls.tsx';
import { rowMotionTracks } from './row-motion.ts';

interface RowCommit {
  identity: string;
  generation: number;
  update: boolean;
  rows: readonly { key: string; rank: number | undefined }[];
  feedbackSlots?: number;
  transitions?:
    | readonly {
        kind: 'merge' | 'split';
        key: string;
        related: readonly string[];
      }[]
    | undefined;
  withdrawals?: ReadonlyMap<string, number>;
}
interface Slot {
  index: number;
  rank: number | undefined;
  x: number;
  y: number;
  width: number;
  height: number;
}
interface Running {
  animation: Animation;
  node: HTMLElement;
  kind: 'foreground' | 'silhouette' | 'tint' | 'displaced';
  oldIndex: number;
}

function dispose(track: Running) {
  if (track.kind === 'foreground' || track.kind === 'displaced') {
    delete track.node.dataset.rowMotion;
    // eslint-disable-next-line accomplice-style/no-one-off -- Remove the transient index derived from committed row order.
    track.node.style.removeProperty('z-index');
  } else {
    if (track.kind === 'tint' && track.node.parentElement)
      delete track.node.parentElement.dataset.rowMotion;
    track.node.remove();
  }
}

function clear(effects: Map<string, Running[]>, key?: string) {
  for (const [id, tracks] of effects) {
    if (key !== undefined && id !== key) continue;
    effects.delete(id);
    for (const track of tracks) {
      track.animation.cancel();
      dispose(track);
    }
  }
}

function position(node: HTMLElement, { x, y, width, height }: Slot) {
  // eslint-disable-next-line accomplice-style/no-one-off -- A content-free silhouette uses the measured slot in the scroller.
  Object.assign(node.style, {
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`,
  });
}

function restack(effects: Map<string, Running[]>, slots: Map<string, Slot>) {
  let lastSilhouette = 0;
  for (const tracks of effects.values())
    for (const track of tracks)
      if (track.kind === 'silhouette')
        lastSilhouette = Math.max(lastSilhouette, track.oldIndex + 1);

  for (const [key, tracks] of effects)
    for (const track of tracks) {
      const slot = slots.get(key);
      const index =
        track.kind === 'foreground' && slot
          ? lastSilhouette + 1 + slot.index
          : track.kind === 'silhouette'
            ? track.oldIndex + 1
            : undefined;
      if (index !== undefined) {
        // eslint-disable-next-line accomplice-style/no-one-off -- Stacking follows measured list order, not static style values.
        track.node.style.zIndex = String(index);
      }
    }
}

// React has committed the new slot, but the old transform is still active.
// Its translation is relative to the slot, so add it to the *previous* slot
// to recover the last visual center before canceling the old track.
function currentTranslation(node: HTMLElement) {
  const transform = getComputedStyle(node).transform;
  if (!transform || transform === 'none') return undefined;
  const { m41: x, m42: y } = new DOMMatrixReadOnly(transform);
  return { x, y };
}

/** Animate committed geometry; never retain row DOM or contents for a departure. */
export function useRowEffects({
  commit,
  playback,
  list,
  layer,
  layout,
  preferenceKey,
}: {
  commit: RowCommit | undefined;
  playback: RowMotionPlayback;
  list: RefObject<HTMLDivElement | null>;
  layer: RefObject<HTMLDivElement | null>;
  layout: string;
  preferenceKey?: string;
}) {
  const effects = useRef(new Map<string, Running[]>());
  const last = useRef<{
    commit: RowCommit;
    slots: Map<string, Slot>;
    playbackKey: string;
    layout: string;
    parent: HTMLElement;
  }>(undefined);
  const style = playback.style;
  const speed = playback.style === 'calm' ? undefined : playback.speed;

  useLayoutEffect(() => {
    const running = effects.current;
    return () => {
      clear(running);
      last.current = undefined;
    };
  }, []);

  useLayoutEffect(() => {
    const running = effects.current;
    const parent = list.current;
    const overlay = layer.current;
    const prior = last.current;
    if (!commit || !parent || !overlay) {
      clear(running);
      last.current = undefined;
      return;
    }

    const nodes = new Map(
      Array.from(
        parent.querySelectorAll<HTMLElement>(
          ':scope > [data-row-key], :scope > .ac-ui-row-group > [data-row-key]',
        ),
        (node) => [node.dataset.rowKey!, node],
      ),
    );
    const slots = new Map<string, Slot>();
    commit.rows.forEach(({ key, rank }, index) => {
      const node = nodes.get(key);
      if (node)
        slots.set(key, {
          index,
          rank,
          x: node.offsetLeft,
          y: node.offsetTop,
          width: node.offsetWidth,
          height: node.offsetHeight,
        });
    });

    const playbackKey = JSON.stringify([style, speed, preferenceKey]);
    last.current = { commit, slots, playbackKey, layout, parent };
    if (
      !prior ||
      prior.parent !== parent ||
      prior.layout !== layout ||
      prior.playbackKey !== playbackKey ||
      prior.commit.identity !== commit.identity ||
      prior.commit.generation !== commit.generation
    ) {
      clear(running);
      return;
    }
    if (prior.commit === commit) return;

    const purged = new Set<string>();
    for (const [key, position] of commit.withdrawals ?? []) {
      if (prior.commit.withdrawals?.get(key) === position) continue;
      clear(running, key);
      // A withdrawal can be followed by a new, authorized arrival in the same render.
      if (!slots.has(key) || prior.slots.has(key)) purged.add(key);
    }
    const closingFeedback =
      purged.size === 0 &&
      (commit.feedbackSlots ?? 0) < (prior.commit.feedbackSlots ?? 0);
    if (!commit.update && !purged.size && !closingFeedback) {
      clear(running);
      return;
    }
    const previousOrder = new Map<string, number>();
    for (const key of prior.slots.keys())
      if (!purged.has(key)) previousOrder.set(key, previousOrder.size);

    let easeUiOut: string | undefined;
    const effective: RowMotionPlayback =
      style === 'calm' || speed === undefined
        ? { style: 'calm' }
        : { style, speed };

    for (const key of new Set([...prior.slots.keys(), ...slots.keys()])) {
      if (purged.has(key)) continue;
      const before = prior.slots.get(key);
      const after = slots.get(key);
      const moved =
        before &&
        after &&
        (previousOrder.get(key) !== after.index ||
          (closingFeedback && before.y !== after.y));
      const change = !before
        ? 'enter'
        : !after
          ? 'leave'
          : moved
            ? 'move'
            : undefined;
      if (!change) {
        if (
          purged.size &&
          before &&
          after &&
          (before.x !== after.x || before.y !== after.y)
        )
          clear(running, key);
        continue;
      }
      const row = nodes.get(key);
      const inFlight =
        change === 'move' &&
        (style === 'slide' || style === 'lift') &&
        row &&
        running.get(key)?.some((track) => track.node === row)
          ? currentTranslation(row)
          : undefined;
      clear(running, key);
      if (!commit.update && !closingFeedback) continue;

      const transition = commit.transitions?.find((t) =>
        t.related.includes(key),
      );
      const origin =
        transition?.kind === 'split'
          ? prior.slots.get(transition.key)
          : undefined;
      const destination =
        transition?.kind === 'merge' ? slots.get(transition.key) : undefined;
      const changed = !before || !after || before.rank !== after.rank;
      const tracks: Running[] = [];
      for (const track of rowMotionTracks(
        effective,
        change,
        changed,
        (before?.x ?? origin?.x ?? 0) -
          (after?.x ?? destination?.x ?? 0) +
          (inFlight?.x ?? 0),
        (before?.y ?? origin?.y ?? 0) -
          (after?.y ?? destination?.y ?? 0) +
          (inFlight?.y ?? 0),
      )) {
        const kind =
          track.target === 'row'
            ? changed
              ? 'foreground'
              : 'displaced'
            : track.target === 'before'
              ? 'silhouette'
              : 'tint';
        const node =
          track.target === 'row' ? row : document.createElement('div');
        if (!node?.animate) continue;
        if (track.target === 'before' && before) {
          node.className = 'ac-ui-row-silhouette';
          node.setAttribute('aria-hidden', 'true');
          position(node, before);
          overlay.append(node);
        } else if (track.target === 'tint' && row) {
          node.className = 'ac-ui-row-tint';
          node.setAttribute('aria-hidden', 'true');
          row.dataset.rowMotion = 'tint';
          row.prepend(node);
        } else if (track.target === 'row') {
          node.dataset.rowMotion = kind;
        } else continue;

        const animation = node.animate(track.frames, {
          duration: track.duration,
          easing:
            track.easing === '--ease-ui-out'
              ? (easeUiOut ??=
                  getComputedStyle(parent)
                    .getPropertyValue(track.easing)
                    .trim() || 'ease-out')
              : track.easing,
        });
        const entry: Running = {
          animation,
          node,
          kind,
          oldIndex: before?.index ?? 0,
        };
        tracks.push(entry);
        const cleanup = () => {
          if (running.get(key) !== tracks) return;
          dispose(entry);
          tracks.splice(tracks.indexOf(entry), 1);
          if (tracks.length === 0) running.delete(key);
        };
        void animation.finished.then(cleanup, cleanup);
      }
      if (tracks.length) running.set(key, tracks);
    }
    restack(running, slots);
  }, [commit, style, speed, preferenceKey, list, layer, layout]);
}
