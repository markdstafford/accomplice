import {
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { Tooltip } from './overlays.tsx';

export function MarkdownBody({
  children,
  inline = false,
  messageSelection,
}: {
  children: ReactNode;
  inline?: boolean;
  messageSelection?: string | undefined;
}) {
  return inline ? (
    <span className="ac-ui-markdown-inline">{children}</span>
  ) : (
    <div
      className="ac-ui-markdown-body"
      data-message-selection={messageSelection}
    >
      {children}
    </div>
  );
}

export function PlainMessageBody({ children }: { children: ReactNode }) {
  return <div className="ac-ui-plain-message">{children}</div>;
}

export function MarkdownHeading({
  level,
  children,
}: {
  level: number;
  children: ReactNode;
}) {
  return (
    <div className="ac-ui-markdown-heading" data-level={level}>
      {children}
    </div>
  );
}

export function MarkdownEmoji({
  children,
  shortcode = false,
}: {
  children: ReactNode;
  shortcode?: boolean;
}) {
  return (
    <span
      className="ac-ui-markdown-emoji"
      data-kind={shortcode ? 'shortcode' : 'standard'}
    >
      {children}
    </span>
  );
}

export type EmojiSlot =
  | { status: 'pending' | 'text' }
  | {
      status: 'ready';
      original: string;
      still?: string;
    };
export function MarkdownEmojiPicture({
  shortcode,
  slot,
}: {
  shortcode: string;
  slot: EmojiSlot;
}) {
  const box = slot.status !== 'text';
  return (
    <span
      className="ac-ui-emoji-picture"
      data-box={box || undefined}
      data-emoji-shortcode={shortcode}
      role={slot.status === 'pending' ? 'img' : undefined}
      aria-label={slot.status === 'pending' ? shortcode : undefined}
    >
      <span className="ac-ui-emoji-copy" aria-hidden={box || undefined}>
        {shortcode}
      </span>
      {slot.status === 'ready' && (
        <>
          <img
            alt={shortcode}
            src={slot.original}
            draggable={false}
            data-emoji-motion={slot.still ? 'animated' : undefined}
          />
          {slot.still && (
            <img
              alt={shortcode}
              src={slot.still}
              draggable={false}
              data-emoji-motion="still"
            />
          )}
        </>
      )}
    </span>
  );
}

export function MarkdownMention({
  children,
  onOpen,
  opensPerson,
}: {
  children: ReactNode;
  onOpen?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  opensPerson?: boolean;
}) {
  return onOpen ? (
    <button
      className="ac-ui-markdown-mention"
      type="button"
      aria-haspopup={opensPerson ? 'dialog' : undefined}
      onClick={onOpen}
    >
      {children}
    </button>
  ) : (
    <span className="ac-ui-markdown-mention">{children}</span>
  );
}

function guardedAnchor({
  destination,
  label,
  children,
  onOpen,
}: {
  destination: string;
  label?: string | undefined;
  children: ReactNode;
  onOpen: (destination: string) => void;
}) {
  return (
    <a
      className="ac-ui-markdown-link"
      href={destination}
      aria-label={label}
      onClick={(event) => {
        event.preventDefault();
        if (
          event.button === 0 &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey
        )
          onOpen(destination);
      }}
      onAuxClick={(event) => event.preventDefault()}
      onContextMenu={(event) => event.preventDefault()}
      onDragStart={(event) => event.preventDefault()}
    >
      {children}
    </a>
  );
}

export function GuardedLink(props: Parameters<typeof guardedAnchor>[0]) {
  return guardedAnchor(props);
}

export function MarkdownLink({
  destination,
  label,
  children,
  onOpen,
}: {
  destination: string;
  label: string;
  children: ReactNode;
  onOpen: (destination: string) => void;
}) {
  const disclose = label !== destination;
  const link = guardedAnchor({
    destination,
    label: disclose ? `${label} — ${destination}` : undefined,
    onOpen,
    children,
  });
  return disclose ? (
    <Tooltip kind="destination" trigger={link} label={destination} />
  ) : (
    link
  );
}

export function MarkdownBlock({
  kind,
  children,
}: {
  kind: 'table' | 'code';
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const outer = box.current!;
    const measure = () =>
      setOverflow(
        outer.scrollWidth > outer.clientWidth ||
          outer.scrollHeight > outer.clientHeight,
      );
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    observer.observe(inner.current!);
    return () => observer.disconnect();
  }, [children]);
  return (
    <div
      className="ac-ui-markdown-scroll"
      ref={box}
      role={overflow ? 'region' : undefined}
      aria-label={
        overflow
          ? kind === 'table'
            ? 'Scrollable table'
            : 'Scrollable code'
          : undefined
      }
      tabIndex={overflow ? 0 : undefined}
    >
      <div className="ac-ui-markdown-scroll-content" ref={inner}>
        {children}
      </div>
    </div>
  );
}

export function MarkdownTaskState({
  checked,
  label,
}: {
  checked: boolean;
  label: string;
}) {
  return (
    <input
      className="ac-ui-markdown-task-state"
      type="checkbox"
      disabled
      checked={checked}
      aria-label={label}
      tabIndex={-1}
    />
  );
}

export function MarkdownTaskWording({ children }: { children: ReactNode }) {
  return <span className="ac-ui-markdown-task-done">{children}</span>;
}

export function MarkdownTaskItem({ children }: { children: ReactNode }) {
  return (
    <li className="ac-ui-markdown-task" role="listitem">
      {children}
    </li>
  );
}
