import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  currentConversationBinding,
  currentConversationPlace,
  currentConversationPlaces,
} from '@accomplice/conversations';
import {
  displayBodyBytes,
  parseDisplayBody,
  projectDisplayExcerpt,
} from '@accomplice/markdown';
import { type Participants } from '@accomplice/participants';
import { readStoredProperties, type ItemRef } from '@accomplice/properties';
import { sourceAccounts, type CommonRecords } from '@accomplice/sources';
import {
  previewWordingChange,
  previewContentChange,
  type ApplicationDatabase,
  type DatabaseTransaction,
} from '@accomplice/store';
import { viewTopicAssignments, type Topics } from '@accomplice/topics';
import {
  known,
  pending,
  savedDefinition,
  savedViews,
  viewChange,
  viewIds,
  viewOwner,
  type ViewProjectionWriter,
} from '@accomplice/views';
import {
  conversationLeads,
  generatedWording,
  presentationExcerpt,
  propertyRefs,
  summaryFallback,
} from './conversation-presentation.js';
import {
  chunks,
  displayLabels,
  displayNames,
  finish,
  groupHandles,
  type FormerAccount,
  type PlaceRow,
} from './display-names.js';
import { previewMessageInputs } from './view-cohort.js';
import {
  authorizedReferenceName,
  conversationViewReads,
  propertyDisplayNames,
  storedViewProperties,
  viewMaterial,
} from './view-reads.js';

type LabelChange = { before: string | undefined; after: string | undefined };
const refKey = ({ itemKind, itemId }: ItemRef) => itemKind + ':' + itemId;
const item = (itemId: string): ItemRef => ({
  itemKind: 'conversation',
  itemId,
});
const placeRef = (itemId: string): ItemRef => ({
  itemKind: 'source-place',
  itemId,
});
const typeFor = {
  places: 'source-place',
  participants: 'participant',
  topics: 'topic',
} as const;

/** Only references that can have come from an exact source token are parsed.
 * This lexical test is an optimization, never permission or reference proof. */
function possibleReference(
  markdown: string,
  accounts: ReadonlyMap<string, unknown>,
  places: ReadonlyMap<string, unknown>,
) {
  for (const [, kind, id] of markdown.matchAll(
    /accomplice:\/\/(accounts|places)\/([A-Za-z0-9_-]+)/g,
  ))
    if (kind === 'accounts' ? accounts.has(id!) : places.has(id!)) return true;
  return false;
}

export interface NameDiscoverySample {
  candidates: number;
  prefixes: number;
  parsedBytes: number;
  fields: number;
  elapsed: number;
}

export function attachViewLabelWrites(
  database: ApplicationDatabase,
  writer: ViewProjectionWriter,
  records: CommonRecords,
  participants?: Participants,
  topics?: Topics,
  measured?: (sample: NameDiscoverySample) => void,
) {
  type Binding = NonNullable<ReturnType<typeof currentConversationBinding>>;
  type Capture = {
    binding: Binding;
    accounts: Map<string, FormerAccount>;
    places: Map<string, PlaceRow | undefined>;
    refs: Map<
      string,
      {
        target: ItemRef;
        label: string | undefined;
        heading: string | undefined;
        compared?: boolean;
      }
    >;
  };
  const captured = new WeakMap<DatabaseTransaction, Capture>();
  function capture(tx: DatabaseTransaction) {
    let state = captured.get(tx);
    if (!state) {
      const binding = currentConversationBinding(tx.db);
      if (!binding) return;
      state = {
        binding,
        accounts: new Map(),
        places: new Map(),
        refs: new Map(),
      };
      captured.set(tx, state);
    }
    return state;
  }
  function account(
    tx: DatabaseTransaction,
    record: Omit<FormerAccount, 'account'> & { sourceId: string },
  ) {
    const state = capture(tx);
    if (
      !state ||
      state.binding.sourceId !== record.sourceId ||
      state.accounts.has(record.id)
    )
      return;
    const names = displayNames(() => tx.db, state.binding);
    finish(names.accounts([record.id], 'opaque'));
    state.accounts.set(record.id, {
      id: record.id,
      identifier: record.identifier,
      handle: record.handle,
      account: names.opaque.get(record.id),
    });
  }
  records.beforeAccountNameWrite(account);
  participants?.beforeReferenceLabelWrite(account);
  records.beforePlaceHeadingWrite((tx, id) => {
    const state = capture(tx);
    if (state && !state.places.has(id))
      state.places.set(
        id,
        currentConversationPlace(tx.db, state.binding, id, 'opaque'),
      );
  });
  const reference =
    (itemKind: 'participant' | 'topic') =>
    (tx: DatabaseTransaction, itemId: string) => {
      const state = capture(tx);
      if (!state) return;
      const target = { itemKind, itemId };
      const key = refKey(target);
      if (state.refs.has(key)) return;
      const labels = propertyDisplayNames(
        () => tx.db,
        state.binding,
        displayNames(() => tx.db, state.binding, undefined, state.accounts),
      );
      finish(labels.load([target]));
      state.refs.set(key, {
        target,
        label: labels.get(target),
        heading: authorizedReferenceName(tx.db, target),
        compared: true,
      });
    };
  participants?.beforeNameWrite(reference('participant'));
  topics?.beforeNameWrite(reference('topic'));

  database.finalizeChanges((tx, entries) => {
    const state = captured.get(tx);
    const db = tx.db;
    const binding = state && currentConversationBinding(db);
    if (
      !state ||
      !binding ||
      binding.sourceId !== state.binding.sourceId ||
      binding.viewer !== state.binding.viewer
    )
      return;
    const parsedGroups = new Map<
      string | null,
      ReturnType<typeof groupHandles>
    >();
    const parseGroup = (name: string | null) => {
      if (!parsedGroups.has(name)) parsedGroups.set(name, groupHandles(name));
      return parsedGroups.get(name);
    };
    const nowNames = displayNames(
      () => db,
      binding,
      undefined,
      undefined,
      parseGroup,
    );
    const oldNames = displayNames(
      () => db,
      binding,
      undefined,
      state.accounts,
      parseGroup,
    );
    finish(nowNames.accounts(state.accounts.keys(), 'opaque'));
    const accountChanges = new Map<string, LabelChange>();
    const nativeChanges = new Set<string>();
    const handleChanges = new Set<string>();
    for (const batch of chunks(state.accounts.keys())) {
      const after = new Map(
        db
          .select({
            id: sourceAccounts.id,
            handle: sourceAccounts.handle,
          })
          .from(sourceAccounts)
          .where(
            and(
              eq(sourceAccounts.sourceId, binding.sourceId),
              inArray(sourceAccounts.id, batch),
            ),
          )
          .all()
          .map((row) => [row.id, row.handle]),
      );
      for (const id of batch) {
        const prior = state.accounts.get(id)!;
        const before = prior.account?.label;
        const label = nowNames.opaque.get(id)?.label;
        if (before !== label) {
          accountChanges.set(id, { before, after: label });
          nativeChanges.add(prior.identifier);
        }
        const handle = after.get(id) ?? null;
        if (prior.handle !== handle || before !== label) {
          if (prior.handle) handleChanges.add(prior.handle);
          if (handle) handleChanges.add(handle);
        }
      }
    }
    const placeIds = new Set(state.places.keys());
    if (nativeChanges.size || handleChanges.size) {
      for (const row of db.all<{
        id: string;
        kind: string;
        name: string | null;
      }>(sql`
        SELECT p.id, p.type AS kind, p.name FROM source_places AS p
        JOIN source_place_access AS access ON access.source_id = p.source_id AND access.place = p.identifier
          AND access.viewer = ${binding.viewer} AND access.visible = 1
        WHERE p.source_id = ${binding.sourceId} AND NOT p.removed
          AND ((p.type = 'group-dm' AND ${handleChanges.size} > 0)
            OR (p.type = 'dm' AND p.dm_peer IN (SELECT value FROM json_each(${JSON.stringify([...nativeChanges])}))))
      `)) {
        if (
          row.kind !== 'group-dm' ||
          parseGroup(row.name)?.some((handle) => handleChanges.has(handle))
        )
          placeIds.add(row.id);
      }
    }
    const currentPlaces = [...chunks(placeIds)].flatMap((ids) =>
      currentConversationPlaces(db, binding, ids),
    );
    const byPlaceId = new Map(currentPlaces.map((row) => [row.id, row]));
    const oldPlaces = [...placeIds].flatMap((id) => {
      const row = state.places.has(id)
        ? state.places.get(id)
        : byPlaceId.get(id);
      return row ? [row] : [];
    });
    const handles = new Set(
      [...currentPlaces, ...oldPlaces].flatMap((row) =>
        row.kind === 'group-dm' ? (parseGroup(row.name) ?? []) : [],
      ),
    );
    if (handles.size) {
      const directory = db
        .select({ id: sourceAccounts.id, handle: sourceAccounts.handle })
        .from(sourceAccounts)
        .where(eq(sourceAccounts.sourceId, binding.sourceId))
        .all()
        .filter(({ handle }) => handle && handles.has(handle));
      nowNames.seedHandles(handles, directory);
      oldNames.seedHandles(handles, directory);
    }
    for (const id of placeIds) nowNames.places.set(id, undefined);
    finish(nowNames.remember(currentPlaces));
    // One old snapshot within the mutation; the resolver never reads past this commit.
    finish(oldNames.remember(oldPlaces));
    const placeChanges = new Map<string, LabelChange>();
    const changedPlacesByNative = new Map<
      string,
      { dm: boolean; id: string }
    >();
    const propertyChanges = new Map<string, LabelChange>();
    for (const id of placeIds) {
      const before = oldNames.places.get(id)?.name;
      const after = nowNames.places.get(id)?.name;
      if (before === after) continue;
      const row = nowNames.placeRows.get(id) ?? oldNames.placeRows.get(id)!;
      const change = { before, after };
      placeChanges.set(id, change);
      propertyChanges.set(refKey(placeRef(id)), change);
      changedPlacesByNative.set(row.identifier, {
        dm: row.kind === 'dm' || row.kind === 'group-dm',
        id,
      });
      writer.referenceHeadingChanged(tx, placeRef(id));
    }
    if (accountChanges.size) {
      // Account overrides can change wording without a participant-name write.
      for (const { id } of db.all<{ id: string }>(sql`
        SELECT id FROM participant_views WHERE viewer = 'local' AND retired_at IS NULL
          AND name_account IN (SELECT value FROM json_each(${JSON.stringify([...accountChanges.keys()])}))
      `)) {
        const target = { itemKind: 'participant', itemId: id };
        if (!state.refs.has(refKey(target)))
          state.refs.set(refKey(target), {
            target,
            heading: undefined,
            label: undefined,
          });
      }
    }
    const nextLabels = propertyDisplayNames(() => db, binding, nowNames);
    const priorLabels = propertyDisplayNames(() => db, binding, oldNames);
    const refs = [...state.refs.values()].map(({ target }) => target);
    finish(nextLabels.load(refs));
    finish(priorLabels.load(refs));
    for (const [key, { target, label, heading, compared }] of state.refs) {
      const before = compared ? label : priorLabels.get(target);
      const after = nextLabels.get(target);
      if (before !== after) propertyChanges.set(key, { before, after });
      if (compared && heading !== authorizedReferenceName(db, target))
        writer.referenceHeadingChanged(tx, target);
    }

    if (!accountChanges.size && !placeChanges.size && !propertyChanges.size)
      return;
    const start = performance.now();
    const sample = {
      candidates: 0,
      prefixes: 0,
      parsedBytes: 0,
      fields: 0,
      elapsed: 0,
    };
    const views = new Map(
      savedViews(db, viewOwner).map((view) => [view.id, savedDefinition(view)]),
    );
    const covered = new Set(
      entries.flatMap(({ kind, subjectId, data }) =>
        kind === viewChange && data.event === 'field'
          ? [data.view + ':' + subjectId]
          : [],
      ),
    );
    const changedKinds = new Set(
      [...propertyChanges.keys()].map((key) => key.slice(0, key.indexOf(':'))),
    );
    const required = Object.keys(typeFor).filter((name) =>
      changedKinds.has(typeFor[name as keyof typeof typeFor]),
    );
    const configuredViews = [...views]
      .filter(([, { rowProperties }]) =>
        required.some((name) => rowProperties.includes(name)),
      )
      .map(([id]) => id);
    const identifiers = [...accountChanges.keys(), ...placeChanges.keys()];
    const dmPlaces = [...changedPlacesByNative]
      .filter(([, { dm }]) => dm)
      .map(([identifier]) => identifier);
    const membership = sql`
      SELECT row.address, m.item_id AS itemId, m.view_id AS viewId
      FROM view_membership AS m
      CROSS JOIN conversation_projected_rows AS row
        ON row.viewer = ${binding.viewer} AND row.address = substr(m.item_id, 3)
      WHERE m.item_kind = 'conversation'
    `;
    // A small commit can skip proving and loading most leads. This is only a
    // superset filter: exact references, place and property proof, and displayed
    // wording are still checked below. Keep all view roles of each candidate.
    // Match conversationLeadBlocks eligibility before looking for a body; an
    // absent pair must not move the excerpt to a later message.
    const candidates =
      identifiers.length > 32
        ? membership
        : sql`
          WITH membership AS MATERIALIZED (${membership}),
          candidates AS (
            SELECT address FROM membership
            WHERE viewId IN (SELECT value FROM json_each(${JSON.stringify(configuredViews)}))
            ${
              identifiers.length
                ? sql`
              UNION ALL
              SELECT address FROM (SELECT DISTINCT address FROM membership) AS admitted
              WHERE EXISTS (
                SELECT 1 FROM source_message_bodies AS body
                WHERE body.message_id = (
                  SELECT message.id FROM conversation_projected_members AS member
                  CROSS JOIN source_messages AS message ON message.id = member.message_id
                  WHERE member.viewer = ${binding.viewer} AND member.address = admitted.address
                    AND member.ordinal > -1 AND message.source_id = ${binding.sourceId}
                    AND message.deleted = 0 AND message.original_missing = 0 AND EXISTS (
                      SELECT 1 FROM source_place_access AS access
                      WHERE access.source_id = message.source_id AND access.place = message.place_id
                        AND access.viewer = ${binding.viewer} AND access.visible = 1
                    )
                  ORDER BY member.ordinal LIMIT 1
                ) AND EXISTS (
                  SELECT 1 FROM json_each(${JSON.stringify(identifiers)}) AS changed
                  WHERE instr(substr(CAST(body.markdown AS BLOB), 1, ${displayBodyBytes}),
                    CAST(changed.value AS BLOB)) > 0
                )
              )`
                : sql``
            }
            ${
              dmPlaces.length
                ? sql`
              UNION ALL
              SELECT member.address FROM source_messages AS message
              CROSS JOIN conversation_projected_members AS member
                ON member.viewer = ${binding.viewer} AND member.message_id = message.id
              WHERE message.source_id = ${binding.sourceId} AND message.deleted = 0
                AND message.place_id IN (SELECT value FROM json_each(${JSON.stringify(dmPlaces)}))
              `
                : sql``
            }
          )
          SELECT itemId, viewId FROM membership
          WHERE address IN (SELECT address FROM candidates)
        `;
    const roles = new Map<string, string[]>();
    for (const { itemId, viewId } of db.all<{
      itemId: string;
      viewId: string;
    }>(candidates)) {
      if (!views.has(viewId)) continue;
      const list = roles.get(itemId) ?? [];
      list.push(viewId);
      roles.set(itemId, list);
    }
    sample.candidates = roles.size;
    const ports = conversationViewReads(db);
    for (const ids of chunks(roles.keys())) {
      const leads =
        accountChanges.size || placeChanges.size
          ? finish(
              conversationLeads(
                () => db,
                binding,
                ids.map((id) => id.slice(2)),
              ),
            )
          : undefined;
      const idsByMessage = new Map<string, string[]>();
      for (const [address, lead] of leads ?? []) {
        if (!lead.id) continue;
        const refs = idsByMessage.get(lead.id) ?? [];
        refs.push('r-' + address);
        idsByMessage.set(lead.id, refs);
      }
      const parsed = new Map<string, ReturnType<typeof parseDisplayBody>>();
      const clipped = new Map<string, boolean>();
      if (idsByMessage.size)
        for (const input of previewMessageInputs(db, binding, [
          ...idsByMessage.keys(),
        ])) {
          sample.prefixes++;
          if (!possibleReference(input.markdown, accountChanges, placeChanges))
            continue;
          const body = parseDisplayBody(input.markdown, input.clipped);
          if (
            ![...body.candidates.values()].some(({ id, kind }) =>
              kind === 'account'
                ? accountChanges.has(id)
                : kind === 'place' && placeChanges.has(id),
            )
          )
            continue;
          sample.parsedBytes += Buffer.byteLength(input.markdown);
          parsed.set(input.key, body);
          clipped.set(input.key, !!input.clipped);
        }
      const accountKeys = new Set<string>();
      const placeKeys = new Set<string>();
      for (const body of parsed.values())
        for (const { id, kind } of body.candidates.values()) {
          if (kind === 'account') accountKeys.add(id);
          if (kind === 'place') placeKeys.add(id);
        }
      finish(nowNames.accounts(accountKeys, 'opaque'));
      finish(nowNames.loadPlaces(placeKeys, 'opaque'));
      const values = new Map<
        string,
        Map<string, ReturnType<ReturnType<typeof ports.read>['value']>>
      >();
      for (const name of required) {
        const candidates = ids.filter((id) =>
          roles
            .get(id)
            ?.some((view) => views.get(view)?.rowProperties.includes(name)),
        );
        if (!candidates.length) continue;
        const def = storedViewProperties.get(name)!;
        const slots =
          name === 'topics'
            ? new Map(
                [
                  ...viewTopicAssignments(
                    db,
                    { ...binding, workspaceId: binding.workspaceId ?? '' },
                    candidates.map((id) => id.slice(2)),
                  ),
                ].map(([id, value]) => [
                  'r-' + id,
                  { effective: known(value) },
                ]),
              )
            : readStoredProperties(
                db,
                candidates.map(item),
                def,
                viewMaterial,
                true,
              );
        const refs: ItemRef[] = [];
        for (const [id, { effective }] of slots) {
          const targets = propertyRefs(name, effective);
          if (!targets.some((target) => propertyChanges.has(refKey(target))))
            continue;
          const byProperty = values.get(id) ?? new Map();
          byProperty.set(name, effective);
          values.set(id, byProperty);
          for (const ref of targets) refs.push(ref);
        }
        finish(nextLabels.load(refs));
      }
      for (const id of ids) {
        const lead = leads?.get(id.slice(2));
        const body = lead?.id ? parsed.get(lead.id) : undefined;
        const place = lead?.place
          ? changedPlacesByNative.get(lead.place)
          : undefined;
        const slots = values.get(id);
        if ((!body && !place?.dm && !slots) || !ports.visible(item(id)))
          continue;
        const read = ports.read(item(id));
        const title = body && finish(generatedWording(read.value('title')));
        function excerpt(before: boolean) {
          if (!body) return;
          const wording = finish(
            projectDisplayExcerpt(body, ({ id, kind }) => {
              const changes =
                kind === 'account'
                  ? accountChanges
                  : kind === 'place'
                    ? placeChanges
                    : undefined;
              const change = changes?.get(id);
              return change
                ? before
                  ? change.before
                  : change.after
                : kind === 'account'
                  ? nowNames.opaque.get(id)?.label
                  : kind === 'place'
                    ? nowNames.places.get(id)?.name
                    : undefined;
            }),
          );
          return presentationExcerpt(wording, !!clipped.get(lead!.id!));
        }
        const oldText = excerpt(true);
        const nextText = excerpt(false);
        const titleChanged = !title && oldText?.title !== nextText?.title;
        for (const view of roles.get(id) ?? []) {
          const visible = views.get(view)!.rowProperties;
          const beforeLabel = (ref: ItemRef) => {
            const change = propertyChanges.get(refKey(ref));
            return change ? change.before : nextLabels.get(ref);
          };
          const propsChanged = visible.some((name) => {
            const value = slots?.get(name);
            if (!value) return false;
            const refs = propertyRefs(name, value);
            return (
              JSON.stringify(displayLabels(refs.map(beforeLabel))) !==
              JSON.stringify(displayLabels(refs.map(nextLabels.get)))
            );
          });
          const summaryChanged =
            body &&
            visible.includes('summary') &&
            !finish(generatedWording(read.value('summary'))) &&
            summaryFallback(
              oldText,
              title || oldText?.title || 'Conversation',
            ) !==
              summaryFallback(
                nextText,
                title || nextText?.title || 'Conversation',
              );
          let leadChanged = !!place?.dm;
          if (leadChanged && place && visible.includes('places')) {
            const refs = propertyRefs(
              'places',
              slots?.get('places') ?? read.value('places') ?? pending(),
            );
            finish(nextLabels.load(refs));
            const displayed = (label: typeof beforeLabel) =>
              refs
                .filter(label)
                .slice(0, 2)
                .some((ref) => ref.itemId === place.id);
            leadChanged = !displayed(beforeLabel) || !displayed(nextLabels.get);
          }
          if (
            (titleChanged || propsChanged || summaryChanged || leadChanged) &&
            !covered.has(view + ':' + id)
          ) {
            writer.presentationChanged(tx, view, id);
            sample.fields++;
          }
        }
      }
    }
    sample.elapsed = performance.now() - start;
    measured?.(sample);
    if (!entries.some((change) => change.kind === previewContentChange))
      tx.recordChange({
        kind: previewWordingChange,
        subjectId: 'preview-content',
        subjectKind: 'preview-content',
        viewHints: [...viewIds],
        data: {},
      });
    if (accountChanges.size || placeChanges.size)
      topics?.assignmentWordingChanged(tx);
  });
}
