import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import type {
  AttentionActionResult,
  ErrorCode,
  RouteInput,
} from '@accomplice/contract';
import {
  conversationHistoryPosition,
  conversationMessageAuthor,
  currentConversationAddress,
  currentConversationBinding,
  currentConversationMessage,
  currentConversationScopeMember,
  rowItemId,
  type ConversationBinding,
} from '@accomplice/conversations';
import type { Properties } from '@accomplice/properties';
import type {
  ApplicationDatabase,
  DatabaseTransaction,
} from '@accomplice/store';
import {
  applyChoice,
  choiceById,
  choiceMembers,
  resolveChoice,
  undoChoice,
} from '../choices/coverage.js';
import { alreadyReplied, beginAction, finishAction } from './record.js';
import { lastOpenedAt } from './last-opened.js';
import { recordReplyJudgment, recordReplyMembers } from './reply-record.js';
import { captureScope, scopeVersion, type Scope } from './scopes.js';
import {
  attentionActions as actions,
  attentionPendingReplies as pending,
  type Snapshot,
} from './schema.js';

export const openDwellThresholdMs = 500;
export type AttentionCommand = {
  [K in 'markItemDone' | 'muteItem' | 'openItem' | 'undoAttentionChoice']: {
    route: K;
    params: RouteInput<K, 'params'>;
    body: RouteInput<K, 'body'>;
  };
}['markItemDone' | 'muteItem' | 'openItem' | 'undoAttentionChoice'];

type Result =
  | { ok: true; value: AttentionActionResult }
  | {
      ok: false;
      code: Extract<
        ErrorCode,
        | 'not_found'
        | 'invalid_request'
        | 'attention_scope_changed'
        | 'attention_undo_conflict'
      >;
    };
type Rejection = Extract<Result, { ok: false }>['code'];

const authoredBy = (
  author: ReturnType<typeof conversationMessageAuthor>,
  binding: ConversationBinding,
) =>
  author?.sourceId === binding.sourceId && author.identifier === binding.viewer;

export class AttentionActions {
  readonly #accepted = new WeakMap<DatabaseTransaction, Set<string>>();

  constructor(
    private database: ApplicationDatabase,
    private properties: Properties,
    private port: {
      now(): number;
      prepare(tx: DatabaseTransaction, viewer: string): boolean;
      changed(tx: DatabaseTransaction, itemId: string): number;
      observed(tx: DatabaseTransaction, outcome: string): void;
      project(
        tx: DatabaseTransaction,
        binding: ConversationBinding,
        scope: Scope,
      ): Snapshot;
    },
  ) {}

  execute(tx: DatabaseTransaction, command: AttentionCommand): Result {
    const fail = (code: Rejection): Result => {
      if (
        code === 'attention_scope_changed' ||
        code === 'attention_undo_conflict'
      )
        this.port.observed(tx, code);
      return { ok: false, code };
    };
    const binding = currentConversationBinding(tx.db);
    if (!binding) return fail('not_found');
    if (!this.port.prepare(tx, binding.viewer))
      return fail('attention_scope_changed');
    const scopeFor = (id: string) =>
      captureScope(tx, this.properties, binding, id);
    const { route, body } = command;
    const target =
      command.route === 'undoAttentionChoice' ? command.params.actionId : null;
    let scopes: Scope[];
    const footprint: string[] = [];
    if (command.route === 'undoAttentionChoice') {
      const id = command.params.actionId;
      const choice = choiceById(tx.db, binding, id);
      if (!choice) return fail('not_found');
      const members = choiceMembers(tx.db, binding, id);
      const addresses = new Set<string>();
      let stale = false;
      for (const { messageId, status } of members) {
        const member = currentConversationScopeMember(
          tx.db,
          binding,
          messageId,
        );
        if (!member) return fail('not_found');
        if (member.kind === 'current') {
          addresses.add(rowItemId(member.address));
          stale ||= status !== 'active';
        }
        // End active coverage on removed messages as well, so a later
        // restoration cannot bring the undone choice back.
        if (status === 'active') footprint.push(messageId);
      }
      if (!addresses.size) return fail('not_found');
      if (stale) return fail('attention_undo_conflict');
      scopes = [];
      for (const itemId of [...addresses].sort()) {
        const scope = scopeFor(itemId);
        if (!scope) return fail('not_found');
        const { winner, candidates } = resolveChoice(tx.db, binding, scope.ids);
        if (
          (winner &&
            winner.actionId !== id &&
            winner.sequence > choice.sequence) ||
          !candidates.some(({ actionId }) => actionId === id)
        )
          return fail('attention_undo_conflict');
        scopes.push(scope);
      }
    } else {
      const scope = scopeFor(command.params.id);
      if (!scope) return fail('not_found');
      if (scopeVersion(tx.db, binding, scope) !== command.body.scopeVersion)
        return fail('attention_scope_changed');
      if (
        command.route === 'openItem' &&
        command.body.reason === 'dwell' &&
        command.body.dwellMs < openDwellThresholdMs
      )
        return fail('invalid_request');
      scopes = [scope];
    }
    const scope = scopes[0]!;
    const time = this.port.now();
    const actionId = randomUUID();
    const sequence = this.port.changed(tx, scope.itemId);
    const kind =
      route === 'markItemDone'
        ? 'done'
        : route === 'muteItem'
          ? 'mute'
          : route === 'openItem'
            ? 'open'
            : 'undo';
    const action = {
      viewerId: binding.viewer,
      sourceId: binding.sourceId,
      itemId: scope.itemId,
      actionId,
      kind,
      method: 'reason' in body ? body.reason : (body.via ?? 'direct'),
      target,
      occurredAt: time,
      recordedAt: time,
      sequence,
      dwellMs: 'dwellMs' in body ? body.dwellMs : null,
      sourceMessage: null,
    } as const;
    beginAction(tx, action, scopes);
    let companion: string | undefined;
    if (kind === 'done' || kind === 'mute') {
      applyChoice(
        tx,
        binding,
        {
          actionId,
          viewerId: binding.viewer,
          sourceId: binding.sourceId,
          itemId: scope.itemId,
          kind,
          occurredAt: time,
          sequence,
          historyPosition: conversationHistoryPosition(tx.db),
          status: 'active',
        },
        scope.ids,
      );
      companion = 'open:' + actionId;
      beginAction(
        tx,
        { ...action, actionId: companion, kind: 'open', method: 'companion' },
        scopes,
      );
    } else if (target) {
      undoChoice(tx, binding, target, actionId, sequence, footprint);
    }
    const snapshots = scopes.map((part) => {
      if (part !== scope) this.port.changed(tx, part.itemId);
      return this.port.project(tx, binding, part);
    });
    finishAction(tx, binding, actionId, snapshots);
    if (companion) finishAction(tx, binding, companion, snapshots);
    this.port.observed(tx, 'action-' + kind);
    return {
      ok: true,
      value: { actionId, items: snapshots.map(({ detail }) => detail) },
    };
  }

  acceptMessage(tx: DatabaseTransaction, id: string) {
    const binding = currentConversationBinding(tx.db);
    if (
      !binding ||
      !authoredBy(conversationMessageAuthor(tx.db, binding, id), binding)
    )
      return;
    if (alreadyReplied(tx.db, binding, id)) {
      this.port.observed(tx, 'reply-deduplicated');
      return;
    }
    tx.db
      .insert(pending)
      .values({
        viewerId: binding.viewer,
        sourceId: binding.sourceId,
        messageId: id,
      })
      .onConflictDoNothing()
      .run();
    let accepted = this.#accepted.get(tx);
    if (!accepted) {
      accepted = new Set();
      this.#accepted.set(tx, accepted);
      const ids = accepted;
      this.database.beforeCommit(tx, () => this.#recordAccepted(tx, ids));
    }
    accepted.add(id);
  }

  #recordAccepted(tx: DatabaseTransaction, ids: ReadonlySet<string>) {
    const binding = currentConversationBinding(tx.db);
    if (!binding) return;
    const addresses = new Set<string>();
    for (const id of ids) {
      // Projection reconciliation may already have drained the durable queue.
      if (
        !tx.db
          .select({ id: pending.messageId })
          .from(pending)
          .where(
            and(
              eq(pending.viewerId, binding.viewer),
              eq(pending.sourceId, binding.sourceId),
              eq(pending.messageId, id),
            ),
          )
          .get()
      )
        continue;
      const address = currentConversationAddress(tx.db, binding, id);
      if (address) addresses.add(address);
    }
    for (const address of addresses)
      this.recordReplies(
        tx,
        binding,
        captureScope(tx, this.properties, binding, rowItemId(address)),
      );
  }

  recordReplies(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    scope?: Scope,
  ) {
    if (!scope) return false;
    const due: { messageId: string }[] = [];
    for (let start = 0; start < scope.ids.length; start += 100) {
      due.push(
        ...tx.db
          .select({ messageId: pending.messageId })
          .from(pending)
          .where(
            and(
              eq(pending.viewerId, binding.viewer),
              eq(pending.sourceId, binding.sourceId),
              inArray(pending.messageId, scope.ids.slice(start, start + 100)),
            ),
          )
          .all(),
      );
    }
    const replies: { id: string; at: number }[] = [];
    for (const { messageId } of due) {
      const message = currentConversationMessage(tx.db, binding, messageId);
      if (
        !message ||
        message.deleted ||
        message.missing ||
        rowItemId(message.address) !== scope.itemId
      )
        continue;
      tx.db
        .delete(pending)
        .where(
          and(
            eq(pending.viewerId, binding.viewer),
            eq(pending.sourceId, binding.sourceId),
            eq(pending.messageId, messageId),
          ),
        )
        .run();
      if (
        !authoredBy(message.author, binding) ||
        alreadyReplied(tx.db, binding, messageId)
      )
        continue;
      replies.push({ id: messageId, at: message.at });
    }
    if (!replies.length) return false;
    // The live projection sees the whole batch. Its historical snapshots
    // still keep the running opened time as each individual action was added.
    let opened = lastOpenedAt(tx.db, binding, scope.ids);
    let batch: number | undefined;
    const recorded = replies.map(({ id, at }) => {
      const sequence = this.port.changed(tx, scope.itemId);
      const replyScopeSequence = (batch ??= sequence);
      const actionId = 'reply:' + id;
      opened = Math.max(opened ?? at, at);
      tx.db
        .insert(actions)
        .values({
          viewerId: binding.viewer,
          sourceId: binding.sourceId,
          itemId: scope.itemId,
          actionId,
          kind: 'reply',
          method: 'source',
          occurredAt: at,
          recordedAt: this.port.now(),
          sequence,
          replyScopeSequence,
          sourceMessage: id,
          snapshots: [],
        })
        .run();
      return { actionId, opened, replyScopeSequence };
    });
    const first = recorded[0]!.replyScopeSequence;
    recordReplyMembers(tx, binding, scope.itemId, first, scope.ids);
    const snapshot = recordReplyJudgment(
      tx,
      binding,
      first,
      this.port.project(tx, binding, scope),
    );
    for (const { actionId, opened } of recorded) {
      tx.db
        .update(actions)
        .set({
          snapshots: {
            ...snapshot,
            detail: { ...snapshot.detail, lastOpenedAt: opened },
          },
        })
        .where(
          and(
            eq(actions.viewerId, binding.viewer),
            eq(actions.sourceId, binding.sourceId),
            eq(actions.actionId, actionId),
          ),
        )
        .run();
      this.port.observed(tx, 'action-reply');
    }
    return true;
  }
}
