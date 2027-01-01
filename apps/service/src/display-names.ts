import { and, eq, inArray } from 'drizzle-orm';
import {
  currentConversationPlaces,
  type ConversationBinding,
} from '@accomplice/conversations';
import { clipExcerpt, safeReferenceWording } from '@accomplice/markdown';
import { referenceAccountLabels } from '@accomplice/participants';
import { sourceAccounts } from '@accomplice/sources';
import type { ReadDatabase } from '@accomplice/store';
import type { PreviewPlace } from '@accomplice/contract';

export type PlaceRow = ReturnType<typeof currentConversationPlaces>[number];
export const displayChunk = 32;
export function* chunks<T>(values: Iterable<T>): Generator<T[]> {
  let chunk: T[] = [];
  for (const value of values) {
    chunk.push(value);
    if (chunk.length === displayChunk) {
      yield chunk;
      chunk = [];
    }
  }
  if (chunk.length) yield chunk;
}

export const safeDisplayName = (value: string | null | undefined) =>
  (value &&
    clipExcerpt(
      safeReferenceWording(value.slice(0, 768))
        .replace(/[\s\p{Cc}]+/gu, ' ')
        .trim(),
      256,
    )) ||
  undefined;
export function displayLabels(values: Iterable<string | undefined>) {
  const names: string[] = [];
  let more = 0;
  for (const value of values) {
    if (!value) continue;
    if (names.length < 2) names.push(value);
    else more++;
  }
  if (names.length) return { names, more };
}

export const labelList = ({
  names,
  more,
}: NonNullable<ReturnType<typeof displayLabels>>) =>
  names.join(', ') + (more ? ' +' + more : '');
export const slackPlaceUrl = (id: string) =>
  /^[A-Z0-9]{1,32}$/.test(id) ? 'https://app.slack.com/archives/' + id : null;

export function groupHandles(name: string | null) {
  if (!name || name.length > 1024 || !name.startsWith('mpdm-')) return;
  const body = /^(.*)-\d+$/.exec(name.slice(5))?.[1];
  const handles = body?.split('--');
  if (
    !handles ||
    handles.length < 2 ||
    handles.length > 32 ||
    handles.some((handle) => !/^[A-Za-z0-9._-]+$/.test(handle))
  )
    return;
  return handles;
}

export type NamedAccount = {
  id: string;
  identifier: string;
  label: string | undefined;
};
export type FormerAccount = {
  id: string;
  identifier: string;
  handle: string | null;
  account?: NamedAccount | undefined;
};

export function displayNames(
  db: () => ReadDatabase,
  binding: ConversationBinding,
  queried?: () => void,
  former?: ReadonlyMap<string, FormerAccount>,
  parseHandles = groupHandles,
) {
  const opaque = new Map<string, NamedAccount | undefined>();
  const native = new Map<string, NamedAccount | undefined>();
  const handles = new Map<string, string | undefined>();
  const places = new Map<string, PreviewPlace | undefined>();
  const containing = new Map<string, PreviewPlace | undefined>();
  const placeRows = new Map<string, PlaceRow>();
  if (former)
    for (const record of former.values()) {
      opaque.set(record.id, record.account);
      native.set(record.identifier, record.account);
    }
  const formerHandles = new Map<string, string[]>();
  if (former)
    for (const { id, handle } of former.values()) {
      if (handle === null) continue;
      const ids = formerHandles.get(handle) ?? [];
      ids.push(id);
      formerHandles.set(handle, ids);
    }

  function* accounts(
    ids: Iterable<string>,
    key: 'native' | 'opaque',
    query = queried,
  ) {
    const map = key === 'native' ? native : opaque;
    for (const chunk of chunks(
      [...new Set(ids)].filter((id) => !map.has(id)),
    )) {
      for (const id of chunk) map.set(id, undefined);
      for (const row of referenceAccountLabels(
        db(),
        binding.sourceId,
        binding.viewer,
        chunk,
        key,
        query,
      )) {
        const account = { ...row, label: safeDisplayName(row.label) };
        native.set(row.identifier, account);
        opaque.set(row.id, account);
      }
      yield;
    }
  }

  /** Count ambiguity before checking display permission, but only among
   * native identities witnessed by this readable conversation. */
  function* cohortHandles(authors: ReadonlySet<string>, query = queried) {
    const result = new Map<string, string | undefined>();
    for (const chunk of chunks(authors)) {
      query?.();
      const rows = db()
        .select({
          handle: sourceAccounts.handle,
          identifier: sourceAccounts.identifier,
        })
        .from(sourceAccounts)
        .where(
          and(
            eq(sourceAccounts.sourceId, binding.sourceId),
            inArray(sourceAccounts.identifier, chunk),
          ),
        )
        .all();
      for (const { handle, identifier } of rows)
        if (handle)
          result.set(handle, result.has(handle) ? undefined : identifier);
      yield;
    }
    return result;
  }

  type HandleRow = { handle: string | null; id: string };
  function seedHandles(keys: Iterable<string>, current: readonly HandleRow[]) {
    const chunk = [...keys];
    const wanted = new Set(chunk);
    const found = former
      ? [
          ...current.filter(({ id }) => !former.has(id)),
          ...chunk.flatMap((handle) =>
            (formerHandles.get(handle) ?? []).map((id) => ({ handle, id })),
          ),
        ]
      : current;
    const seen = new Set<string>();
    for (const handle of chunk) handles.set(handle, undefined);
    for (const { handle, id } of found) {
      if (handle === null || !wanted.has(handle)) continue;
      handles.set(handle, seen.has(handle) ? undefined : id);
      seen.add(handle);
    }
  }

  function* loadHandles(wanted: Iterable<string>) {
    for (const chunk of chunks(
      new Set([...wanted].filter((key) => !handles.has(key))),
    )) {
      queried?.();
      const current = db()
        .select({ handle: sourceAccounts.handle, id: sourceAccounts.id })
        .from(sourceAccounts)
        .where(
          and(
            eq(sourceAccounts.sourceId, binding.sourceId),
            inArray(sourceAccounts.handle, chunk),
          ),
        )
        .all();
      seedHandles(chunk, current);
      yield;
    }
  }

  function* remember(rows: readonly PlaceRow[]) {
    const groups = new Map<string, readonly string[]>();
    const peers = new Set<string>();
    const wanted = new Set<string>();
    for (const row of rows) {
      placeRows.set(row.id, row);
      if (row.kind === 'dm' && row.dmPeer && row.dmPeer !== binding.viewer)
        peers.add(row.dmPeer);
      if (row.kind === 'group-dm') {
        const keys = parseHandles(row.name);
        if (keys) {
          groups.set(row.id, keys);
          for (const handle of keys)
            if (!handles.has(handle)) wanted.add(handle);
        }
      }
    }
    // Count matches before the account admission read, so a denied duplicate
    // cannot make another account appear uniquely identified.
    yield* loadHandles(wanted);
    const groupIds = new Set<string>();
    for (const keys of groups.values())
      for (const key of keys) {
        const id = handles.get(key);
        if (id) groupIds.add(id);
      }
    yield* accounts(peers, 'native');
    yield* accounts(groupIds, 'opaque');
    for (const row of rows) {
      let name: string | undefined;
      if (row.kind === 'dm') {
        name =
          row.dmPeer === binding.viewer
            ? 'Note to self'
            : native.get(row.dmPeer ?? '')?.label;
        name ??= 'Direct message';
      } else if (row.kind === 'group-dm') {
        const members = new Set(
          (groups.get(row.id) ?? []).map((key) => handles.get(key)),
        );
        const labels = displayLabels(
          [...members].map((id) => {
            const account = id && opaque.get(id);
            return account && account.identifier !== binding.viewer
              ? account.label
              : undefined;
          }),
        );
        name = labels ? labelList(labels) : 'Direct message';
      } else {
        const channel = safeDisplayName(row.name)?.replace(/^#+\s*/u, '');
        if (channel) name = '#' + channel;
      }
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
  }

  function* loadPlaces(
    ids: Iterable<string>,
    key: 'native' | 'opaque',
    queriedPlace = queried,
  ) {
    const map = key === 'native' ? containing : places;
    for (const chunk of chunks(
      [...new Set(ids)].filter((id) => !map.has(id)),
    )) {
      queriedPlace?.();
      for (const id of chunk) map.set(id, undefined);
      yield* remember(currentConversationPlaces(db(), binding, chunk, key));
      yield;
    }
  }

  return {
    accounts,
    native,
    opaque,
    places,
    containing,
    placeRows,
    loadPlaces,
    remember,
    seedHandles,
    cohortHandles,
  };
}

export function finish<T>(steps: Generator<void, T>, check?: () => void): T {
  for (;;) {
    check?.();
    const step = steps.next();
    if (step.done) return step.value;
  }
}
