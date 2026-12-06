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
  currentConversationBinding,
  currentConversationMessage,
  currentConversationScopeMember,
  rowItemId,
  type ActionScopeTarget,
  type ConversationBinding,
} from '@accomplice/conversations';
import type { Properties } from '@accomplice/properties';
import type { DatabaseTransaction } from '@accomplice/store';
import {
  applyChoice,
  choiceById,
  choiceMembers,
  resolveChoice,
  undoChoice,
} from '../choices/coverage.js';
import { alreadyReplied, beginAction, finishAction } from './record.js';
import { captureScope, scopeVersion, type Scope } from './scopes.js';
import { attentionPendingReplies as pending, type Snapshot } from './schema.js';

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
  constructor(
    private properties: Properties,
    private port: {
      now(): number;
      prepare(
        tx: DatabaseTransaction,
        viewer: string,
        target: ActionScopeTarget,
      ): boolean;
      changed(tx: DatabaseTransaction, itemId: string): number;
      observed(tx: DatabaseTransaction, outcome: string): void;
      project(
        tx: DatabaseTransaction,
        binding: ConversationBinding,
        scope: Scope,
      ): Snapshot;
    },
  ) {}

  execute(
    tx: DatabaseTransaction,
    command: AttentionCommand,
    pendingScope?: (
      tx: DatabaseTransaction,
      binding: ConversationBinding,
      target: ActionScopeTarget,
    ) => boolean,
  ): Result {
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
    const unavailable = (target: ActionScopeTarget): Result | undefined => {
      if (this.port.prepare(tx, binding.viewer, target)) return;
      if (pendingScope?.(tx, binding, target))
        return { ok: false, code: 'attention_scope_changed' };
      return fail('attention_scope_changed');
    };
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
      const waiting = unavailable({
        addresses: [...addresses].map((itemId) => itemId.slice(2)),
        messages: members.map(({ messageId }) => messageId),
      });
      if (waiting) return waiting;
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
      const waiting = unavailable({ addresses: [command.params.id.slice(2)] });
      if (waiting) return waiting;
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
    const message = currentConversationMessage(tx.db, binding, id);
    if (message)
      this.recordReplies(
        tx,
        binding,
        captureScope(tx, this.properties, binding, rowItemId(message.address)),
      );
  }

  recordReplies(
    tx: DatabaseTransaction,
    binding: ConversationBinding,
    scope?: Scope,
  ) {
    if (!scope) return;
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
    if (!due.length) return;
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
      const actionId = 'reply:' + messageId;
      beginAction(
        tx,
        {
          viewerId: binding.viewer,
          sourceId: binding.sourceId,
          itemId: scope.itemId,
          actionId,
          kind: 'reply',
          method: 'source',
          occurredAt: message.at,
          recordedAt: this.port.now(),
          sequence: this.port.changed(tx, scope.itemId),
          target: null,
          dwellMs: null,
          sourceMessage: messageId,
        },
        [scope],
      );
      finishAction(tx, binding, actionId, [
        this.port.project(tx, binding, scope),
      ]);
      this.port.observed(tx, 'action-reply');
    }
  }
}
