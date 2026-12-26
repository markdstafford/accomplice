import { useLayoutEffect, useRef, useState } from 'react';
import type {
  ItemPreview,
  ParticipantIdentity,
  PreviewPlace,
} from '@accomplice/contract';
import { safeReferenceWording } from '@accomplice/markdown';
import {
  AnchoredInspector,
  ConversationTimeline,
  PlainMessageBody,
  restoreFocusWithoutTooltip,
  timelineHue,
  type TimelineAction,
  type TimelinePreferences,
} from '@accomplice/ui';
import type { ProfileAccess } from '../profile/profile-live.js';
import {
  messageUnavailable,
  ReadOnlyMarkdown,
  type Mention,
} from './read-only-markdown.js';
import { ScrollAnchor } from './scroll-anchor.js';
import { usePreviewEmoji } from './preview-emoji.js';
import type { Session } from './use-live-view.js';

const kindLabels: Record<ParticipantIdentity['kind'], string> = {
  person: 'Person',
  bot: 'Bot',
  agent: 'Agent',
  unknown: 'Unknown kind',
};
type Opener = (url: string) => Promise<void>;
export class TimelineHues {
  readonly #conversations = new Map<string, Map<string, number>>();
  readonly #withdrawn = new Map<string, number>();

  retire(key: string, at: number | undefined) {
    if (at === undefined || (this.#withdrawn.get(key) ?? -1) >= at) return;
    this.#withdrawn.set(key, at);
    this.#conversations.delete(key);
  }
  slot(key: string, account: string) {
    let slots = this.#conversations.get(key);
    if (!slots) this.#conversations.set(key, (slots = new Map()));
    return timelineHue(slots, account);
  }
}

export type TimelineEnvironment = {
  preferences: TimelinePreferences;
  hues: TimelineHues;
  profile: ProfileAccess;
  subscribePreviewAccess?: ((listener: () => void) => () => void) | undefined;
  sources: Partial<
    Record<
      'slack' | 'github',
      {
        original?: Opener | undefined;
        place?: Opener | undefined;
      }
    >
  >;
};

type Person = {
  anchor: HTMLButtonElement;
  preview: ItemPreview;
  abort: AbortController;
  details?: ParticipantIdentity;
  epoch: number;
  read: ProfileAccess['read'];
  unsubscribe?: () => void;
};

export function LiveConversationTimeline({
  preview,
  emojiView,
  emojiAllowed = false,
  emojiCurrent = () => false,
  timeline,
  session,
  conversationKey,
  withdrawnAt,
  admittedProfileEpoch,
  interactive = true,
  isCurrent,
  openExternal,
  failed,
  focusFallback,
}: {
  preview: ItemPreview;
  emojiView?: string | undefined;
  emojiAllowed?: boolean;
  emojiCurrent?: () => boolean;
  timeline: TimelineEnvironment;
  session: Session;
  conversationKey: string;
  withdrawnAt: number | undefined;
  admittedProfileEpoch: number | undefined;
  interactive?: boolean;
  isCurrent: () => boolean;
  openExternal?: ((url: string) => void) | undefined;
  failed: () => void;
  focusFallback?: (() => void) | undefined;
}) {
  const list = useRef<HTMLOListElement>(null);
  const emoji = usePreviewEmoji(
    preview,
    session,
    emojiView,
    emojiAllowed,
    emojiCurrent,
  );
  const inspector = useRef<HTMLDivElement>(null);
  const request = useRef<Person | undefined>(undefined);
  const restore = useRef<HTMLElement | undefined>(undefined);
  const [person, setPerson] = useState<Person>();
  const { preferences, hues, profile } = timeline;
  const peopleOpen =
    interactive && !profile.held && admittedProfileEpoch === profile.epoch;
  const visible =
    person &&
    peopleOpen &&
    person.preview === preview &&
    person.read === profile.read &&
    person.epoch === profile.epoch &&
    person.anchor.isConnected;

  function dismiss(ordinary: boolean) {
    const current = request.current;
    if (!current) return;
    request.current = undefined;
    current.unsubscribe?.();
    current.abort.abort();
    if (ordinary || inspector.current?.contains(document.activeElement))
      restore.current = current.anchor;
    setPerson(undefined);
  }

  useLayoutEffect(() => {
    if (!visible) dismiss(false);
    const anchor = restore.current;
    restore.current = undefined;
    if (anchor && interactive) {
      const target = anchor.isConnected
        ? anchor
        : (list.current?.querySelector<HTMLElement>(
            'button, a[href], time[tabindex]',
          ) ?? list.current);
      if (target) restoreFocusWithoutTooltip(target);
      else focusFallback?.();
    }
  });
  useLayoutEffect(
    () => () => {
      const current = request.current;
      request.current = undefined;
      current?.unsubscribe?.();
      current?.abort.abort();
    },
    [],
  );

  useLayoutEffect(() => {
    const timeline = list.current;
    if (!timeline) return;
    const copy = (event: ClipboardEvent) => {
      const selection = timeline.ownerDocument.getSelection();
      if (
        !selection ||
        selection.isCollapsed ||
        !selection.containsNode(timeline, true)
      )
        return;
      const artwork = timeline.querySelectorAll(
        '[data-emoji-shortcode][data-box]',
      );
      const range = selection.getRangeAt(0);
      if ([...artwork].some((box) => range.intersectsNode(box))) {
        // Use the DOM's text runs, not an image URL, alt duplication, or
        // the internal Markdown destination. Each slot has one text run.
        event.clipboardData?.setData('text/plain', range.toString());
        if (event.clipboardData) event.preventDefault();
      }
    };
    const port = timeline.closest('[data-preview-scrollport]') ?? timeline;
    port.addEventListener('copy', copy as EventListener);
    return () => port.removeEventListener('copy', copy as EventListener);
  }, []);

  function openPerson(accountId: string, anchor: HTMLButtonElement) {
    if (!peopleOpen || !anchor.isConnected || !isCurrent()) return;
    if (request.current?.anchor === anchor) {
      dismiss(true);
      return;
    }
    dismiss(false);
    const abort = new AbortController();
    const scope = profile.read();
    if (!scope.live || scope.epoch !== admittedProfileEpoch || !isCurrent())
      return;
    const result = session.client.getAccountParticipant({
      params: { accountId },
      signal: abort.signal,
    });
    const opening: Person = {
      anchor,
      preview,
      abort,
      epoch: scope.epoch,
      read: profile.read,
    };
    request.current = opening;
    const stopProfile = profile.subscribe(() => {
      if (request.current === opening) dismiss(false);
    });
    const stopPreview = timeline.subscribePreviewAccess?.(() => {
      if (request.current === opening && !isCurrent()) dismiss(false);
    });
    opening.unsubscribe = () => {
      stopProfile();
      stopPreview?.();
    };
    setPerson(opening);
    void result
      .then((details) => {
        if (request.current !== opening || abort.signal.aborted) return;
        if (
          !isCurrent() ||
          !anchor.isConnected ||
          profile.read() !== scope ||
          !details.accounts.some(({ id }) => id === accountId)
        ) {
          dismiss(false);
          return;
        }
        setPerson({ ...opening, details });
      })
      .catch(() => {
        if (request.current === opening) dismiss(true);
      });
  }

  function destination(
    place: PreviewPlace | undefined,
    type: 'place' | 'original',
    url: string | null,
  ): TimelineAction | undefined {
    if (!place || !url) return;
    const kind = place.sourceKind;
    const opener =
      kind === 'slack' || kind === 'github'
        ? timeline.sources[kind]?.[type]
        : undefined;
    if (!opener) return;
    return {
      url,
      open(candidate) {
        // The parent guard verifies the exact preview object whose message or
        // place supplied this URL, as well as the live working batch.
        if (candidate !== url || !isCurrent()) return;
        try {
          void opener(url).catch(() => {
            if (isCurrent()) failed();
          });
        } catch {
          if (isCurrent()) failed();
        }
      },
    };
  }

  hues.retire(conversationKey, withdrawnAt);
  const places = new Map(
    preview.places.map((place) => [
      place.key,
      {
        ...place,
        action: place.openable
          ? destination(place, 'place', place.openUrl)
          : undefined,
      },
    ]),
  );
  const canOpenMention = (target: Mention) =>
    target.kind === 'account' ? peopleOpen : !!places.get(target.id)?.action;
  const openMention = (target: Mention, anchor: HTMLButtonElement) => {
    // Targets come only from the mounted renderer for this exact admitted
    // body. An old renderer's callbacks cannot act on a replacement read.
    if (target.kind === 'account') openPerson(target.id, anchor);
    else {
      const action = places.get(target.id)?.action;
      if (action) action.open(action.url);
    }
  };
  return (
    <>
      <ScrollAnchor
        scope={conversationKey}
        kind="preview"
        port={() =>
          list.current?.closest<HTMLElement>('[data-preview-scrollport]') ??
          null
        }
      >
        <ConversationTimeline
          listRef={list}
          places={places}
          preferences={preferences}
          messages={preview.messages.map((message) => {
            const account = message.authorKey;
            const markdown = message.resolvedMarkdown;
            const shown = typeof markdown === 'string';
            return {
              ...message,
              shown,
              slot:
                account !== null
                  ? hues.slot(conversationKey, account)
                  : undefined,
              onPerson:
                account !== null && peopleOpen
                  ? (event) => openPerson(account, event.currentTarget)
                  : undefined,
              original: destination(
                message.placeKey ? places.get(message.placeKey) : undefined,
                'original',
                message.originalUrl,
              ),
              body: shown ? (
                <ReadOnlyMarkdown
                  source={{
                    kind: 'reader-projection',
                    markdown,
                  }}
                  messageSelection={message.id}
                  emoji={(id, shortcode) => emoji(message.id, id, shortcode)}
                  openExternal={openExternal}
                  openMention={openMention}
                  canOpenMention={canOpenMention}
                />
              ) : (
                <PlainMessageBody>
                  {message.resolvedMarkdown === undefined
                    ? safeReferenceWording(message.text)
                    : message.text === 'Message not shown in this preview.'
                      ? message.text
                      : messageUnavailable}
                </PlainMessageBody>
              ),
            };
          })}
        />
      </ScrollAnchor>
      {visible && (
        <AnchoredInspector
          anchor={person.anchor}
          label="Participant"
          contentRef={inspector}
          onDismiss={() => dismiss(true)}
        >
          {person.details ? (
            <>
              <strong>{person.details.name}</strong>
              <p>{kindLabels[person.details.kind]}</p>
              <ul role="list" aria-label="Permitted accounts">
                {person.details.accounts.map(({ id, name, handle }) => (
                  <li key={id}>
                    {name ?? handle ?? 'Unnamed account'}
                    {name && handle && name !== handle ? ` · ${handle}` : ''}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p role="status">Loading participant…</p>
          )}
        </AnchoredInspector>
      )}
    </>
  );
}
