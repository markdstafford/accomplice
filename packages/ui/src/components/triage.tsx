import { Check, BellOff } from 'lucide-react';
import {
  useId,
  useState,
  useLayoutEffect,
  useRef,
  type Ref,
  type ReactNode,
} from 'react';
import { Button } from './buttons.tsx';
import { Tag } from './display.tsx';
import { Icon } from './keys.tsx';
import { NoticeSlot, Tooltip } from './overlays.tsx';
import type { RowMotionPlayback } from './motion-controls.tsx';
import { rowMotionEasing, rowMotionTracks } from './row-motion.ts';

export function TriageViewTag({ children }: { children: ReactNode }) {
  return (
    <span className="ac-ui-triage-tag">
      <Tag>{children}</Tag>
    </span>
  );
}

export function RowGroup({
  label,
  count,
  children,
}: {
  label: string;
  count: number;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="ac-ui-row-group" role="group" aria-labelledby={id}>
      {/* Use the visible label as the group name, not a separate accessible child. */}
      <div className="ac-ui-group-heading" id={id} aria-hidden="true">
        {label} <span>{count}</span>
      </div>
      {children}
    </div>
  );
}
export type RailItem = {
  key: string;
  outcome?: 'done' | 'mute' | undefined;
  title?: string | undefined;
};

export function TriagePanel({
  entries,
  place,
  cursor,
  playback,
  children,
  actions,
  ref,
  label = 'Triage item',
  messagesLabel = 'Conversation messages',
}: {
  place: ReactNode;
  entries: readonly RailItem[];
  cursor: number;
  playback: RowMotionPlayback;
  children: ReactNode;
  actions: ReactNode;
  ref?: Ref<HTMLElement>;
  label?: string;
  messagesLabel?: string;
}) {
  const [capacity, setCapacity] = useState(9);
  const start = Math.max(
    0,
    Math.min(cursor - Math.floor(capacity / 2), entries.length - capacity),
  );
  const end = Math.min(start + capacity, entries.length);
  const itemKey = entries[cursor]?.key;
  const previous = useRef({
    start,
    end,
    cursor,
    itemKey,
    total: entries.length,
  });
  const rail = useRef<HTMLOListElement>(null);
  const item = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const list = rail.current;
    const viewport = list?.parentElement;
    const circle = list?.firstElementChild;
    if (!viewport || !circle || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const gap = parseFloat(getComputedStyle(list).rowGap);
      const step = circle.getBoundingClientRect().height + gap;
      if (step > 0)
        setCapacity(Math.max(1, Math.floor(viewport.clientHeight / step)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(circle);
    return () => observer.disconnect();
  }, [entries[start]?.key]);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = { start, end, cursor, itemKey, total: entries.length };
    if (old.itemKey !== itemKey && item.current) item.current.scrollTop = 0;
    if (playback.style === 'calm') return;
    if (!item.current) return;
    const resolveEasing = rowMotionEasing(item.current);
    const running: Animation[] = [];
    function play(
      element: HTMLElement | null,
      tracks: ReturnType<typeof rowMotionTracks>,
    ) {
      if (!element?.animate) return;
      for (const { frames, duration, easing } of tracks)
        running.push(
          element.animate(frames, { duration, easing: resolveEasing(easing) }),
        );
    }
    const direction = Math.sign(cursor - old.cursor) || 1;
    if (
      old.total === entries.length &&
      start !== old.start &&
      (old.cursor === cursor || Math.abs(cursor - old.cursor) === 1)
    ) {
      const step = rail.current?.children[1]?.getBoundingClientRect().top;
      const first = rail.current?.children[0]?.getBoundingClientRect().top;
      if (step !== undefined && first !== undefined)
        play(
          rail.current,
          rowMotionTracks(
            { style: 'slide', speed: playback.speed },
            'move',
            true,
            0,
            (start - old.start) * (step - first),
          ),
        );
    }
    if (old.itemKey === itemKey && end > old.end && rail.current) {
      for (const node of Array.from(rail.current.children).slice(
        Math.max(0, old.end - start),
      )) {
        if (node instanceof HTMLElement)
          play(node, rowMotionTracks(playback, 'enter', true, 0, 8));
      }
    }
    if (old.itemKey !== itemKey)
      play(
        item.current,
        rowMotionTracks(playback, 'enter', true, 0, direction * 8),
      );
    return () => {
      for (const animation of running) animation.cancel();
    };
  }, [
    cursor,
    entries.length,
    itemKey,
    start,
    end,
    playback.style,
    playback.style === 'calm' ? null : playback.speed,
  ]);

  return (
    <section
      ref={ref}
      tabIndex={-1}
      className="ac-ui-triage-panel"
      aria-label={label}
    >
      <div className="ac-ui-triage-rail">
        <div
          className="ac-ui-triage-overflow"
          role={start ? 'note' : undefined}
          aria-label={start ? start + ' earlier' : undefined}
        >
          {start ? '+' + start : null}
        </div>
        <div className="ac-ui-triage-rail-window">
          <ol
            ref={rail}
            className="ac-ui-triage-circles"
            aria-label="Triage queue"
            role="list"
          >
            {entries.slice(start, end).map(({ key, title, outcome }, i) => {
              const index = start + i;
              const status =
                outcome === 'done'
                  ? 'Done'
                  : outcome === 'mute'
                    ? 'Muted'
                    : 'Undecided';
              const circle = (
                <span
                  tabIndex={title ? 0 : undefined}
                  className="ac-ui-triage-circle"
                  data-outcome={outcome}
                  role="img"
                  aria-label={`Item ${index + 1} of ${entries.length}: ${status}`}
                  aria-current={index === cursor ? 'step' : undefined}
                >
                  {outcome && (
                    <Icon icon={outcome === 'done' ? Check : BellOff} />
                  )}
                </span>
              );
              return (
                <li
                  key={key}
                  aria-posinset={index + 1}
                  aria-setsize={entries.length}
                >
                  {title ? <Tooltip label={title} trigger={circle} /> : circle}
                </li>
              );
            })}
          </ol>
        </div>
        <div
          className="ac-ui-triage-overflow"
          role={end < entries.length ? 'note' : undefined}
          aria-label={
            end < entries.length ? entries.length - end + ' later' : undefined
          }
        >
          {end < entries.length ? '+' + (entries.length - end) : null}
        </div>
      </div>
      <div className="ac-ui-triage-item">
        <div className="ac-ui-preview-heading">
          <span>{place}</span>
          <div className="ac-ui-triage-progress" role="status">
            {cursor + 1} of {entries.length}
          </div>
        </div>
        <div
          ref={item}
          tabIndex={0}
          role="region"
          aria-label={messagesLabel}
          className="ac-ui-preview-pane"
          data-preview-scrollport=""
        >
          {children}
        </div>
        {actions}
      </div>
    </section>
  );
}

export function TriageActions({ children }: { children: ReactNode }) {
  return (
    <div className="ac-ui-triage-actions">
      {children}
      <NoticeSlot />
    </div>
  );
}

export function TriageCompletion({
  name,
  done,
  muted,
  undecided,
  back,
  button,
  label = 'Triage tally',
  headingAs: Heading = 'h2',
}: {
  name: string;
  done: number;
  muted: number;
  undecided: number;
  back(): void;
  button?: Ref<HTMLButtonElement>;
  label?: string;
  headingAs?: 'h2' | 'h4';
}) {
  return (
    <section className="ac-ui-triage-completion" aria-label={label}>
      {undecided === 0 && (
        <span className="ac-ui-triage-clear">
          <Icon icon={Check} />
        </span>
      )}
      <Heading>
        {undecided ? undecided + ' left undecided' : name + ' is clear'}
      </Heading>
      <p>
        {done} done · {muted} muted
        {undecided ? ' · ' + undecided + ' not decided' : ''}
      </p>
      <Button
        {...(button ? { ref: button } : {})}
        variant="primary"
        onClick={back}
      >
        Back to {name}
      </Button>
      <NoticeSlot />
    </section>
  );
}
