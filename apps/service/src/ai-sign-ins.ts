import { connectionsInUse, privateLogins } from '@accomplice/ai';
import type { CommittedReader } from '@accomplice/store';
import type { Adapters, PrivateLogins } from './ai-adapters.js';
import type { AiDatabase } from './database-protocol.js';

/** Allowed for removing the attempts that a stop interrupts. */
const stopMs = 5000;
const longestDelay = 300_000;

/** For the service log. The reason is one of the fixed codes. */
export type ReportSignIn = (
  code: string,
  login?: string,
  reason?: string,
) => void;

/**
 * Runs the sign-ins that the database says are waiting, and removes every
 * private sign-in that it no longer names: a finished or cancelled attempt, a
 * replaced account, a disconnected one, or what a crash left behind.
 */
export class SignIns {
  readonly #running = new Map<
    string,
    { stop: AbortController; logins: PrivateLogins | undefined }
  >();
  readonly #ended = new Set<Promise<void>>();
  readonly #removing = new Set<string>();
  /** Sign-ins that could not be removed, with the next try. */
  readonly #failed = new Map<string, { delay: number; at: number }>();
  readonly #stop = new AbortController();
  #retry: ReturnType<typeof setTimeout> | undefined;
  constructor(
    private readonly db: Pick<AiDatabase, 'aiFinishSignIn'>,
    private readonly reader: CommittedReader,
    private readonly adapters: Adapters,
    /** An attempt has ended, and may have changed an account. */
    private readonly finished: (connectionId: string) => void,
    private readonly report: ReportSignIn,
  ) {}

  /** Bring this Mac in line with the database. Safe to call at any time. */
  follow() {
    if (this.#stop.signal.aborted) return;
    const waiting = this.reader.readCommitted((db) =>
      connectionsInUse(db).flatMap(({ id, kind, signIn }) =>
        signIn?.state === 'waiting' ? [{ id, kind, ...signIn }] : [],
      ),
    );
    for (const [attempt, { stop }] of this.#running)
      if (!waiting.some((item) => item.attempt === attempt)) stop.abort();
    for (const item of waiting) {
      if (this.#running.has(item.attempt)) continue;
      const stop = new AbortController();
      const { logins } = this.adapters[item.kind] ?? {};
      this.#running.set(item.attempt, { stop, logins });
      const ended = this.#run(item, stop)
        .finally(() => {
          this.#running.delete(item.attempt);
          this.#ended.delete(ended);
          this.follow();
        })
        .catch(() => {});
      this.#ended.add(ended);
    }
    for (const adapter of Object.values(this.adapters))
      if (adapter.logins) void this.#sweep(adapter.logins);
  }

  async #run(
    {
      id,
      kind,
      attempt,
      expiresAt,
    }: { id: string; kind: string; attempt: string; expiresAt: number },
    stop: AbortController,
  ) {
    const { logins, inspect } = this.adapters[kind] ?? {};
    let late = false;
    const deadline = setTimeout(
      () => {
        late = true;
        stop.abort();
      },
      Math.max(0, expiresAt - Date.now()),
    );
    const signedIn = await Promise.resolve(
      logins?.signIn(attempt, expiresAt, stop.signal),
    ).catch(() => false);
    clearTimeout(deadline);
    const seen = stop.signal.aborted
      ? undefined
      : await inspect?.(attempt, stop.signal);
    // These also stop a sign-in from starting, and trying again can't help.
    const unsupported =
      seen?.kind === 'incompatible' &&
      (seen.reason === 'version-unsupported' ||
        seen.reason === 'isolation-unverified');
    const value = late
      ? ({ kind: 'timed-out' } as const)
      : ((signedIn || unsupported) && seen) || { kind: 'unavailable' as const };
    if (
      !stop.signal.aborted &&
      (value.kind === 'incompatible' || value.kind === 'unavailable')
    )
      this.report(
        'claude_sign_in_failed',
        attempt,
        value.kind === 'incompatible' ? value.reason : value.kind,
      );
    // Until this is saved the attempt still counts, so keep trying.
    for (let delay = 1000; late || !stop.signal.aborted; delay *= 2) {
      try {
        await this.db.aiFinishSignIn({ id, attempt, value });
        this.finished(id);
        return;
      } catch {
        if (this.#stop.signal.aborted) return;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.min(delay, 30_000));
          this.#stop.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
  }

  async #sweep(logins: PrivateLogins) {
    let found: string[];
    let named: Set<string>;
    try {
      found = await logins.list();
      if (this.#stop.signal.aborted || !found.length) return;
      // Read this after the list. An attempt is saved before its folder exists.
      named = this.reader.readCommitted(privateLogins);
    } catch {
      this.report('claude_sign_ins_unreadable');
      return;
    }
    for (const login of found) {
      if (
        named.has(login) ||
        this.#running.has(login) ||
        this.#removing.has(login) ||
        (this.#failed.get(login)?.at ?? 0) > Date.now()
      )
        continue;
      this.#removing.add(login);
      const removed = this.#remove(logins, login).finally(() => {
        this.#removing.delete(login);
        this.#ended.delete(removed);
      });
      this.#ended.add(removed);
    }
  }
  async #remove(logins: PrivateLogins, login: string) {
    if (await logins.forget(login, this.#stop.signal).catch(() => false)) {
      this.#failed.delete(login);
      return;
    }
    if (this.#stop.signal.aborted) return;
    const before = this.#failed.get(login);
    const delay = Math.min((before?.delay ?? 2500) * 2, longestDelay);
    this.#failed.set(login, { delay, at: Date.now() + delay });
    if (!before) this.report('claude_sign_out_will_retry', login);
    this.#again();
  }
  #again() {
    clearTimeout(this.#retry);
    const now = Date.now();
    const later = [...this.#failed.values()].flatMap(({ at }) =>
      at > now ? [at - now] : [],
    );
    if (!later.length) return;
    this.#retry = setTimeout(
      () => {
        this.follow();
        this.#again();
      },
      Math.min(...later),
    );
    this.#retry.unref();
  }

  /** End every sign-in under way, and remove what it left if there is time. */
  async close() {
    const interrupted = [...this.#running];
    for (const [, { stop }] of interrupted) stop.abort();
    this.#stop.abort();
    clearTimeout(this.#retry);
    if (!this.#ended.size) return;
    const limit = AbortSignal.timeout(stopMs);
    const left = Promise.allSettled(this.#ended).then(() =>
      Promise.allSettled(
        interrupted.map(([login, { logins }]) => logins?.forget(login, limit)),
      ),
    );
    await Promise.race([
      left,
      new Promise((resolve) => limit.addEventListener('abort', resolve)),
    ]);
  }
}
