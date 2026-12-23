import {
  attentionActionReadable,
  defaultPolicy,
  type AttentionJudgments,
} from '@accomplice/attention';
import {
  attentionActionResult,
  routes,
  validateReply,
  type ContractReply,
} from '@accomplice/contract';
import type { Conversations } from '@accomplice/conversations';
import { readSlackSource } from '@accomplice/sources';
import {
  executeAction,
  lookupAction,
  type ApplicationDatabase,
  type ReceiptScopes,
} from '@accomplice/store';
import type { Topics } from '@accomplice/topics';
import { errorReply } from './actions.js';
import type {
  CoveredAction,
  CoveredOffer,
  CoveredRequest,
} from './database-protocol.js';
import type { ProfileWriter } from './profile-writer.js';
import {
  performTopicAction,
  prepareTopicRead,
  sealTopicRead,
} from './topics-writer.js';

export class CoveredWriter {
  constructor(
    private readonly db: ApplicationDatabase,
    private readonly formation: Pick<Conversations, 'prepareProjection'>,
    private readonly judgments: AttentionJudgments,
    private readonly topics: Topics,
    private readonly profile: ProfileWriter,
    private readonly receipts: ReceiptScopes,
  ) {}

  /** This outcome is not an admitted reply. On retry, never re-enter the effect. */
  perform(input: CoveredRequest): ContractReply | undefined {
    switch (input.family) {
      case 'profile':
        return 'action' in input.request
          ? this.profile.perform(input.request)
          : undefined;
      case 'topics':
        return 'action' in input.request
          ? performTopicAction(
              this.db,
              this.topics,
              input.request,
              input.at,
              this.receipts,
            )
          : undefined;
      case 'attention': {
        const { request } = input;
        if (request.kind !== 'action') return;
        return (
          executeAction(
            this.db,
            request.identity,
            Date.now,
            (tx) => {
              const applied = this.judgments.actions.execute(
                tx,
                request.command,
              );
              return applied.ok
                ? { status: 200, body: applied.value }
                : errorReply(applied.code);
            },
            (reply) => validateReply(routes[request.command.route], reply),
            this.receipts,
            true,
          ) ?? errorReply('idempotency_key_reused')
        );
      }
    }
  }

  resume(input: CoveredRequest, saved: CoveredAction): ContractReply {
    if (saved.kind === 'outcome') return saved.reply;
    if (input.family !== 'attention' || input.request.kind !== 'action')
      throw new Error('Unexpected covered receipt');
    const identity = input.request.identity;
    const receipt = this.db.readCommitted((db) =>
      lookupAction(db, identity, this.receipts.active),
    );
    if (receipt.state !== 'replay')
      throw new Error('Missing retained attention receipt');
    return receipt.reply;
  }

  outcomeRef(input: CoveredRequest, reply: ContractReply): CoveredAction {
    return input.family === 'attention' && reply.status === 200
      ? { kind: 'receipt' }
      : { kind: 'outcome', reply };
  }

  prepare(input: CoveredRequest, outcome: ContractReply | undefined) {
    if (input.family === 'topics')
      return prepareTopicRead(this.db, this.topics, input.request, outcome);
    if (input.family !== 'attention') return;
    const { request } = input;
    if (request.kind === 'policy' || request.kind === 'action') return;
    this.db.transaction((tx) => {
      const source = readSlackSource(tx.db);
      if (source?.status === 'connected' && !source.health.accessIssue)
        this.formation.prepareProjection(tx, source.identity.slackUserId);
      if (request.kind === 'todo') this.judgments.prepareTodo(tx);
      else this.judgments.prepareRead(tx, request.itemId);
    });
  }

  seal(
    input: CoveredRequest,
    outcome: ContractReply | undefined,
    preparationError: ContractReply | undefined,
  ) {
    return this.db.readCommitted(
      (
        db,
      ): {
        reply: ContractReply;
        gate?: CoveredOffer['gate'];
      } => {
        if (preparationError) return { reply: preparationError };
        switch (input.family) {
          case 'profile':
            return this.profile.seal(db, input.request, outcome);
          case 'topics':
            return {
              reply: sealTopicRead(db, this.topics, input.request, outcome),
            };
          case 'attention': {
            const { request } = input;
            switch (request.kind) {
              case 'action':
                if (!outcome)
                  throw new Error('Missing attention action outcome');
                return {
                  reply:
                    outcome.status === 200 &&
                    !attentionActionReadable(
                      db,
                      attentionActionResult.parse(outcome.body).actionId,
                    )
                      ? errorReply('not_found')
                      : outcome,
                };
              case 'policy':
                return { reply: { status: 200, body: defaultPolicy } };
              case 'todo':
                return {
                  reply: { status: 200, body: this.judgments.sealTodo(db) },
                };
              case 'detail': {
                const body = this.judgments.sealRead(
                  db,
                  request.itemId,
                  request.extended,
                );
                return {
                  reply: body ? { status: 200, body } : errorReply('not_found'),
                };
              }
            }
          }
        }
      },
    );
  }
}
