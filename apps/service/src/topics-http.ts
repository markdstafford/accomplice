import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  routes,
  type ContractReply,
  type ErrorCode,
} from '@accomplice/contract';
import type { FastifyReply } from 'fastify';
import {
  actionIdentity,
  canonical,
  errorReply,
  type InFlightActions,
} from './actions.js';
import type { CoveredHttp } from './covered-http.js';
import type { Input } from './http-contract.js';
import type { TopicRequest } from './topics-writer.js';

type Operation = TopicRequest['route'];

export class TopicsHttp {
  constructor(
    private covered: CoveredHttp,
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
    const run = (): Promise<ContractReply> =>
      this.covered.publish(
        { family: 'topics', request, at: now() },
        reply,
        (page) => ({
          ...page,
          nextCursor: this.#cursor(
            action && 'id' in page
              ? canonical(['getTopic', { topicId: page.id }])
              : scope,
            page.nextCursor,
          ),
        }),
      );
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
