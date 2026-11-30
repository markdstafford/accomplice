import { createHash, createHmac } from 'node:crypto';
import {
  errors,
  routes,
  validateReply,
  type ContractReply,
  type ErrorCode,
  type RouteInput,
} from '@accomplice/contract';
import {
  executeAction,
  type ActionIdentity,
  type ApplicationDatabase,
  type DatabaseTransaction,
  type ConfigurationStore,
  type ReceiptScopes,
  type SecretMetadata,
} from '@accomplice/store';
import type { SecretActivation } from './database-protocol.js';
import { mutateScratch, type ScratchInput } from './dev/scratch/actions.js';

export type Mutation =
  | {
      route: 'putConfig';
      params: RouteInput<'putConfig', 'params'>;
      body: RouteInput<'putConfig', 'body'>;
    }
  | ScratchInput;
export interface MutationRequest {
  identity: ActionIdentity;
  input: Mutation;
  updatedAtMs: number;
}

export function errorReply(code: ErrorCode): ContractReply {
  const [status, message] = errors[code];
  return { status, body: { error: { code, message } } };
}

// Encode directly so even integer-like keys and "__proto__" sort without object mutation.
export function canonical(value: unknown): string {
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(object)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(object[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

export function secretReceiptKey(bearer: Buffer): Buffer {
  return createHmac('sha256', bearer)
    .update('accomplice/action-receipts/secret/v1')
    .digest();
}

export function actionIdentity(
  identity: string,
  route: string,
  params: unknown,
  body: unknown,
  key?: Buffer,
): ActionIdentity {
  const digest = key ? createHmac('sha256', key) : createHash('sha256');
  const requestHash = digest
    .update(canonical([route, params, undefined, body]))
    .digest('hex');
  return { identity, route, requestHash };
}

export class InFlightActions {
  readonly #hashes = new Map<string, string>();
  async run(
    { identity, requestHash }: ActionIdentity,
    act: () => Promise<ContractReply>,
    conflict: (code: ErrorCode) => void,
  ) {
    const pending = this.#hashes.get(identity);
    if (pending !== undefined) {
      const code =
        pending === requestHash
          ? 'idempotency_in_progress'
          : 'idempotency_key_reused';
      conflict(code);
      return errorReply(code);
    }
    this.#hashes.set(identity, requestHash);
    try {
      return await act();
    } finally {
      this.#hashes.delete(identity);
    }
  }
}

export function performAction(
  db: ApplicationDatabase,
  config: ConfigurationStore,
  request: MutationRequest,
  scopes?: ReceiptScopes,
  onManagerFieldChanged?: (tx: DatabaseTransaction) => void,
): ContractReply {
  const { identity, input, updatedAtMs } = request;
  return (
    executeAction(
      db,
      identity,
      Date.now,
      (tx) => {
        if (input.route !== 'putConfig') return mutateScratch(tx, input);
        const {
          params: { namespace, key },
          body: { value },
        } = input;
        const manager = namespace === 'slack' && key === 'managerFieldLabel';
        const prior = manager ? config.list(namespace) : undefined;
        const result = config.putInTransaction(
          tx,
          namespace,
          key,
          value,
          updatedAtMs,
        );
        if (
          manager &&
          result.ok &&
          prior?.ok &&
          (prior.value.find((record) => record.key === key)?.value ?? null) !==
            result.value.value
        )
          onManagerFieldChanged?.(tx);
        return result.ok
          ? { status: 200, body: result.value }
          : errorReply(result.code);
      },
      (reply) => validateReply(routes[input.route], reply),
      scopes,
    ) ?? errorReply('idempotency_key_reused')
  );
}

export function activateSecret(
  database: ApplicationDatabase,
  metadata: SecretMetadata,
  input: SecretActivation,
): ContractReply {
  const { action, name, slot } = input;
  const put = action.route === routes.putSecret.operationId;
  const route = put ? routes.putSecret : routes.deleteSecret;
  if (action.route !== route.operationId || put !== (slot !== null))
    throw new Error('Invalid secret activation');
  return (
    executeAction(
      database,
      action,
      Date.now,
      (tx) => {
        metadata.bind(tx, name, slot);
        return put
          ? { status: 200, body: { name, present: true } }
          : { status: 204 };
      },
      (reply) => validateReply(route, reply),
      metadata.secretReceipts,
    ) ?? errorReply('idempotency_key_reused')
  );
}
