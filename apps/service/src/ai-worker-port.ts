import type { CallPort, CallResult } from './ai-jobs.js';
import type { Response } from './database-protocol.js';

/** One request per admitted queue call. Cancellation does not release a lease's
 * local pacing slot until the broker has stopped processing that request. */
export class AiWorkerPort {
  readonly #pending = new Map<string, (value: CallResult) => void>();
  constructor(private readonly send: (message: Response) => void) {}
  call: CallPort = (request, signal) => {
    signal.throwIfAborted();
    const cancel = () => this.send({ type: 'ai_cancel', callId: request.id });
    return new Promise<CallResult>((resolve) => {
      this.#pending.set(request.id, (result) => {
        signal.removeEventListener('abort', cancel);
        resolve(result);
      });
      signal.addEventListener('abort', cancel, { once: true });
      this.send({ type: 'ai_call', request });
    });
  };
  resolve(callId: string, result: CallResult) {
    const finish = this.#pending.get(callId);
    this.#pending.delete(callId);
    finish?.(result);
  }
}
