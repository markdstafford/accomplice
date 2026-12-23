import { expect, test } from 'vitest';
import { pairAnswer } from '../grouping.test-support.js';
import {
  outcomeWalkthrough,
  groupingSource,
  groupingViewer,
} from './source-outcome.test-support.js';

test('attention SDK replays its choice, surfaces only new asks, and withholds a raced action reply', async () => {
  const captured = Promise.withResolvers<void>();
  const publish = Promise.withResolvers<void>();
  let intercept = false;
  const w = await outcomeWalkthrough(
    (turn) => (turn.kind === 'pair' ? pairAnswer(turn, 'neither') : undefined),
    undefined,
    undefined,
    groupingViewer,
    undefined,
    [],
    (turn) => {
      if (turn.triggeringReply) {
        const reply = turn.messages.find(
          ({ id }) => id === turn.triggeringReply,
        );
        const answered =
          reply?.text === 'Approved'
            ? 'New decision'
            : reply?.text === 'Yes, coffee sounds good'
              ? 'Coffee?'
              : null;
        return {
          decisions: turn.prior
            .filter(({ status }) => status === 'outstanding')
            .map(({ id, text }) =>
              text === answered
                ? {
                    status: 'handled',
                    askId: id,
                    reason: 'answered-by-user',
                    witnessMessageIds: [turn.triggeringReply],
                  }
                : { status: 'kept', askId: id },
            ),
        };
      }
      const reminder = turn.messages.find(({ text }) => text === 'Any update?');
      return {
        outstanding: turn.messages.flatMap((message) => {
          const prior = turn.prior.find(
            ({ introducingMessageId }) => introducingMessageId === message.id,
          );
          if (
            !message.text?.startsWith('Ask: ') ||
            !message.author ||
            prior?.status === 'handled'
          )
            return [];
          return [
            {
              kind: 'decision',
              askerId: message.author,
              introducingMessageId: message.id,
              supportingMessageIds:
                reminder && message.text === 'Ask: Old decision'
                  ? [message.id, reminder.id]
                  : [message.id],
              text: message.text.slice(5),
              existingAskId: prior?.id ?? null,
            },
          ];
        }),
        handled: [],
      };
    },
    undefined,
    undefined,
    undefined,
    async (_input, reservation) => {
      if (!intercept) return;
      reservation.cancel();
      intercept = false;
      captured.resolve();
      await publish.promise;
    },
  );
  try {
    const place = 'DMCHOICES';
    await w.places([[place, 'dm']]);
    const subject = { sourceId: groupingSource, identifier: groupingViewer };
    await w.send({
      accounts: [
        w.account(groupingViewer),
        w.account('UMANAGER'),
        w.account('UPEER'),
      ],
      evidence: [
        {
          sourceId: groupingSource,
          subject,
          subjectKind: 'account',
          factKey: 'participant-manager-field',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: { kind: 'slack-manager-field', field: 'MANAGER', at: 1 },
          },
        },
        {
          sourceId: groupingSource,
          subject,
          subjectKind: 'account',
          factKey: 'participant-manager',
          visibility: { viewer: groupingViewer },
          sourceVersion: { kind: 'snapshot', sequence: 1 },
          assertion: {
            state: 'asserted',
            value: {
              kind: 'slack-manager',
              field: 'MANAGER',
              manager: 'UMANAGER',
              at: 1,
            },
          },
        },
      ],
    });
    const root = w.post(place, 1_000, 'Ask: Old decision', {
      author: 'UMANAGER',
    });
    const [message] = await w.send({ messages: [root] });
    const params = { id: 'r-' + (await w.address(message!)) };
    const read = () =>
      w.client.getItemAttention({
        params,
        query: { includeChoiceState: 'true' },
      });
    await w.advanceWork(5_200);
    const initial = await w.wait('old manager ask admitted', async () => {
      const detail = await read();
      return detail.state !== 'pending' && detail.attention === 'input'
        ? detail
        : undefined;
    });
    expect(await w.client.getSettings()).toEqual({ openDwellThresholdMs: 500 });
    const body = { scopeVersion: initial.scopeVersion };
    await expect(
      w.client.openItem({
        params,
        body: { ...body, reason: 'dwell', dwellMs: 499 },
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_request' });
    const mute = { params, body, identity: 'emitted-mute' };
    const muted = await w.client.muteItem(mute);
    expect(muted.items[0]).toMatchObject({
      suppressed: true,
      attention: 'none',
      topAsk: { text: 'Old decision' },
    });
    expect(await w.client.muteItem(mute)).toEqual(muted);
    expect(await w.client.getItemAttention({ params })).not.toHaveProperty(
      'activeChoice',
    );
    expect((await w.client.getAttentionTodo()).items).toEqual([]);

    const after = (delta: number) =>
      muted.items[0]!.lastOpenedAt! - root.sourceTime + 1_000 + delta;
    const [reminderId] = await w.send({
      messages: [
        w.post(place, after(1), 'Any update?', {
          author: 'UMANAGER',
          parent: root,
        }),
      ],
    });
    await w.advanceWork(5_200);
    await w.wait(
      'accepted result read the reminder and kept the existing ask',
      () =>
        w.rows(
          `SELECT a.ask_id FROM attention_asks a
           JOIN property_provenance p
             ON p.property_ref='property:conversation:' || a.row_item_id || ':asks'
           JOIN json_each(p.details, '$.messagesRead') m
           WHERE a.text='Old decision' AND a.status='outstanding'
             AND json_extract(m.value, '$.id')=?`,
          reminderId!,
        )[0],
    );
    expect(await read()).toMatchObject({
      suppressed: true,
      breakthrough: null,
      topAsk: { id: initial.topAsk?.id, text: 'Old decision' },
    });
    expect((await w.client.getAttentionTodo()).items).toEqual([]);

    await w.send({
      messages: [
        w.post(place, after(5_300), 'Ask: New decision', {
          author: 'UMANAGER',
          parent: root,
        }),
      ],
    });
    await w.advanceWork(5_200);
    await w.wait('new manager ask breaks through', async () => {
      const detail = await read();
      return detail.breakthrough ? detail : undefined;
    });
    expect((await w.client.getAttentionTodo()).items).toMatchObject([
      {
        itemId: params.id,
        attention: 'input',
        topAsk: { text: 'New decision' },
        oldestAskSince: root.sourceTime + after(5_300) - 1_000,
      },
    ]);
    const reply = w.post(place, after(10_600), 'Approved', {
      author: groupingViewer,
      parent: root,
    });
    await w.send({ messages: [reply] });
    await w.advanceWork(5_200);
    const remuted = await w.wait(
      'accepted source reply clears only the new ask',
      async () => {
        const detail = await read();
        return detail.suppressed &&
          detail.topAsk?.text === 'Old decision' &&
          detail.lastOpenedAt === reply.sourceTime
          ? detail
          : undefined;
      },
    );
    await w.send({ messages: [reply] });
    expect(
      w.rows("select occurred_at from attention_actions where kind='reply'"),
    ).toEqual([{ occurred_at: reply.sourceTime }]);
    expect(remuted.attention).toBe('none');
    await w.send({
      messages: [
        w.post(place, after(16_000), 'Ask: Coffee?', {
          author: 'UPEER',
          parent: root,
        }),
      ],
    });
    await w.advanceWork(5_200);
    const peer = await w.wait('peer invitation surfaces at watch', async () => {
      const detail = await read();
      return detail.breakthrough && detail.topAsk?.text === 'Coffee?'
        ? detail
        : undefined;
    });
    expect(peer).toMatchObject({ attention: 'watch', importance: 'high' });
    expect((await w.client.getAttentionTodo()).items).toEqual([]);

    const coffeeReply = w.post(
      place,
      after(22_000),
      'Yes, coffee sounds good',
      {
        author: groupingViewer,
        parent: root,
      },
    );
    await w.send({ messages: [coffeeReply] });
    await w.advanceWork(5_200);
    const afterCoffee = await w.wait(
      'answer clears only the coffee invitation',
      async () => {
        const detail = await read();
        return detail.suppressed &&
          detail.topAsk?.text === 'Old decision' &&
          detail.lastOpenedAt === coffeeReply.sourceTime
          ? detail
          : undefined;
      },
    );
    expect(afterCoffee).toMatchObject({
      activeChoice: { actionId: muted.actionId },
      breakthrough: null,
      attention: 'none',
    });
    expect((await w.client.getAttentionTodo()).items).toEqual([]);

    intercept = true;
    const open = {
      params,
      body: { ...body, reason: 'dwell', dwellMs: 500 } as const,
      identity: 'raced-open',
    };
    const result = w.client.openItem(open).catch((error: unknown) => error);
    await w.wait(
      'action committed before publication',
      () =>
        w.rows("select 1 from attention_actions where method='dwell'").length ||
        undefined,
    );
    await captured.promise;
    const heads = await w.database.conversationFixture({
      kind: 'quiet-profile-access',
      target: 'place',
      id: place,
      visible: false,
    });
    expect(heads).toEqual([heads![0], heads![0]]);
    publish.resolve();
    expect(await result).toMatchObject({ status: 404, code: 'not_found' });
    await w.access(place, false, 2);
    await expect(w.client.openItem(open)).rejects.toMatchObject({
      status: 404,
      code: 'not_found',
    });
    expect(
      w.rows("select 1 from attention_actions where method='dwell'"),
    ).toHaveLength(1);
  } finally {
    publish.resolve();
  }
}, 60_000);
