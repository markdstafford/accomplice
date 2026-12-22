import { randomUUID } from 'node:crypto';
import { attentionAsks as asks } from './schema.js';
import type { DatabaseTransaction } from '@accomplice/store';
import type { Properties } from '@accomplice/properties';
import type { CapturedInputs } from './inputs.js';
import type { Candidate, Generation, Handling, ReplyCheck } from './recipe.js';
import {
  askKey,
  handlingEvidence,
  replaceSupport,
  transition,
  type Edge,
  type StoredAsk,
} from './storage.js';

export function publishLedger(
  tx: DatabaseTransaction,
  properties: Properties,
  current: CapturedInputs,
  output: Generation | ReplyCheck,
  owner: {
    viewer: string;
    rowItemId: string;
    address: string;
    revision: number;
    at: number;
  },
) {
  const {
    stored,
    byId,
    input,
    witnesses,
    promptBasis,
    model,
    admittedDescriptions,
  } = current;
  const old = new Map(stored.map((ask) => [ask.askId, ask]));
  const selected = new Map<string, StoredAsk>();
  const outstanding: string[] = [];
  const handled: string[] = [];
  const prior = new Map(input.prior.map((entry) => [entry.id, entry]));
  const record = (ask: StoredAsk) =>
    tx.recordChange({
      kind: 'attention.ask.changed',
      subjectKind: 'conversation',
      subjectId: ask.rowItemId,
      data: { askId: ask.askId },
    });
  const write = (next: StoredAsk) => {
    selected.set(next.askId, next);
    tx.db
      .insert(asks)
      .values(next)
      .onConflictDoUpdate({
        target: [asks.viewerId, asks.askId],
        set: next,
      })
      .run();
    const before = old.get(next.askId);
    if (
      !before ||
      [
        'status',
        'rank',
        'text',
        'descriptionFormat',
        'asker',
        'kind',
        'restored',
        'mergeOrigin',
      ].some(
        (key) =>
          before[key as keyof StoredAsk] !== next[key as keyof StoredAsk],
      )
    )
      record(next);
  };
  const descriptionSupport = (ask: StoredAsk) => {
    const intro = byId.get(ask.introductionId);
    replaceSupport(
      tx,
      ask,
      0,
      promptBasis.map((edge) => ({
        ...edge,
        role: (edge.materialRef === intro?.materialRef
          ? 'introducing'
          : edge.materialRef.startsWith('source-message:')
            ? 'supporting'
            : 'access') as Edge['role'],
      })),
    );
  };
  const literal = (ask: StoredAsk) =>
    admittedDescriptions.has(ask.askId) ? ask.text : '';
  const keep = (entry: Candidate, index: number) => {
    const before = entry.existingAskId
      ? old.get(entry.existingAskId)!
      : undefined;
    const intro = byId.get(entry.introducingMessageId)!;
    const retain =
      before &&
      ((!intro.deleted && !intro.input.text) ||
        (admittedDescriptions.has(before.askId) &&
          before.descriptionFormat === 'normalized-v1' &&
          before.text === entry.text));
    const next: StoredAsk = {
      viewerId: owner.viewer,
      rowItemId: owner.rowItemId,
      conversationId: owner.address,
      askId: before?.askId ?? randomUUID(),
      kind: retain && !intro.input.text ? before.kind : entry.kind,
      asker: entry.askerId,
      since: before?.since ?? intro.at,
      firstArrival: before?.firstArrival ?? intro.at,
      text: retain ? literal(before) : entry.text,
      descriptionFormat: retain ? before.descriptionFormat : 'normalized-v1',
      descriptionRevision: retain
        ? before.descriptionRevision
        : (before?.descriptionRevision ?? 0) + 1,
      introductionKind: 'message',
      introductionId: intro.id,
      status: 'outstanding',
      rank: index,
      handlingOrdinal: null,
      rowRevision: owner.revision,
      restored: before?.status === 'handled' || !!before?.restored,
      mergeOrigin: !!intro.origin || !!before?.mergeOrigin,
    };
    write(next);
    if (!retain) descriptionSupport(next);
    if (!before) {
      const ordinal = transition(
        tx,
        next,
        'introduced',
        intro.at,
        intro.origin ? { operationRef: intro.origin } : {},
      );
      replaceSupport(tx, next, ordinal, [
        ...current.rowBasis
          .filter(({ materialRef }) =>
            materialRef.startsWith('conversation-source-access:'),
          )
          .map((edge) => ({ ...edge, role: 'access' as const })),
        ...intro.edges.map((edge) => ({
          ...edge,
          role:
            edge.materialRef === intro.materialRef
              ? ('introducing' as const)
              : ('access' as const),
        })),
      ]);
    } else if (before.status === 'handled') {
      const ordinal = transition(tx, next, 'restored', owner.at);
      replaceSupport(
        tx,
        next,
        ordinal,
        entry.supportingMessageIds.flatMap((id) => {
          const message = byId.get(id)!;
          return message.edges.map((edge) => ({
            ...edge,
            role:
              edge.materialRef === message.materialRef
                ? ('supporting' as const)
                : ('access' as const),
          }));
        }),
      );
    }
    outstanding.push(next.askId);
  };
  const handle = (entry: Handling) => {
    const before = old.get(entry.askId)!;
    const intro = byId.get(before.introductionId)!;
    const next: StoredAsk = {
      ...before,
      status: 'handled',
      rank: null,
      rowRevision: owner.revision,
      asker: intro.input.author ?? before.asker,
      text: literal(before),
    };
    write(next);
    const existing = handlingEvidence(tx.db, properties, before, model);
    if (
      before.status !== 'handled' ||
      existing?.reason !== entry.reason ||
      JSON.stringify(existing.witnessIds.slice().sort()) !==
        JSON.stringify(entry.witnessMessageIds.slice().sort())
    ) {
      const ordinal = transition(tx, next, 'handled', owner.at, {
        handledReason: entry.reason,
      });
      replaceSupport(
        tx,
        next,
        ordinal,
        entry.witnessMessageIds.flatMap((id) => {
          const message = byId.get(id)!;
          return message.edges.map((edge) =>
            edge.materialRef === message.materialRef
              ? {
                  ...edge,
                  role: 'witness' as const,
                  semanticHash: `normalized-v1:${witnesses.get(id)!}:${model.continuity.get(id)!}`,
                }
              : { ...edge, role: 'access' as const },
          );
        }),
      );
      tx.db
        .update(asks)
        .set({ handlingOrdinal: ordinal })
        .where(askKey(next.viewerId, next.askId))
        .run();
      if (before.status === 'handled') record(next);
    }
    if (next.text) handled.push(next.askId);
  };
  if ('outstanding' in output) {
    output.outstanding.forEach(keep);
    output.handled.forEach(handle);
  } else {
    const decisions = new Map(
      output.decisions.map((entry) => [entry.askId, entry]),
    );
    for (const ask of stored) {
      const decision = decisions.get(ask.askId);
      if (decision?.status === 'kept') {
        const next = {
          ...ask,
          text: literal(ask),
          rank: outstanding.length,
          rowRevision: owner.revision,
        };
        write(next);
        outstanding.push(next.askId);
      } else if (decision) handle(decision);
    }
  }
  for (const ask of stored) {
    if (
      !prior.has(ask.askId) ||
      selected.has(ask.askId) ||
      ask.status !== 'handled' ||
      !handlingEvidence(tx.db, properties, ask, model)
    )
      continue;
    const intro = byId.get(ask.introductionId)!;
    const next = {
      ...ask,
      rowRevision: owner.revision,
      asker: intro.input.author ?? ask.asker,
      text: literal(ask),
    };
    write(next);
    if (next.text) handled.push(next.askId);
  }
  return { outstanding, handled };
}
