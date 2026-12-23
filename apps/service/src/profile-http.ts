import type { ContractReply, ErrorCode } from '@accomplice/contract';
import type { FastifyReply } from 'fastify';
import { actionIdentity, type InFlightActions } from './actions.js';
import type { CoveredHttp } from './covered-http.js';
import type { Input } from './http-contract.js';
import type { ProfileRequest } from './profile-writer.js';

type Route = Exclude<
  ProfileRequest['route'],
  'listParticipants' | 'getAccountParticipant'
>;
export class ProfileHttp {
  constructor(private readonly covered: CoveredHttp) {}

  publish(
    request: ProfileRequest,
    reply: FastifyReply,
    map?: (body: Record<string, unknown> & { nextCursor: string }) => unknown,
  ): Promise<ContractReply> {
    return this.covered.publish({ family: 'profile', request }, reply, map);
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
