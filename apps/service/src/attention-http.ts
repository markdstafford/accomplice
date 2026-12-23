import type { FastifyReply } from 'fastify';
import type { ContractReply, ErrorCode } from '@accomplice/contract';
import type { AttentionCommand } from '@accomplice/attention';
import type { AttentionReadRequest } from './database-protocol.js';
import type { CoveredHttp } from './covered-http.js';
import type { Input } from './http-contract.js';
import { actionIdentity, type InFlightActions } from './actions.js';

export class AttentionHttp {
  constructor(private readonly covered: CoveredHttp) {}

  async action(
    command: AttentionCommand,
    key: string,
    reply: FastifyReply,
    actions: InFlightActions,
    conflict: (code: ErrorCode) => void,
  ) {
    const identity = actionIdentity(
      key,
      command.route,
      command.params,
      command.body,
    );
    const result = await actions.run(
      identity,
      () => this.read({ kind: 'action', identity, command }, reply),
      conflict,
    );
    return reply.sent ? undefined : result;
  }

  async read(
    request: AttentionReadRequest,
    reply: FastifyReply,
  ): Promise<ContractReply> {
    return this.covered.publish({ family: 'attention', request }, reply);
  }
}

export function attentionActionHandlers(
  resolve: () => AttentionHttp,
  actions: InFlightActions,
  conflict: (code: ErrorCode) => void,
) {
  const bind =
    <K extends AttentionCommand['route']>(route: K) =>
    ({ params, body, identity }: Input<K>, reply: FastifyReply) =>
      resolve().action(
        { route, params, body } as AttentionCommand,
        identity,
        reply,
        actions,
        conflict,
      );
  return {
    markItemDone: bind('markItemDone'),
    muteItem: bind('muteItem'),
    openItem: bind('openItem'),
    undoAttentionChoice: bind('undoAttentionChoice'),
  };
}
