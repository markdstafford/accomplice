import {
  BrowseProofPending,
  type BrowseProofBasis,
} from './browse-proof-basis.js';
import { sql } from 'drizzle-orm';
import {
  emojiCandidates,
  previewArtwork,
  releasePreviewEmoji,
} from './preview-emoji.js';
import { chunks } from './display-names.js';
import { generatedWording, type Lead } from './conversation-presentation.js';
import {
  displayBodyBytes,
  parseDisplayBody,
  projectDisplayBody,
} from '@accomplice/markdown';
import { readSlackSource } from '@accomplice/sources';
import {
  defaultPreviewDetails,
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
  type PreviewEmojiInput,
} from '@accomplice/contract';
import { browseInputRevision, type ReadDatabase } from '@accomplice/store';
import { readPreviewAsks, readViewAttentionSteps } from '@accomplice/attention';
import {
  conversationViewCandidatePage,
  conversationViewHasRow,
  currentConversationBinding,
  resolveBrowseCohorts,
  UnprovedBrowseProjection,
  type BrowseReconstruction,
  type BrowseCohorts,
  type ConversationBinding,
} from '@accomplice/conversations';
import {
  readSparseViewProperties,
  readStoredViewProperty,
  type ItemRef,
} from '@accomplice/properties';
import {
  capabilities,
  groupingAccumulator,
  groupingDateChanged,
  matches,
  known,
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
  viewPresentation,
  propertyRecord,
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
  previewMessageInput,
  previewMessageSlot,
  readCohortValues,
} from './view-cohort.js';
import {
  headerProjection,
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

function readers(
  db: () => ReadDatabase,
  binding = currentConversationBinding(db()),
) {
  type Proof = {
    after: number;
    visible: boolean;
    end: boolean;
  };
  const proofs = new Map<string, Proof>();
  const presentation = viewPresentation(db, binding);

  function* prove(ref: ItemRef): Generator<void> {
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
    while (!proof.end && !proof.visible) {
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
        }
        yield;
        if (proof.visible) break;
      }
      if (proof.after === page.at(-1)?.ordinal && page.length < 32)
        proof.end = true;
    }
    if (!proof.visible) return unsafe();
  }

  function* proveLeads(refs: readonly ItemRef[]) {
    if (
      !binding ||
      refs.some(
        (ref) => ref.itemKind !== 'conversation' || !validRow.test(ref.itemId),
      )
    )
      return unsafe();
    const leads = yield* presentation.prepareLeads(
      refs.map((ref) => ref.itemId.slice(2)),
    );
    for (const ref of refs) {
      const address = ref.itemId.slice(2);
      if (!leads.get(address)?.place) return unsafe();
      proofs.set(address, { after: -1, visible: true, end: true });
    }
    return leads;
  }

  function* referenceName(ref: ItemRef): Generator<void, string | undefined> {
    if (!binding) return;
    if (ref.itemKind === 'source-place') {
      yield* presentation.presenter!.names.loadPlaces([ref.itemId], 'opaque');
      return presentation.presenter!.names.places.get(ref.itemId)?.name;
    }
    if (ref.itemKind === 'topic') {
      yield* presentation.labels?.load([ref]) ?? [];
      return presentation.labels?.get(ref);
    }
    const def = viewReferenceNames.get(ref.itemKind);
    if (!def) return;
    const value = yield* readStoredViewProperty(db, ref, def, viewMaterial);
    if (value.state === 'set' && typeof value.value === 'string')
      return value.value;
  }

  function row(
    { itemKind, itemId }: ItemRef,
    cache = new Map<string, ViewValue>(),
  ) {
    const ref = { itemKind, itemId };
    let detailRead = false;
    let attention: ReturnType<typeof readViewAttentionSteps> extends Generator<
      void,
      infer Value
    >
      ? Value
      : never;
    function* checkedAttention() {
      if (!detailRead && binding)
        attention = yield* readViewAttentionSteps(db, binding, itemId);
      detailRead = true;
      return attention;
    }
    function* detail() {
      return (yield* checkedAttention())?.detail;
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
    return { detail, checkedAttention, value };
  }

  return {
    binding,
    prove,
    proveLeads,
    referenceName,
    row,
    *prepareRows(refs: readonly ItemRef[], names: Iterable<string>) {
      const defs = [...new Set(names)].flatMap((name) => {
        const def = storedViewProperties.get(name);
        return def ? [def] : [];
      });
      const sparse = readSparseViewProperties(db(), refs, defs, viewMaterial);
      yield;
      return new Map(
        refs.map((ref) => [ref.itemId, row(ref, sparse.get(ref.itemId))]),
      );
    },
    presentation,
  };
}

type RestRow = Pick<
  ReturnType<ReturnType<typeof readers>['row']>,
  'detail' | 'value'
>;
type StagedRow = {
  ref: ItemRef & { unread: boolean };
  row: RestRow;
  lead?: Lead;
  reconstructed?: boolean;
};

/** Stage one bounded page before encoding its rows. */
function* encodeRows(
  body: RestBody,
  ports: ReturnType<typeof readers>,
  definition: ViewDefinition,
  inputs: readonly StagedRow[],
  comma: boolean,
): Generator<void> {
  const candidates = [];
  for (const { ref, row, lead, reconstructed } of inputs) {
    const values = new Map<string, ViewValue>();
    for (const property of new Set(['title', ...definition.rowProperties]))
      values.set(property, yield* row.value(property));
    candidates.push({
      ref,
      value: (name: string) => values.get(name) ?? pending(),
      ...(lead && { lead }),
      ...(reconstructed && { reconstructed }),
    });
  }
  const staged = yield* ports.presentation.stage(
    candidates,
    definition.rowProperties,
  );
  for (const [i, { ref, row }] of inputs.entries()) {
    if (comma) body.append(',');
    comma = true;
    const shown = yield* ports.presentation.wording(staged[i]!);
    const state = yield* row.value('state');
    const detail = yield* row.detail();
    const fields = viewRow.parse(
      viewRowFields(
        definition,
        ref,
        ref.unread,
        shown.title,
        state,
        detail,
        shown.placeLabel,
      ),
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
    for (const [property, { value, display }] of shown.properties) {
      if (!first) body.append(',');
      first = false;
      if (value.state === 'set') {
        // Validate the fixed slots while encoding the possibly large value
        // incrementally instead of cloning it with z.json.
        const checked = viewProperty.parse(
          propertyRecord(property, { ...value, value: null }, display),
        );
        body.append(
          JSON.stringify({
            property: checked.property,
            state: checked.state,
            stale: value.stale,
            ...display,
          }).slice(0, -1),
        );
        body.append(',"value":');
        yield* encodeJson(body, value.value);
        body.append('}');
      } else {
        yield* encodeJson(
          body,
          viewProperty.parse(propertyRecord(property, value, display)),
        );
      }
      yield;
    }
    body.append(']}');
  }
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

function* safeCheckTitle(value: string): Generator<void, string | undefined> {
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
    const cleaned = safeCheckTitle(value.value);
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
  final: (check: RestViewRead['finalize']) => void,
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
  const authors = new Set<string>();
  const byId = new Map<string, Entry>();
  let firstEligiblePlace: string | undefined;
  let firstEligibleTimestamp: string | undefined;
  const stage = (id: string) => {
    stats.slotReads++;
    const slot = previewMessageSlot(db(), binding, id);
    if (slot) {
      const { bytes, at, place, timestamp, author } = slot;
      if (author) {
        const identity = JSON.parse(author) as {
          sourceId: string;
          identifier: string;
        };
        if (identity?.sourceId === binding.sourceId)
          authors.add(identity.identifier);
      }
      firstEligiblePlace ??= place;
      firstEligibleTimestamp ??= timestamp;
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
  let firstPlace: string | undefined;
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
          firstPlace ??= candidate.place ?? undefined;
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
  const firstId = values ? values.firstEligible : entries[0]?.id;
  const lead = {
    id: firstId,
    place: values ? values.leadPlace : (firstEligiblePlace ?? firstPlace),
  };
  const pinNames = new Set([
    ...savedDefinition(saved).pinnedPreviewProperties,
    ...defaultPreviewDetails,
  ]);
  const orderedAsk = pinNames.delete('topAsk');
  pinNames.delete('whyHeadline');
  pinNames.delete('title');
  const pinValues = new Map<string, ViewValue>();
  for (const name of new Set(['title', ...pinNames]))
    pinValues.set(name, values ? values.value(name) : yield* row.value(name));
  const presenter = ports.presentation.presenter!;
  const wordingResolver = referenceResolution(db, binding, undefined, {
    lookup: () => stats.referenceBatches++,
    queried: () => stats.referenceSql++,
    names: presenter.names,
  });
  const project = headerProjection(
    wordingResolver,
    presenter.names,
    authors,
    () => {
      stats.referenceSql++;
    },
  );
  const title = pinValues.get('title');
  const checked = values ? undefined : yield* row.checkedAttention();
  const detail =
    checked?.current && checked.hasSupport ? checked.detail : undefined;
  const asks = values
    ? null
    : yield* readPreviewAsks(db, binding, address, (entries) =>
        project(
          entries.map(({ askId, text, descriptionFormat }) => ({
            key: askId,
            text,
            normalized: descriptionFormat === 'normalized-v1',
          })),
        ),
      );
  const headlineAsk =
    asks?.state === 'set'
      ? asks.value.find(({ id }) => id === asks.headlineAskId)
      : undefined;
  const wording = yield* project([
    ...(title?.state === 'set' && typeof title.value === 'string'
      ? [{ key: 'title', text: title.value }]
      : []),
    ...(detail && detail.state !== 'pending' && detail.headline
      ? [{ key: 'why', text: detail.headline }]
      : []),
  ]);
  if (firstId) stats.bodyReads++;
  const [staged] = yield* ports.presentation.stage(
    [
      {
        ref,
        lead,
        reconstructed: !!values,
        previewTitle: wording.get('title') ?? null,
        value: (name) => pinValues.get(name) ?? pending(),
      },
    ],
    [...pinNames],
  );
  const shown = yield* ports.presentation.wording(staged!, true);
  const why = wording.get('why');
  if (detail?.state === 'pending')
    shown.properties.set('whyHeadline', { value: pending() });
  else if (detail && (why || !detail.headline))
    shown.properties.set('whyHeadline', {
      value: known(why ?? null, detail.state === 'stale'),
    });
  if (orderedAsk && asks)
    shown.properties.set('topAsk', {
      value:
        asks.state === 'pending'
          ? pending()
          : known(headlineAsk?.text ?? null, asks.stale),
    });
  const place = presenter.place(lead);
  const native = presenter.leadNative(lead);
  const link =
    place && native && firstId
      ? slackOriginalUrl(native, firstEligibleTimestamp ?? '')
      : null;
  const meta = previewBody
    .omit({ messages: true, pins: true, places: true })
    .parse({
      itemRef: wire(ref),
      title: shown.title,
      marker,
      place: place?.name ?? null,
      asks,
      attention:
        detail && (detail.state === 'pending' || why)
          ? {
              ...detail,
              ...(detail.state !== 'pending' && { headline: why }),
              topAsk:
                detail.topAsk?.id === headlineAsk?.id
                  ? (headlineAsk ?? null)
                  : null,
            }
          : null,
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
  let pinComma = false;
  for (const [property, { value, display }] of shown.properties) {
    if (
      value.state === 'pending' &&
      (value.pendingReason === 'withdrawn' ||
        (!['topAsk', 'whyHeadline'].includes(property) &&
          (values || storedViewProperties.get(property)?.origin !== 'model')))
    )
      continue;
    let safe = value;
    if (
      value.state === 'set' &&
      property !== 'summary' &&
      typeof value.value === 'string' &&
      storedViewProperties.get(property)?.kind === 'text'
    ) {
      const wording = yield* generatedWording(value);
      if (wording === undefined) continue;
      safe = { ...value, value: wording };
    }
    if (pinComma) body.append(',');
    pinComma = true;
    yield* encodeJson(
      body,
      viewProperty.parse(propertyRecord(property, safe, display)),
    );
  }
  body.append('],"messages":[');
  const identity = optionalExpired()
    ? undefined
    : readSlackSource(db())?.identity;
  const workspace = identity?.workspaceId;
  const artwork = identity?.grantedScopes.includes('emoji:read')
    ? previewArtwork(db, binding)
    : undefined;
  if (artwork)
    final((snapshot, data) => {
      const approved = artwork.final(snapshot);
      return approved.length
        ? [
            data.subarray(0, -1),
            Buffer.from(',"emoji":' + JSON.stringify(approved) + '}'),
          ]
        : [data];
    });
  yield;
  const resolver = referenceResolution(db, binding, workspace, {
    lookup: () => stats.referenceBatches++,
    queried: () => stats.referenceSql++,
    names: presenter.names,
    ...(artwork && { artwork }),
    preview: { queried: () => stats.containingPlaceSql++ },
  });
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

function* prepareEmojiReply(
  db: () => ReadDatabase,
  body: RestBody,
  binding: ConversationBinding | undefined,
  viewId: string,
  id: string,
  corrections: BrowseCohorts,
  input: PreviewEmojiInput,
  final: (check: RestViewRead['finalize']) => void,
): Generator<void, 200 | 404> {
  const notFound = function* () {
    yield* encodeJson(body, errorReply('not_found').body);
    return 404 as const;
  };
  if (!binding || !validRow.test(id) || !savedView(db(), viewId, viewOwner))
    return yield* notFound();
  const address = id.slice(2);
  let restored: Set<string> | undefined;
  for (const replacements of corrections.values())
    for (const replacement of replacements) {
      if (replacement.address === address) {
        restored = new Set();
        for (const member of replacement.members) {
          restored.add(member);
          yield;
        }
      }
      yield;
    }
  if (!restored) {
    if (
      corrections.has(address) ||
      !conversationViewHasRow(db(), binding, address)
    )
      return yield* notFound();
    let after = -1;
    for (;;) {
      const page = conversationViewCandidatePage(db(), binding, address, after);
      yield;
      if (page.some((entry) => entry.id !== null)) break;
      if (page.length < 32) return yield* notFound();
      after = page.at(-1)!.ordinal;
    }
  }
  const ids = [...new Set(input.entries.map((entry) => entry.messageId))];
  const allowed =
    restored ??
    new Set(
      db()
        .all<{ id: string }>(
          sql`
    SELECT member.message_id AS id FROM json_each(${JSON.stringify(ids)}) AS id
    CROSS JOIN conversation_projected_members AS member ON member.message_id = id.value
      AND member.viewer = ${binding.viewer} AND member.address = ${address}
  `,
        )
        .map(({ id }) => id),
    );
  yield;
  const parsed = new Map<string, ReturnType<typeof parseDisplayBody>>();
  for (const message of ids) {
    if (!allowed.has(message)) continue;
    const pair = previewMessageInput(db(), binding, message);
    if (pair)
      parsed.set(message, parseDisplayBody(pair.markdown, pair.clipped, true));
    yield;
  }
  const candidates = emojiCandidates(input, parsed);
  body.append('{"pictures":[]}');
  final((snapshot) => [
    Buffer.from(
      JSON.stringify(releasePreviewEmoji(snapshot, binding, candidates)),
    ),
  ]);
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
  emoji?: PreviewEmojiInput,
  basis?: BrowseProofBasis,
  checkPreparation: () => void = () => {},
): RestViewRead {
  const now = Date.now();
  let status: 200 | 404 = 200;
  let finalize: RestViewRead['finalize'];
  const final = (check: RestViewRead['finalize']) => {
    finalize = check;
  };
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
    let certified: Map<string, { total: number; unread: number }> | undefined;
    if (
      basis &&
      previewId === undefined &&
      browseInputRevision(db()) !== undefined
    ) {
      try {
        for (;;) {
          try {
            if (basis.step(db(), 'directory', checkPreparation)) break;
          } catch (error) {
            if (!(error instanceof BrowseProofPending)) throw error;
          }
          yield;
        }
        certified = new Map(
          viewIds.map((id) => [
            id,
            basis.count(
              db(),
              id,
              () => {},
              () => false,
            ),
          ]),
        );
      } catch (error) {
        // A corrected snapshot is responsive recovery, not certification of
        // the stale placement. Its cohorts are counted on the original path.
        if (!(error instanceof UnprovedBrowseProjection)) throw error;
      }
    }
    const corrections: BrowseCohorts =
      ports.binding && !certified
        ? yield* resolveBrowseCohorts(
            db,
            ports.binding,
            previewId?.slice(2),
            report,
          )
        : new Map();
    if (previewId !== undefined) {
      if (emoji) {
        status = yield* prepareEmojiReply(
          db,
          body,
          ports.binding,
          selected!,
          previewId,
          corrections,
          emoji,
          final,
        );
        return;
      }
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
        final,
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
            yield* ports.prove(ref);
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
          let comma = false;
          const ordered = yield* sortInputs(inputs, (a, b) =>
            order(definition, liveCatalog, a, b),
          );
          for (const batch of chunks(ordered)) {
            const staged = [];
            for (const input of batch) {
              const replacement = input.replacement;
              const row: RestRow = replacement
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
              staged.push({
                ref: { ...input.ref, unread: input.unread },
                row,
                ...(replacement && {
                  reconstructed: true,
                  lead: {
                    id: replacement.firstEligible,
                    place: replacement.leadPlace,
                  },
                }),
              });
              if (grouping)
                yield* grouping.add(
                  input.ref,
                  yield* row.value(definition.group!),
                  ports.referenceName,
                );
            }
            yield* encodeRows(body, ports, definition, staged, comma);
            comma = true;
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
        for (const batch of chunks(page)) {
          const staged = [];
          const comma = total > 0;
          const leads = render ? yield* ports.proveLeads(batch) : undefined;
          const rows = render
            ? yield* ports.prepareRows(
                batch.map(({ itemKind, itemId }) => ({ itemKind, itemId })),
                [
                  'title',
                  'state',
                  ...definition.rowProperties,
                  ...(definition.group ? [definition.group] : []),
                ],
              )
            : undefined;
          for (const ref of batch) {
            if (!render) yield* ports.prove(ref);
            if (render) {
              const row = rows!.get(ref.itemId)!;
              staged.push({ ref, row, lead: leads!.get(ref.itemId.slice(2))! });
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
          if (render) yield* encodeRows(body, ports, definition, staged, comma);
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
          : (certified?.get(id) ?? (yield* members(entry.definition, false)));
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
    ...(previewId !== undefined && {
      finalize: (db: ReadDatabase, data: Buffer) =>
        finalize?.(db, data) ?? [data],
    }),
    status: () => status,
    expired: () => dateChanged?.(Date.now()) ?? false,
  };
}
