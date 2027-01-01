import { useLayoutEffect, useRef, useState } from 'react';
import {
  emojiBatchBytes,
  emojiPreviewBytes,
  emojiPreviewVersions,
  type EmojiDescriptor,
  type ItemPreview,
} from '@accomplice/contract';
import type { EmojiSlot } from '@accomplice/ui';
import type { Session } from './use-live-view.js';

const pending: EmojiSlot = { status: 'pending' };
const text: EmojiSlot = { status: 'text' };
const none: readonly EmojiDescriptor[] = [];
type Ready = Extract<EmojiSlot, { status: 'ready' }>;
type Cached = Ready | typeof text;
const occurrence = (message: string, id: string) =>
  JSON.stringify([message, id]);

function drop(slot: Cached) {
  if (slot.status !== 'ready') return;
  URL.revokeObjectURL(slot.original);
  if (slot.still) URL.revokeObjectURL(slot.still);
}
function objectURL(type: string, encoded: string) {
  const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type }));
}
async function decode(url: string, signal: AbortSignal) {
  const image = new Image();
  const cancel = () => {
    image.removeAttribute('src');
  };
  signal.throwIfAborted();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

export function* pictureBatches(witnesses: Iterable<EmojiDescriptor>) {
  let bytes = 0;
  let batch: EmojiDescriptor[] = [];
  for (const entry of witnesses) {
    if (entry.encodedBytes > emojiBatchBytes) continue;
    if (batch.length === 8 || bytes + entry.encodedBytes > emojiBatchBytes) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(entry);
    bytes += entry.encodedBytes;
  }
  if (batch.length) yield batch;
}

export type PreviewArtwork = {
  preview: ItemPreview;
  session: Session;
  view: string | undefined;
  allowed: boolean;
  current: () => boolean;
};

export type PreviewEmoji = ReturnType<typeof usePreviewEmoji>;

export function usePreviewEmoji(artwork: PreviewArtwork | undefined) {
  const { preview, session, view, allowed, current } = artwork ?? {};
  const id = preview?.itemRef.id;
  const cache = useRef(new Map<number, Cached>());
  const active = useRef({ session, view, id });
  const latest = useRef(current);
  useLayoutEffect(() => {
    latest.current = current;
  });
  const [, render] = useState(0);
  const approvals = new Map<string, EmojiDescriptor>();
  const witnesses = new Map<number, EmojiDescriptor>();
  let encoded = 0;
  const descriptors = allowed && view ? (preview?.emoji ?? none) : none;
  for (const entry of descriptors) {
    if (!witnesses.has(entry.version)) {
      if (
        witnesses.size >= emojiPreviewVersions ||
        encoded + entry.encodedBytes > emojiPreviewBytes
      )
        continue;
      witnesses.set(entry.version, entry);
      encoded += entry.encodedBytes;
    }
    approvals.set(occurrence(entry.messageId, entry.emojiId), entry);
  }

  useLayoutEffect(
    () => () => {
      for (const slot of cache.current.values()) drop(slot);
      cache.current.clear();
    },
    [],
  );

  const same =
    active.current.session === session &&
    active.current.view === view &&
    active.current.id === id;
  useLayoutEffect(() => {
    active.current = { session, view, id };
    for (const [version, slot] of cache.current)
      if (!same || !witnesses.has(version)) {
        drop(slot);
        cache.current.delete(version);
      }
    if (!session || id === undefined || !view || !witnesses.size) return;
    const ctl = new AbortController();
    const usable = () => !ctl.signal.aborted && latest.current?.();
    const fetchPictures = async () => {
      const needed = [...witnesses.values()].filter(
        ({ version }) => !cache.current.has(version),
      );
      for (const batch of pictureBatches(needed)) {
        if (!usable()) return;
        const entries = batch.map(({ messageId, emojiId, version }) => ({
          messageId,
          emojiId,
          version,
        }));
        const pictures = await session.client
          .readPreviewEmoji({
            params: { id },
            query: { view },
            body: { entries },
            signal: ctl.signal,
          })
          .then(
            (response) => response.pictures,
            () => [],
          );
        if (!usable()) return;
        await Promise.all(
          batch.map(async (entry) => {
            const image = pictures.find(
              ({ messageId, emojiId, version }) =>
                messageId === entry.messageId &&
                emojiId === entry.emojiId &&
                version === entry.version,
            );
            let slot: Cached = text;
            let original: string | undefined, still: string | undefined;
            try {
              if (image && !!image.stillBase64 === entry.animated) {
                original = objectURL(image.mediaType, image.originalBase64);
                if (image.stillBase64)
                  still = objectURL('image/gif', image.stillBase64);
                await Promise.all([
                  decode(original, ctl.signal),
                  ...(still ? [decode(still, ctl.signal)] : []),
                ]);
                if (usable()) {
                  slot = { status: 'ready', original, ...(still && { still }) };
                  original = still = undefined;
                }
              }
            } catch {
              /* Refused, malformed or undecodable: restore the shortcode. */
            } finally {
              if (original) URL.revokeObjectURL(original);
              if (still) URL.revokeObjectURL(still);
            }
            if (usable()) {
              cache.current.set(entry.version, slot);
              render((value) => value + 1);
            } else drop(slot);
          }),
        );
      }
    };
    void fetchPictures();
    return () => ctl.abort();
  }, [session, view, id, descriptors]);

  return (
    message: string,
    id: string,
    shortcode: string,
  ): EmojiSlot | undefined => {
    const entry = approvals.get(occurrence(message, id));
    if (entry?.shortcode !== shortcode) return undefined;
    return (same && cache.current.get(entry.version)) || pending;
  };
}
