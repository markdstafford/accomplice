import { omit, type SessionObservation } from '@accomplice/ai';
import {
  tooLarge,
  type Adapters,
  type NotReady,
  type Ready,
  type SendResult,
} from './ai-adapters.js';
import type {
  BeginCall,
  CallObservation,
  CallPort,
  DispatchIdentity,
} from './ai-jobs.js';
import type { SendPermits } from './ai-send-permits.js';

export type ConnectionObservation = {
  id: string;
  /** The generation it was looked at under. A later one wins. */
  generation: number;
  value: SessionObservation;
};
export interface DispatchDatabase {
  aiInspect(request: DispatchIdentity): Promise<CallObservation>;
  aiBegin(request: BeginCall): Promise<CallObservation>;
  aiObserveConnection(seen: ConnectionObservation): Promise<void>;
}

/**
 * The only path to a model: prepare without sending, get a permit saved by the
 * database, then send. Whatever happens in between withdraws the permit, and
 * the call reports that nothing left.
 */
export function broker(
  database: DispatchDatabase,
  adapters: Adapters,
  permits: SendPermits,
): CallPort {
  return async (request, signal) => {
    const identity = omit(request, 'inference');
    const inspected = await database.aiInspect(identity);
    if (inspected.status === 'dispatch')
      throw new Error('Unexpected inspection');
    if (inspected.status !== 'inspect') return inspected;
    const { connection } = inspected.value;
    const adapter = adapters[connection.kind];
    if (!adapter) throw new Error('No adapter for this connection');
    const prepared: Ready | NotReady = await adapter.prepare(
      inspected.value,
      request,
      signal,
    );
    if ('status' in prepared) {
      if (prepared.status !== 'seen') return prepared;
      if (signal.aborted) return { status: 'stopped' };
      if (prepared.seen.kind === 'incompatible')
        permits.withdraw(connection.id);
      await database.aiObserveConnection({
        id: connection.id,
        generation: connection.generation,
        value: prepared.seen,
      });
      return { status: 'recheck' };
    }
    try {
      if (signal.aborted) return { status: 'stopped' };
      const begun = await database.aiBegin({
        request: identity,
        observed: {
          binding: connection.binding,
          generation: connection.generation,
          keyPresent: prepared.keyPresent,
          ...(tooLarge(prepared) && { tooLarge: true as const }),
        },
      });
      if (begun.status === 'inspect')
        throw new Error('Unexpected dispatch reply');
      if (begun.status !== 'dispatch') return begun;
      const permit = permits.issue(connection.id, signal);
      let result: SendResult | { status: 'unavailable' };
      let refused: boolean;
      try {
        result = await prepared.send(permit);
        refused = !permit.used && !permit.open;
      } finally {
        permits.release(permit);
      }
      if (result.status === 'unavailable')
        return { status: 'withdrawn', unavailable: permit.used };
      if (refused) return { status: 'withdrawn' };
      // It failed before the permit was needed, so nothing left.
      if (!permit.used) return { ...result, delivery: { handoff: 'not-sent' } };
      if (result.status === 'failure' && result.review)
        permits.withdraw(connection.id);
      return signal.aborted ? { status: 'stopped' } : result;
    } finally {
      prepared.close();
    }
  };
}
