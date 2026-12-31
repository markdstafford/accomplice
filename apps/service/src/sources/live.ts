import type { AccessIssue } from '@accomplice/contract';
import {
  liveBindingKey,
  type Delivery,
  type LiveCommand,
  type LiveGapDiagnostic,
  type LiveResult,
  type LiveSocket,
  type OpenLiveSocket,
  type SocketCallbacks,
} from '@accomplice/source-slack';
import type { SourceState } from './state.js';

interface LiveDatabase {
  slackState(now: number): Promise<SourceState | null>;
  slackLive(command: LiveCommand): Promise<LiveResult>;
}
type SocketState = {
  stop: AbortController;
  socket?: LiveSocket;
  trusted: boolean;
  lost?: boolean;
};
type Binding = {
  key: string;
  source: SourceState['source'];
  slot: string;
  connection?: number;
  sockets: Set<SocketState>;
  staged: Map<string, Array<{ socket: SocketState; envelope: string }>>;
  retryAt: number;
  failures: number;
  replacing?: SocketState;
};
const maxInFlight = 128;
const maxStagedHandles = 2_000;

export class SlackLiveCoordinator {
  #active: Binding | undefined;
  #timer?: ReturnType<typeof setInterval>;
  #tail = Promise.resolve();
  #closed = false;
  #refreshing = false;
  #pending = 0;
  #overflow = false;
  constructor(
    private readonly database: LiveDatabase,
    private readonly readAppToken: (
      slot: string,
    ) => Promise<string | null | undefined>,
    private readonly open: OpenLiveSocket,
    private readonly log: (event: {
      code: string;
      durationMs?: number;
    }) => void,
    private readonly now = Date.now,
  ) {}
  start() {
    if (this.#closed || this.#timer) return;
    this.#timer = setInterval(() => this.refresh(), 1000);
    this.#timer.unref();
    this.refresh();
  }
  refresh() {
    if (this.#closed || this.#refreshing) return;
    this.#refreshing = true;
    this.#enqueue(async () => {
      try {
        const state = await this.database.slackState(this.now());
        if (
          !state ||
          state.source.status !== 'connected' ||
          state.source.health.accessIssue ||
          !state.readable[0] ||
          !state.readable[1]
        ) {
          this.#discard();
          return;
        }
        const key = liveBindingKey([state.readable[0], state.readable[1]]);
        if (this.#active?.key !== key) {
          this.#discard();
          this.#active = {
            key,
            source: state.source,
            slot: state.readable[1],
            sockets: new Set(),
            staged: new Map(),
            retryAt: 0,
            failures: 0,
          };
        }
        const active = this.#active!;
        if (active.connection !== undefined) {
          const point = [...active.sockets]
            .flatMap(({ trusted, lost, socket }) =>
              trusted && !lost && socket ? [socket.coveragePoint()] : [],
            )
            .sort((left, right) => right.mono - left.mono)[0];
          const started = this.now();
          const tick = await this.database.slackLive({
            ...this.#generation(active),
            kind: 'tick',
            ...(point ? { point } : {}),
          });
          if (this.now() - started > 1_000)
            this.log({
              code: 'live-writer-lag',
              durationMs: this.now() - started,
            });
          if (tick.kind !== 'ok') {
            this.#discard();
            return;
          }
          if (active.staged.size) await this.#ackStaged(active);
        }
        if (
          (!active.sockets.size || active.replacing) &&
          this.now() >= active.retryAt
        )
          this.#connect(active);
      } finally {
        this.#refreshing = false;
      }
    });
  }
  close() {
    this.#closed = true;
    clearInterval(this.#timer);
    this.#discard();
    return this.#tail;
  }
  #discard() {
    const active = this.#active;
    this.#active = undefined;
    if (!active) return;
    for (const socket of active.sockets) socket.stop.abort();
    active.staged.clear();
  }
  #enqueue(work: () => Promise<void>) {
    this.#tail = this.#tail
      .then(async () => {
        if (!this.#closed) await work();
      })
      .catch(() => {
        this.log({ code: 'live-operation-failed' });
      });
  }
  #generation(active: Binding) {
    return {
      sourceId: active.source.id,
      binding: active.key,
      connection: active.connection!,
    };
  }
  #delay(active: Binding, until?: number | null) {
    active.failures = Math.min(8, active.failures + 1);
    active.retryAt = Math.max(
      active.retryAt,
      until ?? this.now() + Math.min(60_000, 500 * 2 ** active.failures),
    );
  }
  #connect(active: Binding) {
    if (active.sockets.size >= 2 || [...active.sockets].some((s) => !s.trusted))
      return;
    const state: SocketState = { stop: new AbortController(), trusted: false };
    active.sockets.add(state);
    const close: SocketCallbacks['closed'] = (loss) => {
      if (state.lost) return;
      state.lost = true;
      this.#enqueue(async () => {
        if (this.#active !== active || !active.sockets.delete(state)) return;
        for (const [id, handles] of active.staged) {
          const remaining = handles.filter((handle) => handle.socket !== state);
          if (remaining.length) active.staged.set(id, remaining);
          else active.staged.delete(id);
        }
        if (active.replacing === state) delete active.replacing;
        if (
          ![...active.sockets].some(
            (candidate) => candidate.trusted && !candidate.lost,
          ) &&
          active.connection !== undefined
        ) {
          this.log({
            code:
              loss?.cause === 'clock-discontinuity'
                ? 'live-clock-discontinuity'
                : 'live-socket-loss',
          });
          await this.#gap(
            active,
            loss?.cause === 'clock-discontinuity'
              ? 'Mac woke'
              : 'connection interrupted',
            {
              reason:
                loss?.cause === 'malformed-envelope'
                  ? 'malformed-envelope'
                  : 'transport-loss',
            },
            loss?.since,
          );
        } else if (!state.trusted) this.#delay(active);
      });
    };
    const credential = (issue: AccessIssue) =>
      this.#enqueue(async () => {
        if (this.#active !== active) return;
        await this.database.slackLive({
          kind: 'credential',
          sourceId: active.source.id,
          binding: active.key,
          issue,
        });
        this.#discard();
      });
    void Promise.resolve()
      .then(async () => {
        const token = await this.readAppToken(active.slot);
        if (state.stop.signal.aborted) return;
        if (!token) {
          credential({ code: 'invalid-token', credentialRole: 'app' });
          close();
          return;
        }
        const socket = await this.open(
          token,
          active.source,
          {
            hello: (point) =>
              this.#enqueue(async () => {
                if (
                  this.#active !== active ||
                  !active.sockets.has(state) ||
                  state.lost
                )
                  return;
                const result = await this.database.slackLive({
                  kind: 'open',
                  sourceId: active.source.id,
                  binding: active.key,
                  ...(point && { point }),
                });
                if (result.kind !== 'opened') {
                  this.#discard();
                  return;
                }
                active.connection = result.connection;
                active.retryAt = 0;
                active.failures = 0;
                state.trusted = true;
                this.log({ code: 'live-socket-trusted' });
                const superseded = active.replacing;
                delete active.replacing;
                if (superseded && superseded !== state) superseded.stop.abort();
              }),
            delivery: (delivery) =>
              this.#queueDelivery(active, state, delivery),
            refresh: () =>
              this.#enqueue(async () => {
                if (
                  this.#active !== active ||
                  !state.trusted ||
                  !active.sockets.has(state)
                )
                  return;
                active.replacing = state;
                if (this.now() >= active.retryAt) this.#connect(active);
              }),
            closed: close,
            credential,
            delayed: (until) => this.#delay(active, until),
            ackFailed: () => this.log({ code: 'live-ack-failed' }),
          },
          state.stop.signal,
        );
        state.socket = socket;
        if (state.stop.signal.aborted) socket.close();
      })
      .catch(() => close());
  }
  async #gap(
    active: Binding,
    reason: 'connection interrupted' | 'intake interrupted' | 'Mac woke',
    diagnostic: LiveGapDiagnostic,
    boundary?: number,
  ) {
    if (active.connection === undefined) return;
    const generation = this.#generation(active);
    this.#disconnectForGap(active);
    await this.database.slackLive({
      ...generation,
      kind: 'gap',
      reason,
      diagnostic,
      ...(boundary !== undefined && { boundary }),
    });
  }
  #disconnectForGap(active: Binding) {
    delete active.connection;
    for (const socket of active.sockets) socket.stop.abort();
    active.sockets.clear();
    delete active.replacing;
    active.staged.clear();
    this.#delay(active);
  }
  #queueDelivery(active: Binding, socket: SocketState, delivery: Delivery) {
    if (this.#closed || this.#active !== active || this.#overflow) return;
    if (this.#pending >= maxInFlight) {
      this.#overflow = true;
      this.#enqueue(async () => {
        try {
          if (this.#active === active) {
            this.log({ code: 'live-staged-overflow' });
            await this.#gap(active, 'intake interrupted', {
              reason: 'queue-overflow',
            });
          }
        } finally {
          this.#overflow = false;
        }
      });
      return;
    }
    this.#pending++;
    const start = performance.now();
    this.#enqueue(async () => {
      try {
        if (
          this.#active !== active ||
          !socket.trusted ||
          socket.lost ||
          active.connection === undefined
        )
          return;
        const command = this.#generation(active);
        if (
          delivery.kind === 'gap' &&
          delivery.cause === 'malformed-envelope'
        ) {
          await this.#gap(active, 'intake interrupted', {
            reason: delivery.cause,
          });
          return;
        }
        if (delivery.kind === 'drop') {
          this.log({ code: delivery.reason });
          socket.socket?.ack(delivery.envelopeId);
          return;
        }
        let result: LiveResult;
        try {
          result = await this.database.slackLive(
            delivery.kind === 'gap'
              ? {
                  ...command,
                  kind: 'rejected',
                  eventId: delivery.eventId,
                  eventFamily: delivery.eventFamily,
                  detail: delivery.detail,
                }
              : { ...command, kind: 'event', event: delivery.event },
          );
        } catch {
          await this.#gap(active, 'intake interrupted', {
            reason: 'writer-failure',
          });
          return;
        }
        switch (result.kind) {
          case 'duplicate':
            this.log({ code: 'live-duplicate' });
            socket.socket?.ack(delivery.envelopeId);
            break;
          case 'ignored':
            this.log({ code: 'live-event-expired' });
            socket.socket?.ack(delivery.envelopeId);
            break;
          case 'ack':
          case 'revoked':
            this.log({
              code: 'live-intake-committed',
              durationMs: performance.now() - start,
            });
            socket.socket?.ack(delivery.envelopeId);
            if (result.kind === 'revoked') this.#discard();
            break;
          case 'staged': {
            if (delivery.kind !== 'event') break;
            const id = delivery.event.eventId;
            if (
              active.staged.size < maxStagedHandles ||
              active.staged.has(id)
            ) {
              const prior = active.staged.get(id) ?? [];
              if (
                prior.length < 8 &&
                !prior.some(
                  (x) =>
                    x.socket === socket && x.envelope === delivery.envelopeId,
                )
              ) {
                active.staged.delete(id);
                active.staged.set(id, [
                  ...prior,
                  { socket, envelope: delivery.envelopeId },
                ]);
              }
            }
            break;
          }
          case 'gap':
            this.#disconnectForGap(active);
            break;
          case 'obsolete':
            this.#discard();
            break;
        }
      } finally {
        this.#pending--;
      }
    });
  }
  async #ackStaged(active: Binding) {
    const ids = [...active.staged.keys()].slice(0, 100);
    const response = await this.database.slackLive({
      ...this.#generation(active),
      kind: 'receipts',
      ids,
    });
    if (response.kind !== 'receipts') {
      this.#discard();
      return;
    }
    for (const id of response.ids) {
      for (const { socket, envelope } of active.staged.get(id) ?? [])
        socket.socket?.ack(envelope);
      active.staged.delete(id);
    }
    // Round-robin avoids a set of slow new-place checks starving settled acks.
    for (const id of ids) {
      const handles = active.staged.get(id);
      if (!handles) continue;
      active.staged.delete(id);
      active.staged.set(id, handles);
    }
  }
}
