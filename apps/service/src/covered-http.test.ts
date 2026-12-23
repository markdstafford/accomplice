import { EventEmitter } from 'node:events';
import type { FastifyReply } from 'fastify';
import { expect, test, vi } from 'vitest';
import { ConversationReservation } from './conversation-reservation.js';
import { CoveredHttp } from './covered-http.js';
import { StorageUnavailable, type DatabaseWorker } from './database-client.js';
import type {
  CoveredOffer,
  CoveredRelease,
  CoveredRequest,
} from './database-protocol.js';
import { PublicationPermit } from './live/permit.js';

const policy = {
  family: 'attention',
  request: { kind: 'policy' },
} satisfies CoveredRequest;
const action = {
  family: 'profile',
  request: {
    route: 'addProfileVip',
    participantId: 'synthetic',
    action: {
      identity: 'one-effect',
      requestHash: 'fixture',
      route: 'addProfileVip',
    },
    at: 1,
  },
} satisfies CoveredRequest;
const account = {
  family: 'profile',
  request: { route: 'getAccountParticipant', accountId: 'synthetic' },
} satisfies CoveredRequest;

function fixture(
  cover: (
    fixture: {
      time: number;
      gate: boolean;
      events: string[];
      raw: ReturnType<typeof response>['raw'];
    },
    ...args: Parameters<DatabaseWorker['covered']>
  ) => {
    preparedMs?: number;
    afterOffer?: () => void;
    offer: CoveredOffer;
    action?: CoveredRelease['action'];
  },
) {
  const { raw, reply } = response();
  const state = { time: 10_000, gate: true, events: [] as string[], raw };
  raw.end.mockImplementation(() => state.events.push('submit'));
  const log = { debug: vi.fn(), warn: vi.fn() };
  const covered = vi.fn<DatabaseWorker['covered']>((...args) => {
    const start = state.time;
    const result = cover(state, ...args);
    state.time += result.preparedMs ?? 0;
    const offered = args[1].offer(start, args[2])!;
    result.afterOffer?.();
    return {
      offer: Promise.resolve(result.offer),
      // Resolve when the modelled writer has released, not when HTTP has received the offer.
      get released() {
        state.events.push('release', 'save');
        return Promise.resolve({
          ...(result.action && { action: result.action }),
          timings: {
            start,
            settled: offered,
            sealed: offered,
            encoded: offered,
            offered,
            released: state.time,
          },
        });
      },
    };
  });
  const permit = new PublicationPermit();
  const http = new CoveredHttp(permit, { covered }, log, {
    now: () => state.time,
    reservation: () =>
      new ConversationReservation(
        undefined,
        () => BigInt(state.time) * 1_000_000n,
      ),
    gate: () => state.gate,
  });
  return { covered, http, permit, log, raw, reply, state };
}

function response() {
  const raw = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writeHead: vi.fn(),
    end: vi.fn(),
    destroy: vi.fn(),
  });
  return {
    raw,
    reply: { raw, hijack: vi.fn(), header: vi.fn() } as unknown as FastifyReply,
  };
}

const text = (body: string) => new TextEncoder().encode(body);

test('a slow valid read is offered for 100 ms, and its waiting save follows submission', async () => {
  const f = fixture((state, _input, reservation) => ({
    preparedMs: 300,
    afterOffer() {
      expect(reservation.remaining()).toBe(100);
      state.time += 99;
    },
    offer: { status: 200, body: text('permitted') },
  }));
  await f.http.publish(policy, f.reply);
  expect(f.raw.end).toHaveBeenCalledExactlyOnceWith(text('permitted'));
  expect(f.state.events).toEqual(['submit', 'release', 'save']);
  expect(f.log.warn).toHaveBeenCalledExactlyOnceWith(
    {
      code: 'hold_over_250_ms',
      operation: 'getAttentionPolicy',
      attempt: 1,
      outcome: 'submitted',
      holdMs: 399,
      prepareMs: 300,
      sealMs: 0,
      encodingMs: 0,
      offerMs: 300,
      renderMs: 0,
      fifoMs: 0,
      submissionMs: 0,
      releaseMs: 399,
    },
    'covered reply hold',
  );
});

test('a lost action offer hands only its outcome into a slow final turn with a full handoff', async () => {
  let effects = 0;
  const receipt = { kind: 'outcome', reply: { status: 204 } } as const;
  const f = fixture((state, _input, reservation, last, _signal, previous) => {
    if (!previous) effects++;
    return {
      preparedMs: last ? 300 : 80,
      afterOffer() {
        expect(reservation.remaining()).toBe(100);
        if (!last) reservation.cancel();
        else state.time += 99;
      },
      offer: last ? { status: 204 } : { status: 200, body: text('abandoned') },
      action: previous ?? receipt,
    };
  });
  await f.http.publish(action, f.reply);
  expect(effects).toBe(1);
  expect(f.covered.mock.calls.map((args) => args[4])).toEqual([
    undefined,
    receipt,
  ]);
  expect(f.raw.writeHead).toHaveBeenCalledExactlyOnceWith(204, {
    'Cache-Control': 'no-store',
  });
  expect(f.raw.end).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(f.state.events).toEqual([
    'release',
    'save',
    'submit',
    'release',
    'save',
  ]);
  expect(f.log.warn).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      code: 'hold_over_250_ms',
      operation: 'addProfileVip',
      attempt: 2,
      outcome: 'submitted',
      holdMs: 399,
      prepareMs: 300,
    }),
    'covered reply hold',
  );
});

test('final slack predicate discards a success after a time-only lapse', async () => {
  const f = fixture((state, _input, _reservation, last) =>
    last
      ? { offer: { status: 404, body: text('absence') } }
      : {
          afterOffer: () => {
            state.gate = false;
          },
          offer: {
            status: 200,
            body: text('discarded'),
            gate: { held: false, opening: 1, confirmed: 1, confirmedMono: 1 },
          },
        },
  );
  await f.http.publish(account, f.reply);
  expect(f.raw.end).toHaveBeenCalledExactlyOnceWith(text('absence'));
  expect(f.covered).toHaveBeenCalledTimes(2);
});

test('expiry on both turns yields the storage refusal, not the abandoned data', async () => {
  const f = fixture((state, _input, reservation, last) => ({
    preparedMs: 80,
    afterOffer() {
      expect(reservation.remaining()).toBe(last ? 170 : 100);
      state.time += reservation.remaining();
    },
    offer: { status: 200, body: text('discarded') },
  }));
  await expect(f.http.publish(policy, f.reply)).rejects.toBeInstanceOf(
    StorageUnavailable,
  );
  expect(f.raw.end).not.toHaveBeenCalled();
  expect(f.log.warn).toHaveBeenCalledExactlyOnceWith(
    {
      operation: 'getAttentionPolicy',
      attempts: 2,
      code: 'handoff_expired',
    },
    'covered reply unavailable',
  );
});

test.each(['disconnect', 'shutdown', 'sender failure'])(
  '%s does not submit a late body or retry it',
  async (event) => {
    const f = fixture((_state, _input, reservation) => ({
      afterOffer() {
        if (event === 'disconnect') {
          f.raw.destroyed = true;
          f.raw.emit('close');
          reservation.cancel();
        } else if (event === 'shutdown') f.http.beginDrain();
      },
      offer: { status: 200, body: text('discarded') },
    }));
    if (event === 'sender failure')
      f.raw.writeHead.mockImplementation(() => {
        throw new Error('broken pipe');
      });
    const work = f.http.publish(account, f.reply);
    if (event === 'shutdown')
      await expect(work).rejects.toBeInstanceOf(StorageUnavailable);
    else await expect(work).resolves.toEqual({ status: 204 });
    expect(f.raw.end).not.toHaveBeenCalled();
    expect(f.covered).toHaveBeenCalledTimes(1);
    if (event === 'sender failure')
      expect(f.raw.destroy).toHaveBeenCalledTimes(1);
    await expect(f.permit.run(() => 'available')).resolves.toBe('available');
  },
);
