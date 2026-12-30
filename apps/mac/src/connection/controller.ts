import {
  snapshotRequiredReason,
  type SnapshotRequiredReason,
} from '@accomplice/contract';
import { ApiError, createClient, TransportError } from '@accomplice/sdk';
import type { LiveView, Session } from '../live/use-live-view.js';
import { AttentionActions } from '../live/attention-actions.js';
import { bounded, Deadline, delay, paintStarting, wait } from './async.js';
import {
  registrationFailureMessage,
  type BackgroundStatus,
  type ConnectionInfo,
  type NativeClient,
  type PowerEvent,
  type ReplacementStart,
} from './native.js';
import { State } from './state.js';

type Phase =
  | 'connecting'
  | 'waiting-for-keychain'
  | 'starting'
  | 'ready'
  | 'reconnecting'
  | 'not-installed'
  | 'unavailable'
  | 'approval-required'
  | 'maintenance-hold'
  | 'preparation-required'
  | 'removal-pending'
  | 'removed'
  | 'setup-pending';
export interface ConnectionState {
  phase: Phase;
  session: Session | undefined;
  healthy: boolean;
  guidance?: string;
  background?: BackgroundStatus | 'invalid';
  failure?: 'view';
  recoveredUpdate?: boolean;
  replacement?:
    | { state: 'getting-ready' | 'saving-copy'; version: string }
    | { state: 'wrong-copy' }
    | { state: 'migration-failed'; backupVerified?: boolean }
    | Exclude<ReplacementStart, { state: 'active' }>;
}

interface Attempt {
  abort: AbortController;
  deadline: ReturnType<typeof setTimeout> | undefined;
  deadlineAt: number;
  checking: boolean;
  requestedStart: boolean;
  reread: boolean;
  retriedAuthorization: boolean;
  recovering: boolean;
  backoff: number;
}

type ConnectionDiagnostic =
  | {
      code:
        'start-requested' | 'agent-absent' | 'reconnect' | 'deadline-exceeded';
    }
  | { code: 'ready'; elapsedMs: number }
  | { code: 'resnapshot'; reason: SnapshotRequiredReason };

export const attemptMs = 30_000;
const callMs = 5_000;
const lifecycleProbeMs = 2_000;
const blocked = (
  status: Phase | ConnectionState['background'],
): status is Extract<
  Phase,
  | 'approval-required'
  | 'maintenance-hold'
  | 'preparation-required'
  | 'removal-pending'
  | 'removed'
  | 'setup-pending'
> =>
  status === 'approval-required' ||
  status === 'maintenance-hold' ||
  status === 'preparation-required' ||
  status === 'removal-pending' ||
  status === 'removed' ||
  status === 'setup-pending';
const keychainStatusMs = 250;
const heldHealthProbeMs = 2_000;
const authorizationRejected = (error: unknown) =>
  error instanceof ApiError && error.code === 'unauthorized';
const noAnswer = (error: unknown) =>
  error instanceof TransportError || error instanceof Deadline;
const notReady = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === 'starting' || error.code === 'storage_unavailable');

function validatedOrigin(baseUrl: string) {
  const match = /^http:\/\/127\.0\.0\.1:([0-9]{1,5})$/.exec(baseUrl);
  if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535)
    throw new Error('Invalid local service origin');
  return new URL(baseUrl).origin;
}

export class ConnectionController {
  readonly state = new State<ConnectionState>({
    phase: 'connecting',
    session: undefined,
    healthy: false,
  });
  #attempt: Attempt | undefined;
  #pendingInfo: Promise<ConnectionInfo> | undefined;
  #idle: AbortController | undefined;
  #healthCheck: AbortController | undefined;
  readonly #resnapshots = new Set<SnapshotRequiredReason>();
  #origin: string | undefined;
  #secret: string | null = null;
  #session: Session | undefined;
  #attention: AttentionActions | undefined;
  #id = 0;
  #readyOnce = false;
  #clientOpen: AbortController | undefined;
  #closed = true;
  #asleep = false;
  #background: ConnectionState['background'];
  #readingBackground: Promise<boolean> | undefined;
  #lifecycleTimer: ReturnType<typeof setInterval> | undefined;
  #generation = 0;
  #starting = false;
  #resuming = false;
  #installedRelease: string | undefined;
  #replacementPending = false;
  #recoveredUpdate = false;

  constructor(
    private readonly native: NativeClient,
    private readonly view: LiveView,
    private readonly fetch: typeof globalThis.fetch | undefined,
    private readonly paint = paintStarting,
    private readonly visible = () => !document.hidden,
    private readonly log: (entry: ConnectionDiagnostic) => void = (entry) =>
      console.info(entry),
  ) {}

  get attention() {
    return this.#attention;
  }

  open() {
    if (!this.#closed) return;
    this.#closed = false;
    this.#clientOpen = new AbortController();
    this.#generation += 1;
    this.retry();
    if (this.native.backgroundStatus) {
      this.#lifecycleTimer = setInterval(() => {
        if (this.#background !== 'development') this.focus();
      }, lifecycleProbeMs);
    }
  }

  close() {
    this.#closed = true;
    this.#clientOpen?.abort();
    this.#clientOpen = undefined;
    this.#generation += 1;
    clearInterval(this.#lifecycleTimer);
    this.#readingBackground = undefined;
    this.#background = undefined;
    this.#starting = false;
    this.#cancel();
    this.#attention?.dispose();
    this.#attention = undefined;
    this.view.clear();
    this.#secret = null;
    this.#session = undefined;
    this.#readyOnce = false;
    this.#installedRelease = undefined;
    this.#replacementPending = false;
    this.#asleep = false;
  }

  selectView = (viewId: string) => {
    if (!this.view.select(viewId)) return;
    if (this.state.get().healthy && this.#session && this.#idle) {
      this.#resnapshots.clear();
      this.#publish('ready', true);
      this.#followView(this.#session, this.#idle.signal);
    } else this.#connect();
  };

  retry = () => {
    if (
      this.#closed ||
      this.#asleep ||
      this.#starting ||
      (this.#attempt && this.#pendingInfo)
    )
      return;
    if (!this.native.backgroundStatus) {
      this.#connect();
      return;
    }
    this.#starting = true;
    const generation = this.#generation;
    void this.#readBackground().then((allowed) => {
      if (generation !== this.#generation) return;
      this.#starting = false;
      if (allowed) this.#connect();
    });
  };

  resumeUpdate = () => {
    const replacement = this.state.get().replacement;
    if (
      this.#closed ||
      this.#asleep ||
      this.#resuming ||
      !this.native.resumeUpdate ||
      replacement?.state !== 'pending' ||
      !replacement.resume ||
      replacement.approval
    )
      return;
    this.#resuming = true;
    // Remove the action before invoking native; a second click cannot queue.
    this.state.set({
      ...this.state.get(),
      replacement: {
        state: 'getting-ready',
        version: this.#installedRelease ?? '',
      },
    });
    void this.native
      .resumeUpdate()
      .catch(() => undefined)
      .finally(() => {
        this.#resuming = false;
        this.focus();
      });
  };

  focus = () => {
    if (this.#closed || this.#asleep || !this.native.backgroundStatus) return;
    const previous = this.#background;
    const replacement = this.state.get().replacement?.state;
    void this.#readBackground().then((allowed) => {
      if (
        allowed &&
        (blocked(previous) ||
          replacement === 'pending' ||
          replacement === 'retired' ||
          replacement === 'getting-ready') &&
        !this.#starting &&
        !this.#attempt &&
        !this.state.get().healthy &&
        !this.#closed
      ) {
        this.#connect();
      }
    });
  };

  #readBackground(): Promise<boolean> {
    if (!this.native.backgroundStatus) return Promise.resolve(true);
    if (this.#readingBackground) return this.#readingBackground;
    const generation = this.#generation;
    this.#readingBackground = bounded(
      new AbortController().signal,
      callMs,
      () => this.native.backgroundStatus!(),
    )
      .then(
        async (status) => {
          if (generation !== this.#generation || this.#asleep) return false;
          const changed = this.#background !== status;
          this.#background = status;
          // A native maintenance hold supersedes a previously healthy session.
          // Pause it before looking up the saving or replacement display.
          if (status === 'maintenance-hold' && this.state.get().healthy) {
            this.#cancel();
            this.view.pause();
            this.#publish(status);
          }
          if (
            this.native.replacementDisplay &&
            status !== 'development' &&
            !this.state.get().healthy
          ) {
            const display = await bounded(
              new AbortController().signal,
              callMs,
              () => this.native.replacementDisplay!(),
            ).catch((error: unknown) =>
              error === 'wrong-copy' || error === 'incompatible-health'
                ? error
                : undefined,
            );
            if (generation !== this.#generation || this.#asleep) return false;
            if (this.#resuming) return false;
            if (display === 'wrong-copy' || display === 'incompatible-health') {
              this.#fail(display);
              return false;
            }
            const start = display?.start;
            if (start) {
              this.#cancel();
              this.view.pause();
              this.#publish(
                start.state === 'active'
                  ? 'starting'
                  : start.state === 'pending' && start.approval
                    ? 'approval-required'
                    : 'unavailable',
              );
              this.state.set({
                ...this.state.get(),
                replacement:
                  start.state === 'active'
                    ? { state: 'getting-ready', version: start.version }
                    : start,
              });
              return false;
            }
            if (status === 'maintenance-hold' && display?.savingVersion) {
              this.#cancel();
              this.view.pause();
              this.#publish(status);
              this.state.set({
                ...this.state.get(),
                replacement: {
                  state: 'saving-copy',
                  version: display.savingVersion,
                },
              });
              return false;
            }
          }
          if (blocked(status)) {
            if (this.state.get().phase !== status) {
              this.#cancel();
              this.view.pause();
              this.#publish(status);
            }
            if (this.state.get().replacement) this.#publish(status);
            return false;
          }
          if (changed && !blocked(this.state.get().phase))
            this.state.set({ ...this.state.get(), background: status });
          return true;
        },
        (error: unknown) => {
          if (generation === this.#generation && !this.#asleep) {
            this.#background = 'invalid';
            this.#fail(error);
          }
          return false;
        },
      )
      .finally(() => {
        if (generation === this.#generation)
          this.#readingBackground = undefined;
      });
    return this.#readingBackground;
  }

  #connect() {
    if (this.#closed || this.#asleep) return;
    this.view.pause();
    this.#resnapshots.clear();
    if (!this.fetch) {
      this.#end('unavailable', 'This build has no native service transport.');
      return;
    }
    const attempt = this.#begin('connecting', this.#readyOnce);
    this.#pump(attempt, { lookup: true });
  }

  power = (event: PowerEvent) => {
    if (this.#closed || !this.fetch) return;
    const phase = this.state.get().phase;
    if (
      !this.native.backgroundStatus &&
      (phase === 'unavailable' || phase === 'not-installed')
    )
      return;
    if (event === 'will-sleep') {
      this.#asleep = true;
      this.#cancel();
      if (!blocked(phase)) this.#publish('reconnecting');
      this.view.pause();
    } else if (event === 'did-wake') {
      this.#asleep = false;
      if (this.native.backgroundStatus) this.retry();
      else {
        this.#publish('reconnecting');
        this.view.pause();
        this.#pump(this.#begin('reconnecting', true), { lookup: true });
      }
    }
  };

  #publish(phase: Phase, healthy = false, guidance?: string, failure?: 'view') {
    this.state.set({
      phase,
      healthy,
      session: this.#session,
      ...(this.#background ? { background: this.#background } : {}),
      ...(guidance ? { guidance } : {}),
      ...(failure ? { failure } : {}),
      ...(this.#recoveredUpdate ? { recoveredUpdate: true } : {}),
    });
  }

  #cancel() {
    const old = this.#attempt;
    this.#attempt = undefined;
    if (old) {
      clearTimeout(old.deadline);
      old.abort.abort();
    }
    this.#idle?.abort();
    this.#idle = undefined;
    this.#healthCheck?.abort();
    this.#healthCheck = undefined;
  }

  #end(phase: 'unavailable' | 'not-installed', guidance?: string) {
    this.#cancel();
    this.#publish(phase, false, guidance);
    this.view.pause();
  }

  #fail(error: unknown) {
    if (error === 'wrong-copy') {
      this.#end('unavailable');
      this.state.set({
        ...this.state.get(),
        replacement: { state: 'wrong-copy' },
      });
    } else if (error === 'incompatible-health') {
      this.#end(
        'unavailable',
        'The background service did not return compatible health. Run tools/reingestion/installed.sh check.',
      );
    } else if (
      error === 'background-service-off' ||
      error === 'approval-required' ||
      error === 'preparation-required'
    ) {
      void this.#readBackground();
    } else if (error === 'not-installed') {
      this.log({ code: 'agent-absent' });
      this.#end('not-installed');
    } else if (error instanceof Deadline || error === 'supervisor-deadline') {
      this.#deadlineExceeded();
    } else {
      this.#end(
        'unavailable',
        error === 'keychain-unavailable'
          ? !this.#background || this.#background === 'development'
            ? 'Allow Accomplice to read its local access item in Keychain, then retry.'
            : 'Unlock your login Keychain, then retry.'
          : error === 'invalid-credential'
            ? 'The local access password is invalid. Retry to check it again.'
            : error === 'registration-failed'
              ? registrationFailureMessage
              : error === 'invalid-background-intent'
                ? 'The background service record is invalid or inaccessible. It was not changed.'
                : error === 'dev-agent-present'
                  ? 'Stop the Accomplice development agent before using the installed app.'
                  : error === 'invalid-account'
                    ? 'Open Accomplice in your own macOS login session.'
                    : undefined,
      );
    }
  }

  #deadlineExceeded() {
    this.log({ code: 'deadline-exceeded' });
    this.#end(
      'unavailable',
      this.native.backgroundStatus && this.#background !== 'development'
        ? 'The background service did not become ready in time. Retry to check again.'
        : undefined,
    );
  }

  #armDeadline(attempt: Attempt, remainingMs: number) {
    attempt.deadlineAt = performance.now() + remainingMs;
    attempt.deadline = setTimeout(() => this.#deadlineExceeded(), remainingMs);
  }

  #begin(phase: Phase, recovering: boolean): Attempt {
    this.#cancel();
    const attempt: Attempt = {
      abort: new AbortController(),
      deadline: undefined,
      deadlineAt: 0,
      checking: false,
      requestedStart: false,
      reread: false,
      retriedAuthorization: false,
      recovering,
      backoff: 100,
    };
    this.#attempt = attempt;
    this.#armDeadline(attempt, attemptMs);
    if (recovering) this.log({ code: 'reconnect' });
    this.#publish(phase);
    return attempt;
  }

  #current(attempt: Attempt) {
    return this.#attempt === attempt && !attempt.abort.signal.aborted;
  }

  #accept(info: ConnectionInfo) {
    const origin = validatedOrigin(info.baseUrl);
    if (this.#origin !== undefined && origin !== this.#origin)
      throw new Error('Local service origin changed');
    if (
      info.secret !== null &&
      !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(info.secret)
    )
      throw new Error('Invalid local access credential');
    this.#origin = origin;
    this.#installedRelease = info.installedRelease;
    this.#replacementPending = info.replacementPending === true;
    this.#recoveredUpdate = info.recoveredUpdate === true;
    if (this.#secret === info.secret) return;
    this.#attention?.dispose();
    this.view.clear();
    this.#secret = info.secret;
    this.#session =
      info.secret && this.fetch
        ? {
            id: ++this.#id,
            client: createClient({
              baseUrl: origin,
              secret: info.secret,
              fetch: this.fetch,
            }),
          }
        : undefined;
    this.#attention = this.#session && this.#attentionFor(this.#session);
  }

  async #health(session: Session, signal: AbortSignal) {
    if (!this.#installedRelease) return session.client.health({ signal });
    const health = await this.native.installedHealth?.();
    if (!health || health.version !== this.#installedRelease)
      throw 'incompatible-health';
    return health;
  }

  #attentionFor(session: Session) {
    return new AttentionActions(
      session,
      this.view.access,
      (viewId, generation) => {
        const active = this.view.presentation.get();
        return (
          this.state.get().healthy &&
          active.status === 'live' &&
          active.viewId === viewId &&
          active.generation === generation
        );
      },
      () => {
        this.view.resetProjection();
        this.retry();
      },
    );
  }

  async #readInfo(attempt: Attempt) {
    if (!this.#current(attempt)) return;
    const remainingMs = attempt.deadlineAt - performance.now();
    if (remainingMs <= 0) throw new Deadline();
    clearTimeout(attempt.deadline);
    attempt.deadline = undefined;
    const { phase } = this.state.get();

    // Security.framework can wait for user authorization. Cancel only the
    // consumer; keep the same native read in flight through sleep or reopen.
    this.#pendingInfo ??= this.native.connectionInfo().finally(() => {
      this.#pendingInfo = undefined;
    });
    const pending = this.#pendingInfo;
    // Only the announcement is delayed; the attempt budget is already paused.
    const status = setTimeout(() => {
      if (this.#current(attempt) && this.#pendingInfo === pending)
        this.#publish('waiting-for-keychain');
    }, keychainStatusMs);
    const info = await wait(pending, attempt.abort.signal).finally(() =>
      clearTimeout(status),
    );
    if (!this.#current(attempt)) return;

    this.#armDeadline(attempt, remainingMs);
    this.#accept(info);
    this.#publish(phase);
  }

  #pump(
    attempt: Attempt,
    options: { lookup?: boolean; delay?: boolean; defer?: boolean } = {},
  ) {
    if (!this.#current(attempt) || attempt.checking) return;
    attempt.checking = true;
    void this.#probe(attempt, options)
      .catch((error: unknown) => {
        if (this.#current(attempt)) this.#fail(error);
      })
      .finally(() => {
        attempt.checking = false;
        // A stream can fail while a health or snapshot continuation is finishing.
        if (this.#current(attempt)) this.#pump(attempt, { delay: true });
      });
  }

  async #probe(
    attempt: Attempt,
    options: { lookup?: boolean; delay?: boolean; defer?: boolean },
  ) {
    const signal = attempt.abort.signal;
    if (options.delay) await this.#backoff(attempt);
    else if (options.defer) await delay(0, signal);
    if (
      this.native.backgroundStatus &&
      (!(await this.#readBackground()) || !this.#current(attempt))
    )
      return;
    if (this.#background === 'needs-registration') {
      await this.#startService(attempt);
      if (!(await this.#readBackground()) || !this.#current(attempt)) return;
    }
    if (options.lookup) await this.#readInfo(attempt);
    while (this.#current(attempt)) {
      if (attempt.reread) {
        if (attempt.retriedAuthorization)
          throw new Error('Rejected local access credential');
        attempt.retriedAuthorization = true;
        attempt.reread = false;
        const rejected = this.#secret;
        await this.#readInfo(attempt);
        if (!this.#current(attempt)) return;
        if (!this.#session || this.#secret === rejected)
          throw new Error('Rejected local access credential');
      }
      let kickstart = !this.#session;
      if (this.#session) {
        try {
          const health = await bounded(signal, callMs, (signal) =>
            this.#health(this.#session!, signal),
          );
          if (!this.#current(attempt)) return;
          if (health.status === 'ready' && health.database === 'ok') {
            if (
              this.native.backgroundStatus &&
              this.#background !== 'development' &&
              (!(await this.#readBackground()) || !this.#current(attempt))
            )
              return;
            if (attempt.reread) continue;
            const firstReady = !this.#readyOnce;
            this.#ready(attempt);
            if (firstReady) void this.#notifyClientOpen(this.#session);
            this.#followView(this.#session, this.#idle!.signal);
            return;
          }
          if (this.#installedRelease && health.status === 'error') {
            const migration = health.reason === 'migration_failed';
            const display = migration
              ? await bounded(
                  signal,
                  callMs,
                  () =>
                    this.native.replacementDisplay?.() ??
                    Promise.resolve(undefined),
                ).catch(() => undefined)
              : undefined;
            if (!this.#current(attempt)) return;
            this.#end(
              'unavailable',
              'Run tools/reingestion/installed.sh check for recovery instructions.',
            );
            if (migration)
              this.state.set({
                ...this.state.get(),
                replacement: {
                  state: 'migration-failed',
                  ...(display?.backupVerified && { backupVerified: true }),
                },
              });
            return;
          }
        } catch (error) {
          if (!this.#current(attempt)) return;
          if (authorizationRejected(error)) {
            attempt.reread = true;
            continue;
          }
          if (!noAnswer(error) && error !== 'supervisor-unavailable')
            throw error;
          kickstart = true;
        }
      }
      this.#publish(attempt.recovering ? 'reconnecting' : 'starting');
      if (this.#installedRelease && this.#replacementPending)
        this.state.set({
          ...this.state.get(),
          replacement: {
            state: 'getting-ready',
            version: this.#installedRelease,
          },
        });
      if (!this.#replacementPending && kickstart && !attempt.requestedStart) {
        await this.#startService(attempt);
      }
      await this.#backoff(attempt);
      if (!this.#session) await this.#readInfo(attempt);
    }
  }

  async #startService(attempt: Attempt) {
    attempt.requestedStart = true;
    const signal = attempt.abort.signal;
    this.#publish(attempt.recovering ? 'reconnecting' : 'starting');
    await this.paint(signal);
    try {
      await bounded(signal, callMs, () => {
        this.log({ code: 'start-requested' });
        return this.native.startService();
      });
    } catch (error) {
      if (
        error !== 'approval-required' &&
        error !== 'background-service-off' &&
        error !== 'preparation-required'
      )
        throw error;
      if ((await this.#readBackground()) && this.#current(attempt)) throw error;
    }
  }

  #backoff(attempt: Attempt) {
    const ms = attempt.backoff;
    attempt.backoff = Math.min(ms * 2, 2_000);
    return delay(ms, attempt.abort.signal);
  }

  #ready(attempt: Attempt) {
    clearTimeout(attempt.deadline);
    this.#attempt = undefined;
    this.#readyOnce = true;
    const remainingMs = attempt.deadlineAt - performance.now();
    this.log({
      code: 'ready',
      elapsedMs: Math.min(
        attemptMs,
        Math.max(0, Math.round(attemptMs - remainingMs)),
      ),
    });
    this.#publish('ready', true);
    this.#watchContent();
  }

  async #notifyClientOpen(session: Session) {
    const life = this.#clientOpen?.signal;
    if (!life || life.aborted) return;
    const identity = crypto.randomUUID();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await bounded(life, callMs, (signal) =>
          session.client.notifySlackClientOpen({ identity, signal }),
        );
        return;
      } catch (error) {
        if (life.aborted || (!noAnswer(error) && !notReady(error))) return;
      }
    }
  }

  #followView(session: Session, signal: AbortSignal) {
    this.view.follow(session, signal, {
      lost: () => this.#checkHealth(),
      resnapshot: (reason) => this.#resnapshot(reason),
      failed: (error) => this.#viewFailed(error),
    });
  }

  #lost(error?: unknown) {
    if (this.#closed || this.#asleep || !this.#session) return;
    if (authorizationRejected(error)) this.view.resetProjection();
    else this.view.pause();
    const attempt = this.#attempt ?? this.#begin('reconnecting', true);
    attempt.reread ||= authorizationRejected(error);
    this.#pump(attempt, {
      delay: error !== undefined && !attempt.reread,
      defer: true,
    });
  }

  #viewFailed(error: unknown) {
    if (authorizationRejected(error)) this.#lost(error);
    else {
      this.view.resetProjection();
      this.#publish('ready', true, undefined, 'view');
    }
  }

  #resnapshot(value: SnapshotRequiredReason) {
    const reason = snapshotRequiredReason.safeParse(value);
    if (reason.success && reason.data === 'unknown-database') {
      this.#attention?.dispose();
      this.#attention = this.#session && this.#attentionFor(this.#session);
    }
    if (!reason.success || this.#resnapshots.has(reason.data)) return;
    this.#resnapshots.add(reason.data);
    this.log({ code: 'resnapshot', reason: reason.data });
  }

  #watchContent() {
    const idle = new AbortController();
    this.#idle = idle;
    void (async () => {
      while (!idle.signal.aborted) {
        await delay(heldHealthProbeMs, idle.signal);
        if (this.visible() && this.view.presentation.get().status !== 'live')
          this.#checkHealth();
      }
    })().catch(() => {
      // Session disposal cancels the wait.
    });
  }

  #checkHealth() {
    const session = this.#session;
    if (!session || this.#healthCheck || !this.state.get().healthy) return;
    const check = new AbortController();
    this.#healthCheck = check;
    const current = () => !check.signal.aborted && this.#session === session;
    void bounded(check.signal, callMs, (signal) =>
      this.#health(session, signal),
    )
      .then(
        (health) => {
          if (
            current() &&
            (health.status !== 'ready' || health.database !== 'ok')
          )
            this.#lost();
        },
        (error: unknown) => {
          if (!current()) return;
          if (
            authorizationRejected(error) ||
            noAnswer(error) ||
            error === 'supervisor-unavailable' ||
            notReady(error)
          )
            this.#lost(error);
          else this.#fail(error);
        },
      )
      .finally(() => {
        if (this.#healthCheck === check) this.#healthCheck = undefined;
      });
  }
}
