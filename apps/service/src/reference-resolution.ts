import { inArray } from 'drizzle-orm';
import type { ReadDatabase } from '@accomplice/store';
import type { PreviewPlace } from '@accomplice/contract';
import { sourceEmoji, type RecordIdentity } from '@accomplice/sources';
import {
  currentConversationPlaces,
  type ConversationBinding,
} from '@accomplice/conversations';
import { referenceAccountLabels } from '@accomplice/participants';
import {
  parseDisplayBody,
  projectDisplayBody,
  referenceAddress,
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

type PlaceRow = ReturnType<typeof currentConversationPlaces>[number];
const slackPlaceUrl = (id: string) =>
  /^[A-Z0-9]{1,32}$/.test(id) ? `https://app.slack.com/archives/${id}` : null;
export const slackOriginalUrl = (id: string, timestamp: string) => {
  const place = slackPlaceUrl(id);
  return place && /^\d{1,18}\.\d{6}$/.test(timestamp)
    ? `${place}/p${timestamp.replace('.', '')}`
    : null;
};

type Emoji = typeof sourceEmoji.$inferSelect;
type Lookup = 'native' | 'account' | 'place' | 'emoji';
const batchSize = 32;

interface StagedInput extends ReferenceInput {
  display: DisplayBody;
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
    preview?: {
      containing: ReadonlyMap<string, PlaceRow | undefined>;
      queried(): void;
    };
  } = {},
) {
  type Label = { label: string; id: string };
  const accounts = new Map<string, Label | undefined>();
  const native = new Map<string, Label | undefined>();
  const places = new Map<string, PreviewPlace | undefined>();
  const containing = new Map<string, PreviewPlace | undefined>();
  const emoji = new Map<string, Emoji | undefined>();
  const seen = { account: accounts, native, place: places, emoji };
  function rememberPlace(row: PlaceRow) {
    const name =
      row.name && safeReferenceWording(row.name.slice(0, 256)).trim();
    const openUrl = slackPlaceUrl(row.identifier);
    const place = name
      ? {
          key: row.id,
          name,
          sourceKind: 'slack',
          openable: openUrl !== null,
          openUrl,
        }
      : undefined;
    places.set(row.id, place);
    containing.set(row.identifier, place);
  }
  function* seedPlaces() {
    for (const [id, row] of options.preview?.containing ?? []) {
      if (row) rememberPlace(row);
      else containing.set(id, undefined);
      yield;
    }
  }
  function* loadContaining(ids: ReadonlySet<string>, expired: () => boolean) {
    let chunk: string[] = [];
    const load = () => {
      options.preview?.queried();
      for (const id of chunk) containing.set(id, undefined);
      for (const row of currentConversationPlaces(
        db(),
        binding,
        chunk,
        'native',
      ))
        rememberPlace(row);
      chunk = [];
    };
    for (const id of ids) {
      if (expired()) return;
      if (!containing.has(id)) chunk.push(id);
      if (chunk.length === batchSize) load();
      yield;
    }
    if (chunk.length && !expired()) {
      load();
      yield;
    }
  }
  function* project(
    inputs: Iterable<ReferenceInput | undefined>,
    resolved: (
      value: ReferenceResult,
      metadata: PreviewReferenceResult,
    ) => void | Generator<void>,
    expired: () => boolean = () => false,
    authorReady?: (key: string, author: ReferenceResult['author']) => void,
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
        const display = parseDisplayBody(
          next.value.markdown,
          next.value.clipped,
        );
        yield;
        window.push({ ...next.value, display });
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
          sourceAuthor?.sourceId === binding.sourceId &&
          !native.has(sourceAuthor.identifier)
        )
          keys.native.add(sourceAuthor.identifier);
        if (++merged % batchSize === 0) yield;
        for (const { kind, id } of display.candidates.values()) {
          if (expired()) return;
          if (
            (kind === 'account' || kind === 'place' || kind === 'emoji') &&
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
            load(kind, chunk);
            chunk = [];
            yield;
          }
        }
        if (expired()) return;
        if (chunk.length) {
          load(kind, chunk);
          yield;
        }
        if (kind === 'native') {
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
              : account && target && referenceAddress(target)
                ? { label: account.label, target }
                : { label: 'Unknown author' };
            authorReady?.(input.key, input.author);
            yield;
          }
        }
      }
      for (const input of window) {
        if (expired()) return;
        const mentionedPlaces = new Map<string, PreviewPlace>();
        const steps = projectDisplayBody(input.display, {
          label: (target) => {
            if (target.kind === 'account')
              return accounts.get(target.id)?.label;
            const place =
              target.kind === 'place' ? places.get(target.id) : undefined;
            if (place && options.preview) mentionedPlaces.set(target.id, place);
            return place?.name;
          },
          discardProjectedLinks: () => mentionedPlaces.clear(),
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

  function load(kind: Lookup, chunk: string[]) {
    options.lookup?.(kind, chunk.length);
    for (const key of chunk) seen[kind].set(key, undefined);
    if (kind === 'native' || kind === 'account') {
      for (const { id, identifier, label } of referenceAccountLabels(
        db(),
        binding.sourceId,
        binding.viewer,
        chunk,
        kind === 'native' ? 'native' : 'opaque',
        options.queried,
      )) {
        const safe = label && safeReferenceWording(label.slice(0, 256)).trim();
        const named = safe ? { label: safe, id } : undefined;
        seen[kind].set(kind === 'native' ? identifier : id, named);
        if (kind === 'native') accounts.set(id, named);
      }
    } else if (kind === 'place') {
      options.queried?.();
      for (const row of currentConversationPlaces(db(), binding, chunk)) {
        rememberPlace(row);
      }
    } else {
      options.queried?.();
      for (const record of db()
        .select()
        .from(sourceEmoji)
        .where(inArray(sourceEmoji.id, chunk))
        .all())
        emoji.set(record.id, record);
    }
  }

  return { project, seedPlaces, loadContaining, containing };
}
