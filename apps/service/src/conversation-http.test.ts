import { EventEmitter } from 'node:events';
import type { FastifyReply } from 'fastify';
import { expect, test, vi } from 'vitest';
import { ConversationHttp } from './conversation-http.js';
import { PublicationPermit } from './live/permit.js';
import { StorageUnavailable, type DatabaseWorker } from './database-client.js';
import {
  ConversationReservation,
  conversationNow,
} from './conversation-reservation.js';

const log = { debug: vi.fn(), warn: vi.fn() };

function response() {
  const raw = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writeHead: vi.fn(),
    end: vi.fn(),
    destroy: vi.fn(),
  });
  const reply = { raw, hijack: vi.fn(), header: vi.fn() };
  return { raw, reply: reply as unknown as FastifyReply };
}

type Worker = Pick<DatabaseWorker, 'conversation'>;

function offer(
  reservation: ConversationReservation,
  last: boolean,
  text: string,
  expired = false,
) {
  const clock = expired
    ? new ConversationReservation(
        reservation.buffer,
        () => process.hrtime.bigint() - 1_000_000_000n,
      )
    : reservation;
  const start = conversationNow() - (expired ? 1000 : 0);
  const handoffStart = clock.offer(start, last)!;
  return {
    status: 200 as const,
    body: new TextEncoder().encode(text),
    timings: {
      start,
      handoffStart,
      transactionMs: 0,
      projectionMs: 0,
      sealMs: 0,
      encodingMs: 0,
      sourceCommitAt: null,
      seedMs: 0,
      replayBacklogMs: 0,
    },
  };
}

test('an abandoned first offer never sends headers or bytes; the final attempt is fresh', async () => {
  const { raw, reply } = response();
  const conversation = vi.fn<Worker['conversation']>(
    async (_address, _selector, reservation, last) => {
      const result = offer(reservation, last, last ? 'current' : 'withdrawn');
      if (!last) reservation.cancel();
      return result;
    },
  );

  await new ConversationHttp(
    new PublicationPermit(),
    { conversation },
    log,
  ).read('detail', reply);
  expect(conversation.mock.calls.map((call) => call[3])).toEqual([false, true]);
  expect(raw.writeHead).toHaveBeenCalledExactlyOnceWith(200, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
  });
  expect(raw.end).toHaveBeenCalledExactlyOnceWith(
    new TextEncoder().encode('current'),
  );
  expect(raw.listenerCount('close')).toBe(0);
});

test('two expired offers leave an open caller with the sanitized storage failure', async () => {
  const { raw, reply } = response();
  const conversation = vi.fn<Worker['conversation']>(
    async (_address, _selector, reservation, last) =>
      offer(reservation, last, 'discarded', true),
  );
  await expect(
    new ConversationHttp(new PublicationPermit(), { conversation }, log).read(
      'detail',
      reply,
    ),
  ).rejects.toBeInstanceOf(StorageUnavailable);
  expect(conversation).toHaveBeenCalledTimes(2);
  expect(raw.writeHead).not.toHaveBeenCalled();
  expect(raw.end).not.toHaveBeenCalled();
  expect(log.warn).toHaveBeenLastCalledWith(
    expect.objectContaining({
      code: 'handoff_expired',
      attempts: 2,
    }),
    expect.any(String),
  );
});

test.each(['shutdown', 'disconnect'])(
  '%s cancels a pending final turn and ignores its late offer',
  async (event) => {
    const { raw, reply } = response();
    const entered = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<void>();
    const conversation = vi.fn<Worker['conversation']>(
      async (_address, _selector, reservation, last, signal) => {
        const result = offer(reservation, last, 'discarded');
        if (!last) reservation.cancel();
        else {
          entered.resolve(signal);
          await release.promise;
        }
        return result;
      },
    );
    const permit = new PublicationPermit();
    const http = new ConversationHttp(permit, { conversation }, log);
    const pending = http.read('detail', reply);
    const settled =
      event === 'shutdown'
        ? expect(pending).rejects.toBeInstanceOf(StorageUnavailable)
        : expect(pending).resolves.toBeUndefined();
    const signal = await entered.promise;
    if (event === 'shutdown') http.beginDrain();
    else raw.emit('close');
    expect(signal.aborted).toBe(true);
    release.resolve();
    await settled;
    expect(raw.writeHead).not.toHaveBeenCalled();
    expect(raw.end).not.toHaveBeenCalled();
    expect(raw.listenerCount('close')).toBe(0);
    await expect(permit.run(() => 42)).resolves.toBe(42);
  },
);

test('a throwing sender destroys the response and leaves publication available', async () => {
  const { raw, reply } = response();
  raw.end.mockImplementation(() => {
    throw new Error('failed transport');
  });
  const conversation = vi.fn<Worker['conversation']>(
    async (_address, _selector, reservation, last) =>
      offer(reservation, last, 'current'),
  );
  const permit = new PublicationPermit();
  await new ConversationHttp(permit, { conversation }, log).read(
    'detail',
    reply,
  );
  expect(raw.destroy).toHaveBeenCalledTimes(1);
  expect(conversation).toHaveBeenCalledTimes(1);
  await expect(permit.run(() => 42)).resolves.toBe(42);
});
