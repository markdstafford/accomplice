import {
  routes,
  validateReply,
  type ContractReply,
  type ErrorCode,
} from '@accomplice/contract';
import { readLogHead, type CommittedReader } from '@accomplice/store';
import type { FastifyReply } from 'fastify';
import { actionIdentity, type InFlightActions } from './actions.js';
import { StorageUnavailable } from './database-client.js';
import type { Input } from './http-contract.js';
import type { PublicationPermit } from './live/permit.js';
import type { ProfileRequest, ProfileResponse } from './profile-writer.js';

type Route = Exclude<ProfileRequest['route'], 'listParticipants'>;
export class ProfileHttp {
  constructor(
    private readonly reader: CommittedReader,
    private readonly permit: PublicationPermit,
    private readonly worker: {
      profileRequest(input: ProfileRequest): Promise<ProfileResponse>;
    },
  ) {}

  async publish(
    input: ProfileRequest,
    reply: FastifyReply,
    map?: (body: unknown) => unknown,
  ): Promise<ContractReply> {
    for (let i = 0; i < 3; i++) {
      const result = await this.worker.profileRequest(input);
      const body = validateReply(routes[input.route], {
        ...result.reply,
        body:
          map && result.reply.status === 200
            ? map(result.reply.body)
            : result.reply.body,
      });
      if (result.reply.status >= 400) return result.reply;
      const rendered = JSON.stringify(body);
      const admitted = await this.permit.run(() => {
        if (reply.raw.destroyed || reply.raw.writableEnded) return true;
        if (
          this.reader.readCommitted((db) => readLogHead(db).head) !==
          result.head
        )
          return false;
        reply.hijack();
        reply.raw.writeHead(result.reply.status, {
          'Cache-Control': 'no-store',
          ...(rendered === undefined
            ? {}
            : { 'Content-Type': 'application/json; charset=utf-8' }),
        });
        reply.raw.end(rendered);
        return true;
      });
      if (admitted) return result.reply;
    }
    throw new StorageUnavailable();
  }
}

export function profileHandlers(
  resolve: () => ProfileHttp,
  actions: InFlightActions,
  conflict: (code: ErrorCode) => void,
  now: () => number,
) {
  const bind =
    <K extends Route>(route: K) =>
    async (input: Input<K>, reply: FastifyReply) => {
      const run = async (request: ProfileRequest) =>
        resolve().publish(request, reply);
      const params = input.params as
        { participantId?: string; placeId?: string } | undefined;
      const body = input.body as { participantId?: string } | undefined;
      const at = now();
      const action = actionIdentity(input.identity, route, params, body);
      const result =
        route === 'getProfile' || route === 'getProfileSuggestions'
          ? await run({ route })
          : await actions.run(
              action,
              () => {
                if (
                  route === 'addImportantPlace' ||
                  route === 'removeImportantPlace'
                )
                  return run({ route, placeId: params!.placeId!, action, at });
                return run({
                  route: route as
                    'putProfileManager' | 'addProfileVip' | 'removeProfileVip',
                  participantId: body?.participantId ?? params!.participantId!,
                  action,
                  at,
                });
              },
              conflict,
            );
      return reply.sent ? undefined : result;
    };
  return {
    getProfile: bind('getProfile'),
    getProfileSuggestions: bind('getProfileSuggestions'),
    putProfileManager: bind('putProfileManager'),
    addProfileVip: bind('addProfileVip'),
    removeProfileVip: bind('removeProfileVip'),
    addImportantPlace: bind('addImportantPlace'),
    removeImportantPlace: bind('removeImportantPlace'),
  };
}
