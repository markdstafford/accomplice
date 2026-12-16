import { randomUUID } from 'node:crypto';
import type {
  ContractReply,
  SlackCheck,
  SlackTokens,
  ValidationNotice,
} from '@accomplice/contract';
import type { SlackValidator } from '@accomplice/source-slack';
import type { ActionIdentity } from '@accomplice/store';
import { errorReply } from '../actions.js';
import { StorageUnavailable } from '../database-client.js';
import type { SourceDatabase } from '../database-protocol.js';
import type { ManagedSecrets } from '../managed-secrets.js';
import { sourceConflict, type SourceState } from './state.js';

const firstBackoff = 15_000;
const maxBackoff = 300_000;
type Trigger = 'setup' | 'startup' | 'recheck' | 'retry';
type Diagnostic = {
  code: 'slack_validation';
  trigger: Trigger;
  durationMs: number;
  outcome:
    SlackCheck['outcome'] | 'suppressed' | 'local-unavailable' | 'canceled';
};
type Pending = { id: string; timer: ReturnType<typeof setTimeout> };

export class SourceCoordinator {
  #tail = Promise.resolve();
  #stop = new AbortController();
  #pending: Pending | undefined;
  #backoff = firstBackoff;
  #candidateRetryAt = 0;

  constructor(
    private readonly database: SourceDatabase,
    private readonly secrets: ManagedSecrets,
    private readonly validate: SlackValidator,
    private readonly now: () => number,
    private readonly log: (event: Diagnostic) => void,
    private readonly liveChanged?: () => void,
  ) {}

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(() => {
      this.#available();
      return work();
    });
    this.#tail = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  #available() {
    if (this.#stop.signal.aborted) throw new StorageUnavailable();
  }

  start(): void {
    void this.#serial(() => this.#background('startup')).catch(() => {});
  }

  beginDrain(): void {
    this.#stop.abort();
    this.#clear();
  }

  async close(): Promise<void> {
    this.beginDrain();
    await this.#tail;
  }

  async list(): Promise<ContractReply> {
    const state = await this.database.slackState(this.now());
    return { status: 200, body: { sources: state ? [state.source] : [] } };
  }

  requestSync(action: ActionIdentity, id?: string): Promise<ContractReply> {
    this.#available();
    return this.database.commitSource({
      action,
      now: this.now(),
      effect: id === undefined ? { kind: 'client-open' } : { kind: 'sync', id },
    });
  }

  #clear(reset = false): void {
    if (this.#pending) clearTimeout(this.#pending.timer);
    this.#pending = undefined;
    if (reset) this.#backoff = firstBackoff;
  }

  #schedule(id: string, at: number): void {
    if (this.#stop.signal.aborted) return;
    this.#clear();
    const timer = setTimeout(
      () => {
        void this.#serial(async () => {
          if (this.#pending?.timer !== timer) return; // already replaced by a newer action
          this.#pending = undefined;
          if (this.now() < at) this.#schedule(id, at);
          else await this.#background('retry', id);
        }).catch(() => {});
      },
      Math.max(0, Math.min(2_147_483_647, at - this.now())),
    );
    this.#pending = { id, timer };
    timer.unref();
  }

  async #background(trigger: 'startup' | 'retry', id?: string) {
    const started = this.now();
    let state: SourceState | null = null;
    try {
      state = await this.database.slackState(this.now());
      if (
        !state ||
        (id !== undefined && id !== state.source.id) ||
        state.source.status !== 'connected'
      )
        return;
      if (state.validationRetryAt !== undefined) {
        this.#schedule(state.source.id, state.validationRetryAt);
        this.#report(trigger, started, 'suppressed');
      } else await this.#savedCheck(state, trigger);
    } catch {
      this.#report(
        trigger,
        started,
        this.#stop.signal.aborted ? 'canceled' : 'local-unavailable',
      );
      // Retain the target across a failed read; a timer cannot adopt a different source.
      if (state || id)
        this.#schedule(
          state?.source.id ?? id!,
          this.now() + this.#nextBackoff(),
        );
    }
  }

  async #replay(action: ActionIdentity): Promise<ContractReply | undefined> {
    const prior = await this.database.lookupSourceAction(action);
    if (prior.state === 'conflict') return errorReply('idempotency_key_reused');
    if (prior.state === 'replay') return prior.reply;
    return undefined;
  }

  #nextBackoff(): number {
    const next = this.#backoff;
    this.#backoff = Math.min(maxBackoff, next * 2);
    return next;
  }

  #report(
    trigger: Trigger,
    started: number,
    outcome: Diagnostic['outcome'],
  ): void {
    this.log({
      code: 'slack_validation',
      trigger,
      durationMs: Math.max(0, this.now() - started),
      outcome,
    });
  }

  async #savedCheck(
    state: SourceState,
    trigger: Exclude<Trigger, 'setup'>,
    action?: ActionIdentity,
  ): Promise<ContractReply> {
    this.#clear();
    const started = this.now();
    const [userToken, appToken] = await this.secrets.readPair(state.readable);
    this.#available();
    let check: SlackCheck =
      userToken && appToken
        ? await this.validate(
            { userToken, appToken },
            { saved: state.source, signal: this.#stop.signal },
          )
        : {
            outcome: 'needs-attention',
            issue: {
              code: 'invalid-token',
              credentialRole: userToken ? 'app' : 'user',
            },
          };
    this.#available();
    const now = this.now();
    let retryAt: number | undefined;
    if (check.outcome === 'check-deferred') {
      retryAt = check.notice.retryAt ?? now + this.#nextBackoff();
      if (check.rateLimited)
        check = { ...check, notice: { ...check.notice, retryAt } };
    }
    const reply = await this.database.commitSource({
      ...(action ? { action } : {}),
      now,
      effect: {
        kind: 'check',
        id: state.source.id,
        version: state.version,
        check,
      },
    });
    if (reply.status === 200) {
      this.liveChanged?.();
      if (retryAt === undefined) this.#clear(true);
      else this.#schedule(state.source.id, retryAt);
      this.#report(trigger, started, check.outcome);
    }
    return reply;
  }

  submit(
    action: ActionIdentity,
    { userToken, appToken, sourceId }: SlackTokens,
  ): Promise<ContractReply> {
    return this.#serial(async () => {
      const replay = await this.#replay(action);
      if (replay) return replay;
      const state = await this.database.slackState(this.now());
      const conflict = sourceConflict(state?.source, sourceId);
      if (conflict) return errorReply(conflict);
      const started = this.now();
      const target = sourceId === undefined ? {} : { target: sourceId };
      try {
        const blockedUntil = Math.max(
          this.#candidateRetryAt,
          state?.validationRetryAt ?? 0,
        );
        let check: SlackCheck =
          blockedUntil > started
            ? {
                outcome: 'check-deferred',
                notice: { code: 'slack-unreachable', retryAt: blockedUntil },
                rateLimited: true,
              }
            : await this.validate(
                { userToken, appToken },
                { signal: this.#stop.signal },
              );
        this.#available();
        if (
          check.outcome === 'verified' &&
          state &&
          (state.source.workspaceId !== check.identity.workspaceId ||
            state.source.slackUserId !== check.identity.slackUserId)
        ) {
          check = {
            outcome: 'needs-attention',
            issue: { code: 'workspace-mismatch' },
          };
        }
        if (check.outcome !== 'verified') {
          if (check.outcome === 'check-deferred' && check.rateLimited) {
            this.#candidateRetryAt =
              check.notice.retryAt ?? this.now() + firstBackoff;
            const notice: ValidationNotice = {
              ...check.notice,
              retryAt: this.#candidateRetryAt,
            };
            check = { ...check, notice };
          }
          const reply = await this.database.commitSource({
            action,
            now: this.now(),
            effect: { kind: 'candidate', ...target, check },
          });
          if (reply.status === 200)
            this.#report('setup', started, check.outcome);
          return reply;
        }
        const id = sourceId ?? randomUUID();
        const verified = check;
        const reply = await this.secrets.stagePair(
          [userToken, appToken],
          () => this.database.reserveSecretPair(),
          (slots) =>
            this.database.commitSource({
              action,
              now: this.now(),
              effect: {
                kind: 'candidate',
                ...target,
                id,
                slots,
                check: verified,
              },
            }),
        );
        if (reply.status === 200) {
          this.#clear(true);
          this.#report('setup', started, check.outcome);
          this.liveChanged?.();
        }
        return reply;
      } catch (error) {
        this.#report(
          'setup',
          started,
          this.#stop.signal.aborted ? 'canceled' : 'local-unavailable',
        );
        throw error;
      }
    });
  }

  recheck(action: ActionIdentity, id: string): Promise<ContractReply> {
    return this.#serial(async () => {
      const replay = await this.#replay(action);
      if (replay) return replay;
      const state = await this.database.slackState(this.now());
      if (state?.source.id !== id) return errorReply('not_found');
      if (state.source.status !== 'connected')
        return errorReply('source_state_conflict');
      const started = this.now();
      if (state.validationRetryAt !== undefined) {
        const reply = await this.database.commitSource({
          action,
          now: started,
          effect: { kind: 'suppress', id, version: state.version },
        });
        if (reply.status === 200)
          this.#report('recheck', started, 'suppressed');
        return reply;
      }
      try {
        return await this.#savedCheck(state, 'recheck', action);
      } catch (error) {
        this.#report(
          'recheck',
          started,
          this.#stop.signal.aborted ? 'canceled' : 'local-unavailable',
        );
        this.#schedule(id, this.now() + this.#nextBackoff());
        throw error;
      }
    });
  }

  mutate(
    action: ActionIdentity,
    kind: 'disconnect' | 'forget',
    id: string,
  ): Promise<ContractReply> {
    return this.#serial(async () => {
      const replay = await this.#replay(action);
      if (replay) return replay;
      const result = await this.database.commitSource({
        action,
        now: this.now(),
        effect: { kind, id },
      });
      if (result.status === 204) {
        this.liveChanged?.();
        if (this.#pending?.id === id) this.#clear(true);
        else this.#backoff = firstBackoff;
        if (kind === 'disconnect') void this.secrets.collect();
      }
      return result;
    });
  }
}
