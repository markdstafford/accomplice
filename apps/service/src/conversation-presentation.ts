import {
  conversationLeadBlocks,
  type ConversationBinding,
} from '@accomplice/conversations';
import {
  clipExcerpt,
  displayBodyBytes,
  parseDisplayBody,
  projectDisplayBody,
  sameExcerptContent,
} from '@accomplice/markdown';
import type { ItemRef } from '@accomplice/properties';
import type { ReadDatabase } from '@accomplice/store';
import type { ViewValue } from '@accomplice/views';
import { chunks, displayNames } from './display-names.js';
import { referenceResolution } from './reference-resolution.js';
import { previewMessageInputs } from './view-cohort.js';

export interface Lead {
  id?: string | undefined;
  place?: string | undefined;
}

export interface Excerpt {
  title: string;
  summary: string;
}

export function* conversationLeads(
  db: () => ReadDatabase,
  binding: ConversationBinding,
  addresses: readonly string[],
): Generator<void, Map<string, Lead>> {
  const leads = new Map<string, Lead>();
  for (const batch of chunks(new Set(addresses))) {
    let cursors = batch.map((address) => ({ address, after: -1 }));
    while (cursors.length) {
      const page = conversationLeadBlocks(db(), binding, cursors);
      yield;
      cursors = [];
      for (const { address, after, count, eligible, firstPlace } of page) {
        const lead = leads.get(address) ?? {};
        lead.place ??= firstPlace ?? undefined;
        if (eligible !== null) {
          const [id, place] = JSON.parse(eligible) as [string, string];
          lead.id = id;
          lead.place = place;
        } else if (count === 32) cursors.push({ address, after });
        leads.set(address, lead);
      }
    }
  }
  return leads;
}

export function* generatedWording(
  value: ViewValue | undefined,
): Generator<void, string | undefined> {
  if (
    value?.state !== 'set' ||
    typeof value.value !== 'string' ||
    value.value.length > displayBodyBytes ||
    Buffer.byteLength(value.value) > displayBodyBytes
  )
    return;
  const display = parseDisplayBody(value.value);
  yield;
  const safe = yield* projectDisplayBody(display);
  return safe.shortened ? undefined : safe.text || undefined;
}

export function presentationExcerpt(
  text: string,
  clipped: boolean,
): Excerpt | undefined {
  if (!text) return;
  return {
    title: clipExcerpt(text, 100, clipped),
    summary: clipExcerpt(text, 160, clipped),
  };
}

export function summaryFallback(excerpt: Excerpt | undefined, title: string) {
  const summary = excerpt?.summary;
  return summary && !sameExcerptContent(summary, title) ? summary : undefined;
}

export function conversationPresentation(
  db: () => ReadDatabase,
  binding: ConversationBinding,
  names = displayNames(db, binding),
) {
  const resolver = referenceResolution(db, binding, undefined, { names });
  const excerpts = new Map<string, Excerpt | undefined>();
  const inputs = new Map<
    string,
    NonNullable<ReturnType<typeof previewMessageInputs>[number]>
  >();
  function* load(leads: Iterable<Lead>, needExcerpt = true) {
    const ids = new Set<string>();
    const places = new Set<string>();
    for (const { id, place } of leads) {
      if (needExcerpt && id && !inputs.has(id)) ids.add(id);
      if (place) places.add(place);
    }
    for (const chunk of chunks(ids)) {
      // When a pair is absent, keep its (separately proved) containing place.
      for (const input of previewMessageInputs(db(), binding, chunk, false))
        inputs.set(input.key, input);
      yield;
    }
    for (const { id } of leads) {
      const place = id && inputs.get(id)?.containingPlace;
      if (place) places.add(place.identifier);
    }
    yield* names.loadPlaces(places, 'native');
    if (!needExcerpt) return;
    const wanted = new Set<string>();
    for (const { id } of leads) if (id && !excerpts.has(id)) wanted.add(id);
    yield* resolver.project(
      [...wanted].map((id) => inputs.get(id)),
      ({ key, text }) => {
        const clipped = !!inputs.get(key)?.clipped;
        excerpts.set(key, presentationExcerpt(text, clipped));
      },
      undefined,
      undefined,
      true,
    );
  }
  const excerpt = ({ id }: Lead) => (id ? excerpts.get(id) : undefined);
  const leadNative = ({ id, place }: Lead) =>
    (id ? inputs.get(id)?.containingPlace?.identifier : undefined) ?? place;
  const place = (lead: Lead) => {
    const native = leadNative(lead);
    return native ? names.containing.get(native) : undefined;
  };
  const dm = (lead: Lead) => {
    const shown = place(lead);
    const kind = shown && names.placeRows.get(shown.key)?.kind;
    return kind === 'dm' || kind === 'group-dm' ? shown : undefined;
  };
  return { names, load, excerpt, place, dm, leadNative };
}

export const namedPropertyKinds = new Map<string, string>([
  ['places', 'source-place'],
  ['participants', 'participant'],
  ['topics', 'topic'],
]);

export function propertyRefs(property: string, value: ViewValue): ItemRef[] {
  const kind = namedPropertyKinds.get(property);
  if (!kind || value.state !== 'set') return [];
  return (Array.isArray(value.value) ? value.value : [value.value]).flatMap(
    (v: unknown) => {
      if (
        !v ||
        typeof v !== 'object' ||
        !('itemKind' in v) ||
        v.itemKind !== kind ||
        !('itemId' in v) ||
        typeof v.itemId !== 'string'
      )
        return [];
      return [{ itemKind: kind, itemId: v.itemId }];
    },
  );
}
