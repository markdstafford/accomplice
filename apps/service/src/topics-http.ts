import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  routes,
  validateReply,
  type ContractReply,
  type ErrorCode,
} from '@accomplice/contract';
import { readLogHead, type CommittedReader } from '@accomplice/store';
import type { FastifyReply } from 'fastify';
import {
  actionIdentity,
  canonical,
  errorReply,
  type InFlightActions,
} from './actions.js';
import { StorageUnavailable } from './database-client.js';
import type { Input } from './http-contract.js';
import type { PublicationPermit } from './live/permit.js';
import type { TopicRequest } from './topics-writer.js';

export type TopicResponse = { reply: ContractReply; head: number };
type Worker = {
  topicRequest(request: TopicRequest, at: number): Promise<TopicResponse>;
};
type Operation = TopicRequest['route'];

export class TopicsHttp {
  constructor(
    private reader: CommittedReader,
    private permit: PublicationPermit,
    private worker: Worker,
    private secret: Buffer,
  ) {}

  #cursor(scope: string, id: string) {
    const signature = createHmac('sha256', this.secret)
      .update(canonical(['topics-cursor/v1', scope, id]))
      .digest();
    return Buffer.concat([Buffer.from(id), signature]).toString('base64url');
  }

  #after(scope: string, token: string | undefined) {
    if (!token) return '';
    const id = Buffer.from(token, 'base64url').subarray(0, -32).toString();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
    const signed = Buffer.from(this.#cursor(scope, id));
    const supplied = Buffer.from(token);
    return signed.length === supplied.length &&
      timingSafeEqual(signed, supplied)
      ? id
      : null;
  }

  async handle<K extends Operation>(
    route: K,
    input: Input<K>,
    reply: FastifyReply,
    actions: InFlightActions,
    conflict: (code: ErrorCode) => void,
    now: () => number,
  ) {
    const query = input.query as
      { after?: string; limit?: string; search?: string } | undefined;
    const scope = canonical(
      query?.search
        ? [route, input.params, query.search]
        : [route, input.params],
    );
    const definition = routes[route];
    const action =
      definition.action === 'receipt'
        ? actionIdentity(input.identity, route, input.params, input.body)
        : undefined;
    const after = this.#after(scope, query?.after);
    if (after === null) return errorReply('invalid_request');
    const request = (
      action
        ? { route, params: input.params, body: input.body, action }
        : {
            route,
            params: input.params,
            after,
            limit: Number(query?.limit ?? 50),
            search: query?.search,
          }
    ) as TopicRequest;
    // Never serialize a decision or a receipt's projection after a later
    // permission-changing commit. Retry through the durable identity.
    const run = async (): Promise<ContractReply> => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await this.worker.topicRequest(request, now());
        const body = validateReply(definition, result.reply);
        if (result.reply.status >= 400) return result.reply;
        let outgoing = body;
        if (
          body &&
          typeof body === 'object' &&
          'nextCursor' in body &&
          typeof body.nextCursor === 'string'
        ) {
          const targetScope =
            action && 'id' in body
              ? canonical(['getTopic', { topicId: body.id }])
              : scope;
          outgoing = {
            ...body,
            nextCursor: this.#cursor(targetScope, body.nextCursor),
          };
        }
        const rendered =
          outgoing === undefined ? undefined : JSON.stringify(outgoing);
        const ok = await this.permit.run(() => {
          if (reply.raw.destroyed || reply.raw.writableEnded) return true;
          if (
            this.reader.readCommitted((db) => readLogHead(db).head) !==
            result.head
          )
            return false;
          reply.hijack();
          reply.raw.writeHead(result.reply.status, {
            'Cache-Control': 'no-store',
            ...(rendered && {
              'Content-Type': 'application/json; charset=utf-8',
            }),
          });
          reply.raw.end(rendered);
          return true;
        });
        // InFlightActions uses a reply return, but success is already admitted.
        if (ok) return result.reply;
      }
      throw new StorageUnavailable();
    };
    const result = action
      ? await actions.run(action, run, conflict)
      : await run();
    return reply.sent ? undefined : result;
  }
}

export function topicHandlers(
  resolve: () => TopicsHttp,
  actions: InFlightActions,
  conflict: (code: ErrorCode) => void,
  now: () => number,
) {
  const binds =
    <K extends Operation>(route: K) =>
    (input: Input<K>, reply: FastifyReply) =>
      resolve().handle(route, input, reply, actions, conflict, now);
  return {
    listTopics: binds('listTopics'),
    getTopic: binds('getTopic'),
    createTopic: binds('createTopic'),
    updateTopic: binds('updateTopic'),
    archiveTopic: binds('archiveTopic'),
    deleteTopic: binds('deleteTopic'),
    mergeTopic: binds('mergeTopic'),
    listTopicMappings: binds('listTopicMappings'),
    addTopicMapping: binds('addTopicMapping'),
    updateTopicMapping: binds('updateTopicMapping'),
    deleteTopicMapping: binds('deleteTopicMapping'),
    listTopicMappingOptions: binds('listTopicMappingOptions'),
    listConversationTopics: binds('listConversationTopics'),
    setConversationTopic: binds('setConversationTopic'),
  };
}
