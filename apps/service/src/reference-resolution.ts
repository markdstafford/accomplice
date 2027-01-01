import { inArray } from 'drizzle-orm';
import type { ReadDatabase } from '@accomplice/store';
import type { PreviewPlace } from '@accomplice/contract';
import { sourceEmoji, type RecordIdentity } from '@accomplice/sources';
import type { ConversationBinding } from '@accomplice/conversations';
import { chunks, displayNames, slackPlaceUrl } from './display-names.js';
import {
  displayBodyBytes,
  parseDisplayBody,
  projectDisplayBody,
  referenceAddress,
  projectDisplayExcerpt,
  safeReferenceWording,
  type DisplayBody,
  type ReferenceTarget,
} from '@accomplice/markdown';

export interface ReferenceInput {
  key: string;
  markdown: string;
  sourceAuthor?: RecordIdentity;
  containingPlace?: RecordIdentity;
  clipped?: boolean;
  timestamp?: string;
}

export interface ReferenceResult {
  key: string;
  text: string;
  markdown: string | null;
  author: { label: string; target?: ReferenceTarget } | null;
}
interface PreviewReferenceResult {
  containingPlace: string | undefined;
  timestamp: string | undefined;
  mentionedPlaces: ReadonlyMap<string, PreviewPlace>;
}

export const slackOriginalUrl = (id: string, timestamp: string) => {
  const place = slackPlaceUrl(id);
  return place && /^\d{1,18}\.\d{6}$/.test(timestamp)
    ? `${place}/p${timestamp.replace('.', '')}`
    : null;
};

type Emoji = typeof sourceEmoji.$inferSelect;
type Lookup = 'native' | 'account' | 'place' | 'emoji';
const batchSize = 32;

// Legacy mentions are tokens, not Markdown. A supplied label is neither
// permission to display a name nor evidence for its destination.
const legacyMention =
  /<@([A-Za-z0-9_-]+)(?:\|[^<>\r\n]*)?>|<@[^<>\r\n]*>|(?<![\p{L}\p{N}_])@([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)/gu;
const unsafeLink = /!?\[[^\]\r\n]*\]\(([^)\r\n]*)\)?/gu;
function literalHeaderWording(text: string) {
  return safeReferenceWording(
    text.replace(unsafeLink, (literal, target: string) =>
      safeReferenceWording(target) === target ? literal : 'reference',
    ),
  ).trim();
}

export function headerProjection(
  resolver: ReturnType<typeof referenceResolution>,
  names: ReturnType<typeof displayNames>,
  authors: ReadonlySet<string>,
  queried: () => void,
) {
  let cohortHandles: ReadonlyMap<string, string | undefined> | undefined;
  return function* headerWording(
    descriptions: Iterable<{ key: string; text: string; normalized?: boolean }>,
  ) {
    const result = new Map<string, string>();
    for (const batch of chunks(descriptions)) {
      const normalized: ReferenceInput[] = [];
      const literals = new Map<string, string>();
      const exact = new Set<string>();
      const handles = new Set<string>();
      for (const { key, text, normalized: markdown } of batch) {
        if (
          text.length <= displayBodyBytes &&
          Buffer.byteLength(text) <= displayBodyBytes
        ) {
          if (markdown)
            // Normalized people are typed references, not literal source tokens.
            // Do not let an unproved handle bypass the reference projection.
            normalized.push({
              key,
              markdown: text.replace(legacyMention, 'someone'),
            });
          else {
            const literal = literalHeaderWording(text);
            literals.set(key, literal);
            for (const [, native, handle] of literal.matchAll(legacyMention)) {
              if (native && authors.has(native)) exact.add(native);
              if (handle) handles.add(handle);
            }
          }
        }
        yield;
      }
      if (normalized.length)
        yield* resolver.project(
          normalized,
          ({ key, text }) => {
            if (text) result.set(key, text.replace(/@someone\b/gu, 'someone'));
          },
          undefined,
          undefined,
          true,
        );
      if (handles.size)
        cohortHandles ??= yield* names.cohortHandles(authors, queried);
      for (const handle of handles) {
        const id = cohortHandles?.get(handle);
        if (id) exact.add(id);
      }
      yield* names.accounts(exact, 'native', queried);
      for (const [key, literal] of literals) {
        const text = literal.replace(
          legacyMention,
          (_, native: string | undefined, handle: string | undefined) => {
            const id = native ?? cohortHandles?.get(handle ?? '');
            const account = id ? names.native.get(id) : undefined;
            return account?.label && authors.has(account.identifier)
              ? account.label
              : 'someone';
          },
        );
        if (text) result.set(key, text);
        yield;
      }
    }
    return result;
  };
}

interface StagedInput extends ReferenceInput {
  display?: DisplayBody;
  author?: ReferenceResult['author'];
}

/** One fenced attempt. Input provenance and message access must be proved
 * by the caller. No decisions or DB handles survive an attempt restart. */
export function referenceResolution(
  db: () => ReadDatabase,
  binding: ConversationBinding,
  workspaceId: string | undefined,
  options: {
    lookup?: (kind: Lookup, keys: number) => void;
    queried?: () => void;
    picture?: (record: Emoji) => string | undefined;
    preview?: { queried(): void };
    names?: ReturnType<typeof displayNames>;
    artwork?: ReturnType<typeof import('./preview-emoji.js').previewArtwork>;
  } = {},
) {
  const names = options.names ?? displayNames(db, binding, options.queried);
  const { native, opaque: accounts, places, containing } = names;
  const emoji = new Map<string, Emoji | undefined>();
  const seen = { account: accounts, native, place: places, emoji };
  function* loadContaining(ids: ReadonlySet<string>, expired: () => boolean) {
    const pending = names.loadPlaces(ids, 'native', options.preview?.queried);
    while (!expired() && !pending.next().done) yield;
  }
  function* project(
    inputs: Iterable<ReferenceInput | undefined>,
    resolved: (
      value: ReferenceResult,
      metadata: PreviewReferenceResult,
    ) => void | Generator<void>,
    expired: () => boolean = () => false,
    authorReady?: (key: string, author: ReferenceResult['author']) => void,
    compact = false,
  ): Generator<void> {
    const iterator = inputs[Symbol.iterator]();
    for (;;) {
      if (expired()) return;
      const window: StagedInput[] = [];
      let ended = false;
      // Pull only a fixed number of proved inputs from the reader at once.
      for (let i = 0; i < batchSize; i++) {
        if (expired()) return;
        const next = iterator.next();
        yield;
        if (next.done) {
          ended = true;
          break;
        }
        if (expired()) return;
        if (!next.value) continue;
        // Only simple one-line prose bypasses the parser; all markup,
        // possible destinations, and clipped prefixes use the same policy.
        const plain =
          compact &&
          !next.value.clipped &&
          (!next.value.markdown ||
            /^[\p{L}\p{N}][\p{L}\p{N} ,!?;'’]*$/u.test(next.value.markdown));
        const display = plain
          ? undefined
          : parseDisplayBody(
              next.value.markdown,
              next.value.clipped,
              !!options.artwork && !compact,
            );
        yield;
        window.push({ ...next.value, ...(display && { display }) });
      }
      const keys = {
        account: new Set<string>(),
        native: new Set<string>(),
        place: new Set<string>(),
        emoji: new Set<string>(),
      };
      let merged = 0;
      for (const { display, sourceAuthor } of window) {
        if (expired()) return;
        if (
          !compact &&
          sourceAuthor?.sourceId === binding.sourceId &&
          !native.has(sourceAuthor.identifier)
        )
          keys.native.add(sourceAuthor.identifier);
        if (++merged % batchSize === 0) yield;
        for (const { kind, id } of display?.candidates.values() ?? []) {
          if (expired()) return;
          if (
            (kind === 'account' ||
              kind === 'place' ||
              (!compact && kind === 'emoji')) &&
            !seen[kind].has(id)
          )
            keys[kind].add(id);
          if (++merged % batchSize === 0) yield;
        }
      }
      yield;
      for (const kind of ['native', 'account', 'place', 'emoji'] as const) {
        let chunk: string[] = [];
        for (const key of keys[kind]) {
          if (expired()) return;
          if (seen[kind].has(key)) {
            if (++merged % batchSize === 0) yield;
            continue;
          }
          chunk.push(key);
          if (chunk.length === batchSize) {
            yield* load(kind, chunk);
            chunk = [];
            yield;
          }
        }
        if (expired()) return;
        if (chunk.length) {
          yield* load(kind, chunk);
          yield;
        }
        if (!compact && kind === 'native') {
          for (const input of window) {
            if (expired()) return;
            const source = input.sourceAuthor;
            const account =
              source?.sourceId === binding.sourceId
                ? native.get(source.identifier)
                : undefined;
            const target =
              account && ({ kind: 'account', id: account.id } as const);
            input.author = !source
              ? null
              : account?.label && target && referenceAddress(target)
                ? { label: account.label, target }
                : { label: 'Unknown author' };
            authorReady?.(input.key, input.author);
            yield;
          }
        }
      }
      if (!compact && options.artwork) {
        const loading = options.artwork.load(window);
        while (!loading.next().done) {
          if (expired()) return;
          yield;
        }
      }
      for (const input of window) {
        if (expired()) return;
        const artwork = compact
          ? undefined
          : options.artwork?.message(input.key);
        const mentionedPlaces = new Map<string, PreviewPlace>();
        const label = (target: ReferenceTarget) => {
          if (target.kind === 'account') return accounts.get(target.id)?.label;
          const place =
            target.kind === 'place' ? places.get(target.id) : undefined;
          if (place && options.preview && !compact)
            mentionedPlaces.set(target.id, place);
          return place?.name;
        };
        const steps = compact
          ? (function* () {
              const text = input.display
                ? yield* projectDisplayExcerpt(input.display, label)
                : input.markdown.replace(/\s+/gu, ' ').trim();
              return { text, markdown: null };
            })()
          : projectDisplayBody(input.display!, {
              label,
              discardProjectedLinks: () => {
                mentionedPlaces.clear();
                artwork?.discard();
              },
              ...(artwork && { localEmoji: artwork.approve }),
              picture: (target, alt) => {
                const record = emoji.get(target.id);
                if (!record || alt !== ':' + record.shortcode + ':') return;
                const place = input.containingPlace;
                if (
                  record.workspaceId !== null
                    ? record.workspaceId === workspaceId
                    : place?.sourceId === binding.sourceId &&
                      record.sourceId === place.sourceId &&
                      record.placeIdentifier === place.identifier
                )
                  return options.picture?.(record);
              },
            });
        for (;;) {
          if (expired()) return;
          const step = steps.next();
          if (step.done) {
            artwork?.admit();
            const staged = resolved(
              {
                key: input.key,
                text: step.value.text,
                markdown: step.value.markdown,
                author: input.author ?? null,
              },
              {
                containingPlace:
                  input.containingPlace?.sourceId === binding.sourceId
                    ? input.containingPlace.identifier
                    : undefined,
                timestamp: input.timestamp,
                mentionedPlaces,
              },
            );
            if (staged) yield* staged;
            yield;
            break;
          }
          yield;
        }
      }
      if (ended) return;
    }
  }

  function* load(kind: Lookup, chunk: string[]) {
    options.lookup?.(kind, chunk.length);
    if (kind === 'native' || kind === 'account') {
      yield* names.accounts(chunk, kind === 'native' ? 'native' : 'opaque');
    } else if (kind === 'place') {
      yield* names.loadPlaces(chunk, 'opaque');
    } else {
      options.queried?.();
      for (const id of chunk) emoji.set(id, undefined);
      for (const record of db()
        .select()
        .from(sourceEmoji)
        .where(inArray(sourceEmoji.id, chunk))
        .all())
        emoji.set(record.id, record);
    }
  }

  return { project, loadContaining, containing, names };
}
