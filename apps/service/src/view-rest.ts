import {
  displayBodyBytes,
  parseDisplayBody,
  projectDisplayBody,
  safeReferenceWording,
} from '@accomplice/markdown';
import { readSlackSource } from '@accomplice/sources';
import {
  itemRef,
  marker as markerSchema,
  previewBody,
  previewPlace,
  viewDirectoryEntry,
  viewGroup,
  viewIdParams,
  viewProperty,
  viewRow,
  type ItemRef as WireRef,
  type ViewDefinition,
  type PreviewPlace,
} from '@accomplice/contract';
import type { ReadDatabase } from '@accomplice/store';
import {
  readPreviewAsks,
  readViewAttentionSteps,
  type readViewAttention,
} from '@accomplice/attention';
import {
  conversationViewCandidatePage,
  conversationViewHasRow,
  conversationViewText,
  currentConversationBinding,
  currentConversationPlace,
  resolveBrowseCohorts,
  type BrowseReconstruction,
  type BrowseCohorts,
} from '@accomplice/conversations';
import { readStoredViewProperty, type ItemRef } from '@accomplice/properties';
import {
  capabilities,
  groupingAccumulator,
  groupingDateChanged,
  matches,
  order,
  pending,
  savedDefinition,
  savedView,
  viewGroupPage,
  viewIds,
  viewMemberPage,
  viewOccurrencePage,
  viewOwner,
  type Group,
  type ViewValue,
  type ViewInput,
} from '@accomplice/views';
import {
  attentionViewValue,
  liveCatalog,
  storedViewProperties,
  validRow,
  viewMaterial,
  viewReferenceNames,
  viewRowFields,
  viewTimeZone,
} from './view-reads.js';
import {
  UnsafeProjection,
  ViewCatchingUp,
  type RestViewRead,
  type PreviewReadSample,
} from './live/providers.js';
import { encodeJson, type RestBody } from './live/rest-body.js';
import { errorReply } from './actions.js';
import {
  cohortMessage,
  previewMessageInput,
  previewMessageSlot,
  readCohortValues,
} from './view-cohort.js';
import {
  referenceResolution,
  slackOriginalUrl,
} from './reference-resolution.js';

const catalog = capabilities(liveCatalog);
const unsafe = (): never => {
  throw new UnsafeProjection();
};
const wire = ({ itemKind: kind, itemId: id }: ItemRef): WireRef => ({
  kind,
  id,
});

function* fallbackTitle(text: string | undefined): Generator<void, string> {
  let result = '';
  let gap = false;
  if (text) {
    // Match trim().replace(/\s+/g, ' ').slice(0, 100), including whitespace
    // runs longer than a turn and the original UTF-16 boundary.
    for (let i = 0; i < text.length && result.length < 100; i++) {
      const ch = text[i]!;
      if (/\s/.test(ch)) gap = result.length !== 0;
      else {
        if (gap) result += ' ';
        result += ch;
        gap = false;
      }
      if (i % 1024 === 1023) yield;
    }
  }
  return result.slice(0, 100) || 'Conversation';
}

function readers(
  db: () => ReadDatabase,
  binding = currentConversationBinding(db()),
) {
  type Proof = {
    after: number;
    visible: boolean;
    textId?: string;
    end: boolean;
  };
  const proofs = new Map<string, Proof>();

  function* prove(
    ref: ItemRef,
    needText: boolean,
  ): Generator<void, string | undefined> {
    if (
      !binding ||
      ref.itemKind !== 'conversation' ||
      !validRow.test(ref.itemId)
    )
      return unsafe();
    const address = ref.itemId.slice(2);
    let proof = proofs.get(address);
    if (!proof) {
      if (!conversationViewHasRow(db(), binding, address)) return unsafe();
      proof = { after: -1, visible: false, end: false };
      proofs.set(address, proof);
      yield;
    }
    while (!proof.end && (!proof.visible || (needText && !proof.textId))) {
      const page = conversationViewCandidatePage(
        db(),
        binding,
        address,
        proof.after,
      );
      yield;
      if (page.length === 0) proof.end = true;
      for (const candidate of page) {
        proof.after = candidate.ordinal;
        if (candidate.id !== null) {
          proof.visible = true;
          if (candidate.hasText) proof.textId = candidate.id;
        }
        yield;
        if (proof.visible && (!needText || proof.textId)) break;
      }
      if (proof.after === page.at(-1)?.ordinal && page.length < 32)
        proof.end = true;
    }
    if (!proof.visible) return unsafe();
    return proof.textId;
  }

  function* referenceName(ref: ItemRef): Generator<void, string | undefined> {
    if (!binding) return;
    if (ref.itemKind === 'source-place')
      return (
        currentConversationPlace(db(), binding, ref.itemId, 'opaque')?.name ??
        undefined
      );
    const def = viewReferenceNames.get(ref.itemKind);
    if (!def) return;
    const value = yield* readStoredViewProperty(db, ref, def, viewMaterial);
    if (value.state === 'set' && typeof value.value === 'string')
      return value.value;
  }

  function row({ itemKind, itemId }: ItemRef) {
    const ref = { itemKind, itemId };
    const cache = new Map<string, ViewValue>();
    let detailRead = false;
    let attention: ReturnType<typeof readViewAttention>;
    function* detail() {
      if (!detailRead && binding)
        attention = yield* readViewAttentionSteps(db, binding, itemId);
      detailRead = true;
      return attention?.detail;
    }
    function* value(name: string): Generator<void, ViewValue> {
      const cached = cache.get(name);
      if (cached) return cached;
      const def = storedViewProperties.get(name);
      let result: ViewValue;
      if (def)
        result = yield* readStoredViewProperty(db, ref, def, viewMaterial);
      else {
        yield* detail();
        if (name === 'hasActivitySinceOpened')
          yield* value('lastQualifyingActivityAt');
        if (
          name === 'waitedSince' &&
          attention?.current &&
          attention.oldestAskSince === null
        )
          yield* value('lastActivityAt');
        result = attentionViewValue(
          name,
          attention,
          (key) => cache.get(key) ?? pending(),
        );
      }
      cache.set(name, result);
      return result;
    }
    return { detail, value };
  }

  return {
    binding,
    prove,
    referenceName,
    row,
    *title(ref: ItemRef, value: ViewValue): Generator<void, string> {
      if (value.state === 'set' && typeof value.value === 'string')
        return value.value;
      const id = yield* prove(ref, true);
      const text =
        id === undefined ? undefined : conversationViewText(db(), id);
      yield;
      return yield* fallbackTitle(text ?? undefined);
    },
  };
}

function* encodeRow(
  body: RestBody,
  ports: ReturnType<typeof readers>,
  definition: ViewDefinition,
  ref: ItemRef & { unread: boolean },
  row: ReturnType<ReturnType<typeof readers>['row']>,
  replacementTitle?: string,
): Generator<void> {
  const title =
    replacementTitle ?? (yield* ports.title(ref, yield* row.value('title')));
  const state = yield* row.value('state');
  const detail = yield* row.detail();
  const fields = viewRow.parse(
    viewRowFields(definition, ref, ref.unread, title, state, detail),
  );
  body.append('{');
  for (const [key, value] of Object.entries(fields)) {
    yield* encodeJson(body, key);
    body.append(':');
    yield* encodeJson(body, value);
    body.append(',');
  }
  body.append('"properties":[');
  let first = true;
  for (const property of definition.rowProperties) {
    const value = yield* row.value(property);
    if (!first) body.append(',');
    first = false;
    if (value.state === 'set') {
      // Validate the fixed slots with the component schema. The JSON value
      // itself is checked/encoded incrementally rather than cloned by z.json.
      viewProperty.parse({
        property,
        state: value.state,
        stale: value.stale,
        value: null,
      });
      body.append(
        JSON.stringify({
          property,
          state: value.state,
          stale: value.stale,
        }).slice(0, -1),
      );
      body.append(',"value":');
      yield* encodeJson(body, value.value);
      body.append('}');
    } else {
      yield* encodeJson(
        body,
        viewProperty.parse(
          value.state === 'empty'
            ? { property, state: value.state, stale: value.stale }
            : { property, state: value.state },
        ),
      );
    }
    yield;
  }
  body.append(']}');
}

function* encodeGroups(
  db: () => ReadDatabase,
  body: RestBody,
  id: string,
  expected: readonly Group[],
): Generator<void> {
  body.append(',"groups":[');
  let groupAfter = -1;
  let index = 0;
  for (;;) {
    const groups = viewGroupPage(db(), id, groupAfter);
    yield;
    if (!groups.length) break;
    for (const group of groups) {
      if (group.ordinal !== index || group.groupId !== expected[index]?.id)
        unsafe();
      const { label, items } = expected[index]!;
      if (index) body.append(',');
      // Existing group component constraints; length and every reference
      // are checked against the indexed occurrence sequence below.
      const header = {
        id: viewGroup.shape.id.parse(group.groupId),
        label: viewGroup.shape.label.parse(label),
        count: viewGroup.shape.count.parse(items.length),
      };
      for (const [i, [key, value]] of Object.entries(header).entries()) {
        body.append(i ? ',' : '{');
        yield* encodeJson(body, key);
        body.append(':');
        yield* encodeJson(body, value);
      }
      body.append(',"items":[');
      let occurrenceAfter = -1;
      let occurrenceIndex = 0;
      for (;;) {
        const page = viewOccurrencePage(
          db(),
          id,
          group.groupId,
          occurrenceAfter,
        );
        yield;
        if (!page.length) break;
        for (const occurrence of page) {
          const ref = items[occurrenceIndex];
          if (
            occurrence.ordinal !== occurrenceIndex ||
            occurrence.itemId !== ref?.itemId ||
            occurrence.itemKind !== ref.itemKind
          )
            unsafe();
          if (occurrenceIndex) body.append(',');
          yield* encodeJson(body, itemRef.parse(wire(occurrence)));
          occurrenceIndex++;
          occurrenceAfter = occurrence.ordinal;
        }
      }
      if (occurrenceIndex !== items.length) unsafe();
      body.append(']}');
      index++;
      groupAfter = group.ordinal;
    }
  }
  if (index !== expected.length) unsafe();
  body.append(']');
}

function* sortInputs<T>(
  items: T[],
  compare: (a: T, b: T) => number,
): Generator<void, T[]> {
  let scratch = new Array<T>(items.length);
  for (let width = 1; width < items.length; width *= 2) {
    for (let start = 0; start < items.length; start += 2 * width) {
      const middle = Math.min(start + width, items.length);
      const end = Math.min(middle + width, items.length);
      let i = start;
      let j = middle;
      for (let at = start; at < end; at++) {
        scratch[at] =
          j >= end || (i < middle && compare(items[i]!, items[j]!) <= 0)
            ? items[i++]!
            : items[j++]!;
        if (at % 32 === 31) yield;
      }
    }
    [items, scratch] = [scratch, items];
  }
  return items;
}

function* encodeCorrectedGroups(body: RestBody, groups: readonly Group[]) {
  body.append(',"groups":[');
  for (const [i, { id, label, items }] of groups.entries()) {
    if (i) body.append(',');
    const fields = viewGroup
      .omit({ items: true })
      .parse({ id, label, count: items.length });
    body.append(JSON.stringify(fields).slice(0, -1));
    body.append(',"items":[');
    for (const [j, ref] of items.entries()) {
      if (j) body.append(',');
      yield* encodeJson(body, itemRef.parse(wire(ref)));
    }
    body.append(']}');
  }
  body.append(']');
}

function* previewFallbackTitle(
  db: ReadDatabase,
  binding: NonNullable<ReturnType<typeof currentConversationBinding>>,
  id: string,
) {
  const input = previewMessageInput(db, binding, id);
  yield;
  if (!input) return 'Conversation';
  const parsed = parseDisplayBody(input.markdown, input.clipped);
  yield;
  const { text } = yield* projectDisplayBody(parsed, {
    label: () => undefined,
    picture: () => undefined,
  });
  return yield* fallbackTitle(
    text && text !== 'Message shortened.' ? text : undefined,
  );
}

function* safePreviewField(value: string): Generator<void, string | undefined> {
  if (
    value.length > displayBodyBytes ||
    Buffer.byteLength(value) > displayBodyBytes
  )
    return;
  const parsed = parseDisplayBody(value);
  yield;
  const { markdown, shortened } = yield* projectDisplayBody(parsed);
  return shortened ? undefined : markdown || undefined;
}

/** Incomplete checks never use a message excerpt as a title fallback. */
export function readCheckTitle(db: ReadDatabase, id: string) {
  const def = storedViewProperties.get('title');
  if (!def) return;
  const ref = { itemKind: 'conversation', itemId: id } as const;
  const stored = readStoredViewProperty(() => db, ref, def, viewMaterial);
  // This read shares the publication permit with the writer. If proof is
  // expensive, use the generic authorized label rather than stretching it.
  for (let step = 0; step < 24; step++) {
    const result = stored.next();
    if (!result.done) continue;
    const value = result.value;
    if (
      value.state !== 'set' ||
      typeof value.value !== 'string' ||
      value.value.length > 256
    )
      return;
    const cleaned = safePreviewField(value.value);
    for (let project = 0; project < 24; project++) {
      const title = cleaned.next();
      if (title.done) return title.value?.trim().slice(0, 256);
    }
    return;
  }
}

function* encodePreview(
  db: () => ReadDatabase,
  body: RestBody,
  ports: ReturnType<typeof readers>,
  viewId: string,
  id: string,
  marker: string,
  corrections: BrowseCohorts,
  optionalExpired: () => boolean,
  stats: PreviewReadSample,
): Generator<void, 200 | 404> {
  const saved = savedView(db(), viewId, viewOwner);
  const reader = ports.binding;
  const address = id.slice(2);
  const ref = { itemKind: 'conversation', itemId: id };
  const notFound = function* () {
    yield* encodeJson(body, errorReply('not_found').body);
    return 404 as const;
  };
  if (!saved || !validRow.test(id) || !reader) return yield* notFound();
  const binding = reader;

  let restored: readonly string[] | undefined;
  for (const replacements of corrections.values())
    for (const replacement of replacements) {
      if (replacement.address === address) restored = replacement.members;
      yield;
    }
  if (
    !restored &&
    (corrections.has(address) ||
      !conversationViewHasRow(db(), binding, address))
  )
    return yield* notFound();
  type Entry = {
    id: string;
    at: number;
    text: string;
    author: string | null;
    resolvedMarkdown: string | null;
    authorKey: string | null;
    placeKey: string | null;
    originalUrl: string | null;
    containingPlace?: string;
    timestamp?: string;
  };
  const entries: Entry[] = [];
  const byId = new Map<string, Entry>();
  const stage = (id: string) => {
    stats.slotReads++;
    const slot = previewMessageSlot(db(), binding, id);
    if (slot) {
      const { bytes, at } = slot;
      const entry: Entry = {
        id,
        at,
        author: null,
        authorKey: null,
        placeKey: null,
        originalUrl: null,
        text:
          bytes === null
            ? 'Message unavailable.'
            : bytes === 0
              ? ''
              : 'Message not shown in this preview.',
        resolvedMarkdown: bytes === 0 ? '' : null,
      };
      entries.push(entry);
      stats.entries++;
      if (bytes) stats.placeholders++;
      if (bytes !== null) byId.set(id, entry);
    }
  };
  if (restored) {
    for (const member of restored) {
      stage(member);
      yield;
    }
  } else {
    let after = -1;
    let found = false;
    for (;;) {
      stats.membershipPages++;
      const page = conversationViewCandidatePage(db(), binding, address, after);
      yield;
      for (const candidate of page) {
        if (candidate.id !== null) {
          found = true;
          if (candidate.hasText) {
            stage(candidate.id);
            yield;
          }
        }
        after = candidate.ordinal;
      }
      if (page.length < 32) break;
    }
    // A readable row whose originals are all missing still has a preview.
    if (!found) return yield* notFound();
  }
  const values = restored && (yield* readCohortValues(db, binding, restored));
  if (restored && !values) return unsafe();
  const row = ports.row(ref);
  const firstId = values ? values.firstText : entries[0]?.id;
  const first = firstId ? cohortMessage(db(), binding, firstId) : undefined;
  const place =
    first &&
    (values && values.places.has(first.placeId)
      ? values.places.get(first.placeId)
      : currentConversationPlace(db(), binding, first.placeId));
  const savedTitle = values ? undefined : yield* row.value('title');
  let title = 'Conversation';
  if (savedTitle?.state === 'set' && typeof savedTitle.value === 'string') {
    title = (yield* safePreviewField(savedTitle.value)) ?? title;
  } else if (firstId && !optionalExpired()) {
    stats.bodyReads++;
    title = yield* previewFallbackTitle(db(), binding, firstId);
  }
  const link =
    first && place ? slackOriginalUrl(place.identifier, first.timestamp) : null;
  const meta = previewBody
    .omit({ messages: true, pins: true, places: true })
    .parse({
      itemRef: wire(ref),
      title,
      marker,
      place: place?.name ? safeReferenceWording(place.name) : null,
      asks: values ? null : yield* readPreviewAsks(db, binding, address),
      attention: values ? null : ((yield* row.detail()) ?? null),
      links: link ? [{ label: 'Open in Slack', url: link }] : [],
    });
  body.append('{');
  for (const [i, [key, value]] of Object.entries(meta).entries()) {
    if (i) body.append(',');
    yield* encodeJson(body, key);
    body.append(':');
    yield* encodeJson(body, value);
  }
  body.append(',"pins":[');
  for (const [i, property] of savedDefinition(
    saved,
  ).pinnedPreviewProperties.entries()) {
    const value = values ? values.value(property) : yield* row.value(property);
    const safeValue =
      value.state === 'set' &&
      typeof value.value === 'string' &&
      storedViewProperties.get(property)?.kind === 'text'
        ? yield* safePreviewField(value.value)
        : value.state === 'set'
          ? value.value
          : undefined;
    const pin =
      value.state === 'set'
        ? safeValue === undefined
          ? { property, state: 'pending' }
          : {
              property,
              state: value.state,
              value: safeValue,
              stale: value.stale,
            }
        : value.state === 'empty'
          ? { property, state: value.state, stale: value.stale }
          : { property, state: value.state };
    if (i) body.append(',');
    yield* encodeJson(body, pin);
  }
  body.append('],"messages":[');
  const workspace = optionalExpired()
    ? undefined
    : readSlackSource(db())?.identity.workspaceId;
  yield;
  const resolver = referenceResolution(db, binding, workspace, {
    lookup: () => stats.referenceBatches++,
    queried: () => stats.referenceSql++,
    preview: {
      containing: values
        ? values.places
        : new Map(first ? [[first.placeId, place]] : []),
      queried: () => stats.containingPlaceSql++,
    },
  });
  yield* resolver.seedPlaces();
  const places = new Map<string, PreviewPlace>();
  const needed = new Set<string>();
  function* newest() {
    for (let i = entries.length - 1; i >= 0; i--) {
      const { id } = entries[i]!;
      if (!byId.has(id)) yield undefined;
      else {
        stats.bodyReads++;
        yield previewMessageInput(db(), binding, id);
      }
    }
  }
  yield* resolver.project(
    newest(),
    function* (value, metadata) {
      const entry = byId.get(value.key)!;
      if (entry.resolvedMarkdown === null) stats.placeholders--;
      entry.text = value.text;
      entry.resolvedMarkdown = value.markdown;
      entry.author = value.author?.label ?? null;
      entry.authorKey = value.author?.target?.id ?? null;
      if (metadata.containingPlace !== undefined) {
        entry.containingPlace = metadata.containingPlace;
        needed.add(metadata.containingPlace);
      }
      if (metadata.timestamp !== undefined)
        entry.timestamp = metadata.timestamp;
      for (const [id, row] of metadata.mentionedPlaces) {
        places.set(id, row);
        yield;
      }
    },
    optionalExpired,
    (key, author) => {
      byId.get(key)!.author = author?.label ?? null;
    },
  );
  yield* resolver.loadContaining(needed, optionalExpired);
  for (const [index, entry] of entries.entries()) {
    if (index) body.append(',');
    const { containingPlace, timestamp, ...message } = entry;
    const place =
      containingPlace === undefined
        ? undefined
        : resolver.containing.get(containingPlace);
    if (place && containingPlace !== undefined) {
      places.set(place.key, place);
      message.placeKey = place.key;
      message.originalUrl =
        timestamp === undefined
          ? null
          : slackOriginalUrl(containingPlace, timestamp);
    }
    yield* encodeJson(body, previewBody.shape.messages.element.parse(message));
  }
  body.append('],"places":[');
  let comma = false;
  for (const place of places.values()) {
    if (comma) body.append(',');
    yield* encodeJson(body, previewPlace.parse(place));
    comma = true;
  }
  body.append(']}');
  return 200;
}

export function prepareConversationRead(
  db: () => ReadDatabase,
  body: RestBody,
  selected: string | undefined,
  marker: string,
  catchingUp: boolean,
  previewId?: string,
  optionalExpired: () => boolean = () => false,
  report?: (sample: BrowseReconstruction) => void,
): RestViewRead {
  const now = Date.now();
  let status: 200 | 404 = 200;
  const preview: PreviewReadSample | undefined =
    previewId === undefined
      ? undefined
      : {
          membershipPages: 0,
          slotReads: 0,
          bodyReads: 0,
          referenceBatches: 0,
          referenceSql: 0,
          containingPlaceSql: 0,
          entries: 0,
          placeholders: 0,
        };
  let dateChanged: ((at: number) => boolean) | undefined;
  function* steps(): Generator<void> {
    const ports = readers(db);
    const corrections: BrowseCohorts = ports.binding
      ? yield* resolveBrowseCohorts(
          db,
          ports.binding,
          previewId?.slice(2),
          report,
        )
      : new Map();
    if (previewId !== undefined) {
      status = yield* encodePreview(
        db,
        body,
        ports,
        selected!,
        previewId,
        marker,
        corrections,
        optionalExpired,
        preview!,
      );
      return;
    }
    type Result<T> = T extends Generator<void, infer Value> ? Value : never;
    type Replacement = NonNullable<
      Result<ReturnType<typeof readCohortValues>>
    > & {
      ref: ItemRef;
    };
    const replacements: Replacement[] = [];
    for (const cohorts of corrections.values()) {
      for (const cohort of cohorts) {
        const values = yield* readCohortValues(
          db,
          ports.binding!,
          cohort.members,
        );
        if (!values) return unsafe();
        replacements.push({
          ...values,
          ref: { itemKind: 'conversation', itemId: 'r-' + cohort.address },
        });
        yield;
      }
    }
    type Counts = { total: number; unread: number };
    function* members(
      definition: ViewDefinition,
      render: boolean,
      grouping?: ReturnType<typeof groupingAccumulator>,
    ): Generator<void, Counts> {
      if (corrections.size) {
        const inputs: (ViewInput & {
          unread: boolean;
          replacement?: Replacement;
        })[] = [];
        let after = -1;
        let total = 0;
        let unread = 0;
        const sortNames = new Set([
          ...definition.sort.map(({ property }) => property),
          'lastActivityAt',
          'startedAt',
        ]);
        for (;;) {
          const page = viewMemberPage(db(), definition.id, after);
          yield;
          if (!page.length) break;
          for (const ref of page) {
            after = ref.ordinal;
            if (corrections.has(ref.itemId.slice(2))) continue;
            yield* ports.prove(ref, false);
            if (render) {
              const row = ports.row(ref);
              const keys = new Map<string, ViewValue>();
              for (const name of sortNames)
                keys.set(name, yield* row.value(name));
              inputs.push({
                ref,
                value: (name) => keys.get(name) ?? pending(),
                unread: ref.unread,
                suppressed: false,
                choice: null,
              });
            }
            total++;
            if (ref.unread) unread++;
            yield;
          }
        }
        for (const replacement of replacements) {
          const input = {
            ...replacement,
            replacement,
            suppressed: !replacement.unsuppressed,
            choice: null,
          };
          if (
            replacement.unsuppressed &&
            (definition.itemKind === 'eligible' ||
              definition.itemKind === input.ref.itemKind) &&
            matches(definition, input, liveCatalog)
          ) {
            if (render) inputs.push(input);
            total++;
            if (input.unread) unread++;
          }
          yield;
        }
        if (render) {
          let first = true;
          for (const input of yield* sortInputs(inputs, (a, b) =>
            order(definition, liveCatalog, a, b),
          )) {
            if (!first) body.append(',');
            first = false;
            const replacement = input.replacement;
            const row: ReturnType<typeof ports.row> = replacement
              ? {
                  *value(name) {
                    yield;
                    return replacement.value(name);
                  },
                  *detail() {
                    yield;
                    return undefined;
                  },
                }
              : ports.row(input.ref);
            const text = replacement?.firstText
              ? conversationViewText(db(), replacement.firstText)
              : undefined;
            yield;
            const title = replacement
              ? yield* fallbackTitle(text ?? undefined)
              : undefined;
            yield* encodeRow(
              body,
              ports,
              definition,
              { ...input.ref, unread: input.unread },
              row,
              title,
            );
            if (grouping)
              yield* grouping.add(
                input.ref,
                yield* row.value(definition.group!),
                ports.referenceName,
              );
          }
        }
        return { total, unread };
      }
      let after = -1;
      let total = 0;
      let unread = 0;
      for (;;) {
        const page = viewMemberPage(db(), definition.id, after);
        yield;
        if (!page.length) return { total, unread };
        for (const ref of page) {
          yield* ports.prove(ref, false);
          if (render) {
            const row = ports.row(ref);
            if (total) body.append(',');
            yield* encodeRow(body, ports, definition, ref, row);
            if (grouping)
              yield* grouping.add(
                ref,
                yield* row.value(definition.group!),
                ports.referenceName,
              );
          }
          total++;
          if (ref.unread) unread++;
          after = ref.ordinal;
          yield;
        }
      }
    }

    const definitions = new Map(
      viewIds.map((id) => {
        const row = savedView(db(), id, viewOwner);
        if (!row?.builtinKey) return unsafe();
        return [
          id,
          { key: row.builtinKey, definition: savedDefinition(row) },
        ] as const;
      }),
    );
    yield;
    let selectedCounts: Counts | undefined;
    if (selected !== undefined) {
      const definition = definitions.get(selected)?.definition ?? unsafe();
      const zone = definition.group ? viewTimeZone(db()) : 'UTC';
      if (
        definition.group &&
        liveCatalog.get(definition.group)?.kind === 'date'
      )
        dateChanged = groupingDateChanged(now, zone);
      const grouping = definition.group
        ? groupingAccumulator({
            catalog: liveCatalog,
            property: definition.group,
            itemKind: definition.itemKind,
            now,
            zone,
            hideEmpty: definition.hideEmptyGroups ?? true,
          })
        : undefined;
      const meta = {
        ...viewIdParams.parse({ viewId: selected }),
        marker: markerSchema.parse(marker),
        ...(catchingUp && { catchingUp }),
      };
      body.append(JSON.stringify(meta).slice(0, -1));
      body.append(',"items":[');
      selectedCounts = yield* members(definition, true, grouping);
      if (catchingUp && !selectedCounts.total) throw new ViewCatchingUp();
      body.append('],"count":' + selectedCounts.total);
      if (grouping) {
        const expected = yield* grouping.finish();
        if (corrections.size) yield* encodeCorrectedGroups(body, expected);
        else yield* encodeGroups(db, body, selected, expected);
      }
      body.append(',"directory":');
    }
    body.append('{"views":[');
    for (const [i, id] of viewIds.entries()) {
      const entry = definitions.get(id)!;
      const counts =
        id === selected && selectedCounts
          ? selectedCounts
          : yield* members(entry.definition, false);
      if (i) body.append(',');
      yield* encodeJson(
        body,
        viewDirectoryEntry.parse({ ...entry, counts, catalog }),
      );
    }
    body.append(selected === undefined ? ']}' : ']}}');
  }
  return {
    steps: steps(),
    ...(preview && { preview }),
    status: () => status,
    expired: () => dateChanged?.(Date.now()) ?? false,
  };
}
