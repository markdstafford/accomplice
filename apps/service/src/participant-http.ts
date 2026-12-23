import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  routes,
  validateReply,
  type RouteInput,
  type ContractReply,
} from '@accomplice/contract';
import type {
  Participants,
  ParticipantOperation,
} from '@accomplice/participants';
import {
  executeAction,
  type ActionIdentity,
  type ApplicationDatabase,
  type ReceiptScopes,
} from '@accomplice/store';
import { actionIdentity, errorReply, type InFlightActions } from './actions.js';
import type { FastifyReply } from 'fastify';
import type { ProfileHttp } from './profile-http.js';
import type { Operation } from './database-protocol.js';
import type { ErrorCode } from '@accomplice/contract';

type MutationRoute =
  | 'setParticipantLabel'
  | 'setParticipantImportance'
  | 'assignParticipantChoice';
export type ParticipantAction = {
  [K in MutationRoute]: {
    route: K;
    params: RouteInput<K, 'params'>;
    body: RouteInput<K, 'body'>;
  };
}[MutationRoute];

export function performParticipantAction(
  db: ApplicationDatabase,
  participants: Participants,
  action: ActionIdentity,
  input: ParticipantAction,
  now: number,
  scopes: ReceiptScopes,
) {
  let operation: ParticipantOperation | { choiceId: string };
  switch (input.route) {
    case 'setParticipantLabel':
      operation = {
        operation: input.body.present ? 'label-add' : 'label-remove',
        label: input.params.label,
      };
      break;
    case 'setParticipantImportance':
      operation =
        input.body.value === null
          ? { operation: 'importance-clear' }
          : { operation: 'importance-set', value: input.body.value };
      break;
    case 'assignParticipantChoice':
      operation = { choiceId: input.params.choiceId };
  }
  return (
    executeAction(
      db,
      action,
      () => now,
      (tx) => {
        const error = participants.mutate(
          tx,
          input.params.participantId,
          input.body.membershipRevision,
          operation,
          now,
        );
        return error ? errorReply(error) : { status: 204 };
      },
      (reply) => validateReply(routes[input.route], reply),
      scopes,
    ) ?? errorReply('idempotency_key_reused')
  );
}

type ParticipantRequest = Extract<
  Operation,
  { op: 'participant_list' | 'participant_detail' | 'participant_mutate' }
>;
export interface ParticipantDatabase {
  participantRequest(input: ParticipantRequest): Promise<ContractReply>;
}

export function participantHandlers(
  database: () => ParticipantDatabase,
  secret: Buffer,
  actions: InFlightActions,
  conflict: (code: ErrorCode) => void,
  now: () => number,
  profile: () => ProfileHttp,
) {
  const token = (id: string) => {
    const signature = createHmac('sha256', secret)
      .update('accomplice/participants/local/v1:' + id)
      .digest();
    return Buffer.concat([Buffer.from(id), signature]).toString('base64url');
  };
  function parseCursor(cursor: string | undefined) {
    if (cursor === undefined) return '';
    const decoded = Buffer.from(cursor, 'base64url');
    if (decoded.length !== 68) return null;
    const id = decoded.subarray(0, 36).toString();
    if (!/^[a-f0-9-]{36}$/.test(id)) return null;
    const expected = Buffer.from(token(id));
    const actual = Buffer.from(cursor);
    return expected.length === actual.length &&
      timingSafeEqual(expected, actual)
      ? id
      : null;
  }
  const change = (identity: string, input: ParticipantAction) => {
    const action = actionIdentity(
      identity,
      input.route,
      input.params,
      input.body,
    );
    return actions.run(
      action,
      () =>
        database().participantRequest({
          op: 'participant_mutate',
          action,
          input,
          now: now(),
        }),
      conflict,
    );
  };
  return {
    async listParticipants(
      {
        query,
      }: {
        query: RouteInput<'listParticipants', 'query'>;
      },
      reply: FastifyReply,
    ) {
      const after = parseCursor(query.after);
      if (after === null) return errorReply('invalid_request');
      if (query.picker === 'profile') {
        const result = await profile().publish(
          {
            route: 'listParticipants',
            after,
            limit: Number(query.limit ?? 50),
            search: query.search,
          },
          reply,
          (body) => {
            const page = body as {
              participants: unknown[];
              nextCursor: string | null;
            };
            return {
              ...page,
              nextCursor:
                page.nextCursor === null ? null : token(page.nextCursor),
            };
          },
        );
        return reply.sent ? undefined : result;
      }
      if (query.search !== undefined) return errorReply('invalid_request');
      const result = await database().participantRequest({
        op: 'participant_list',
        after,
        limit: Number(query.limit ?? 50),
      });
      if (result.status !== 200) return result;
      const { participants, next } = result.body as {
        participants: unknown[];
        next: string | null;
      };
      return {
        status: 200,
        body: { participants, nextCursor: next === null ? null : token(next) },
      };
    },
    getParticipant({
      params,
    }: {
      params: RouteInput<'getParticipant', 'params'>;
    }) {
      return database().participantRequest({
        op: 'participant_detail',
        id: params.participantId,
      });
    },
    async getAccountParticipant(
      { params }: { params: RouteInput<'getAccountParticipant', 'params'> },
      reply: FastifyReply,
    ) {
      const result = await profile().publish(
        { route: 'getAccountParticipant', accountId: params.accountId },
        reply,
      );
      return reply.sent || reply.raw.destroyed || reply.raw.writableEnded
        ? undefined
        : result;
    },
    setParticipantLabel({
      identity,
      ...input
    }: Omit<
      Extract<ParticipantAction, { route: 'setParticipantLabel' }>,
      'route'
    > & { identity: string }) {
      return change(identity, { route: 'setParticipantLabel', ...input });
    },
    setParticipantImportance({
      identity,
      ...input
    }: Omit<
      Extract<ParticipantAction, { route: 'setParticipantImportance' }>,
      'route'
    > & { identity: string }) {
      return change(identity, { route: 'setParticipantImportance', ...input });
    },
    assignParticipantChoice({
      identity,
      ...input
    }: Omit<
      Extract<ParticipantAction, { route: 'assignParticipantChoice' }>,
      'route'
    > & { identity: string }) {
      return change(identity, { route: 'assignParticipantChoice', ...input });
    },
  };
}
