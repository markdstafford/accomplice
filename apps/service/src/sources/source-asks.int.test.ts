import { conversationResponse } from '@accomplice/contract';
import { expect, test } from 'vitest';
import { pairAnswer, type AskTurn } from '../grouping.test-support.js';
import {
  outcomeWalkthrough,
  groupingViewer,
} from './source-outcome.test-support.js';

test('emitted asks check own replies at placement, recognize an edit, and restore after witness deletion', async () => {
  const barrier = Promise.withResolvers<void>();
  const stopPublication = Promise.withResolvers<void>();
  let capturedRead = false;
  let pausePublication = false;
  let checkingCalls = 0;
  const script = async (turn: AskTurn) => {
    const own = turn.messages.find(({ id }) => id === turn.triggeringReply);
    const ask = turn.prior[0];
    if (own) {
      checkingCalls++;
      if (own.text === 'Five customers') {
        await barrier.promise;
        return {
          decisions: [
            {
              status: 'handled',
              askId: ask!.id,
              reason: 'answered-by-user',
              witnessMessageIds: [own.id],
            },
          ],
        };
      }
      return { decisions: [{ status: 'kept', askId: ask!.id }] };
    }
    const intro = turn.messages.find(
      ({ text }) => text === 'Choose a rollout size',
    );
    if (
      !intro?.author ||
      (ask?.status === 'handled' && !ask.handlingNeedsReview)
    )
      return { outstanding: [], handled: [] };
    return {
      outstanding: [
        {
          kind: 'decision',
          askerId: intro.author,
          introducingMessageId: intro.id,
          supportingMessageIds: [intro.id],
          text: 'Choose a rollout size',
          existingAskId: ask?.id ?? null,
        },
      ],
      handled: [],
    };
  };
  const w = await outcomeWalkthrough(
    (turn) =>
      turn.kind === 'pair'
        ? pairAnswer(turn, 'neither')
        : {
            segments: [
              {
                messageIds: turn.messages.map(({ id }) => id),
                outcome: 'Rollout size chosen',
              },
            ],
          },
    undefined,
    undefined,
    groupingViewer,
    undefined,
    undefined,
    script,
    async () => {
      if (!pausePublication) return;
      pausePublication = false;
      capturedRead = true;
      await stopPublication.promise;
    },
  );
  try {
    await w.places([['CASKS', 'private-channel']]);
    await w.send({
      accounts: [w.account(groupingViewer), w.account('UENGINEER')],
    });
    const root = w.post('CASKS', 1000, 'Choose a rollout size', {
      author: 'UENGINEER',
    });
    const [id] = await w.send({ messages: [root] });
    const address = await w.address(id!);
    const read = async () => {
      const body = await w.client.getConversation({
        params: { address },
        query: { properties: 'asks' },
      });
      if (body.kind !== 'row')
        throw new Error('Expected current authorized ask row');
      return body.row.properties.asks;
    };
    expect(await read()).toEqual({
      state: 'pending',
      stale: false,
      checking: false,
    });
    await w.advanceWork(5_100);
    const first = await w.wait('initial ask and original arrival', async () => {
      const value = await read();
      return value.state === 'set' ? value.value[0] : undefined;
    });
    expect(first).toMatchObject({
      text: 'Choose a rollout size',
      since: root.sourceTime,
      status: 'outstanding',
    });

    const acknowledgment = w.post('CASKS', 2000, 'On it', {
      parent: root,
      author: groupingViewer,
    });
    await w.send({ messages: [acknowledgment] });
    await w.wait(
      'acknowledgment check keeps the ask without blocking',
      async () => {
        const result = await read();
        return checkingCalls === 1 && result.state === 'set' && !result.checking
          ? result
          : undefined;
      },
    );

    const patch = w.post('CASKS', 2000, 'Five customers', {
      parent: root,
      author: groupingViewer,
    });
    const stored = performance.now();
    await w.send({ messages: [w.edit(acknowledgment, patch)] });
    // Staged replay starts the check after send returns.
    expect(
      await w.wait('edited reply starts a check', async () => {
        const result = await read();
        return result.checking ? result : undefined;
      }),
    ).toMatchObject({ state: 'set', value: [first], checking: true });
    expect(performance.now() - stored).toBeLessThan(1000);
    await w.wait(
      'edited reply is at the provider barrier',
      () => checkingCalls === 2 || undefined,
    );
    barrier.resolve();
    const handled = await w.wait(
      'edited reply handled the original ask',
      async () => {
        const result = await read();
        return result.state === 'empty' ? result : undefined;
      },
    );
    expect(handled).toEqual({
      state: 'empty',
      stale: false,
      checking: false,
      handled: [
        { ...first, status: 'handled', handledReason: 'answered-by-user' },
      ],
    });

    await w.send({
      messages: [{ ...acknowledgment, sourceVersion: { kind: 'deleted' } }],
    });
    expect(await read()).toEqual({
      state: 'pending',
      stale: false,
      checking: false,
    });
    await w.advanceWork(5_100);
    expect(
      await w.wait('deleted witness restores identity', async () => {
        const result = await read();
        return result.state === 'set' ? result.value[0] : undefined;
      }),
    ).toEqual({ ...first, restored: true });
    const combined = await w.client.getConversation({
      params: { address },
      query: { properties: 'generated,lifecycle,asks' },
    });
    expect(combined).toMatchObject({
      kind: 'row',
      row: {
        properties: { title: {}, lifecycleState: {}, asks: { state: 'set' } },
      },
    });
    expect(conversationResponse.safeParse(combined).success).toBe(false);

    pausePublication = true;
    const response = w.request(
      '/v1/conversations/' + address + '?properties=asks',
    );
    await w.wait(
      'asks read captured before the HTTP permit',
      () => capturedRead || undefined,
    );
    await w.access('CASKS', false, 2);
    stopPublication.resolve();
    expect(await response).toMatchObject({
      status: 404,
      body: { kind: 'not_found' },
    });
  } finally {
    barrier.resolve();
    stopPublication.resolve();
  }
}, 30_000);
