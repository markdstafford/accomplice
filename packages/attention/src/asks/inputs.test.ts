import { expect, test, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { currentConversationBinding } from '@accomplice/conversations';
import * as markdown from '@accomplice/markdown';
import type { MaterialEvidence, Properties } from '@accomplice/properties';
import { modelFixture } from '../model.test-support.js';
import { admitMessages, captureModelMessages } from './inputs.js';
import { attentionAsks, attentionAskSupport } from './schema.js';

vi.mock('@accomplice/markdown', { spy: true });

const target = {
  kind: 'account',
  id: '34d0b2a3-bfcc-46f2-ab5c-ced38cc50db1',
} as const;
const grant = 'fixture-account:' + target.id;

test('prior ask links are reauthorized separately in generate check and rules', async () => {
  const context: { properties?: Properties } = {};
  const f = modelFixture({
    rules: true,
    referencePermission: (tx, _source, _viewer, ref) =>
      ref.kind === 'account' && ref.id === target.id
        ? [context.properties!.captureLastKnownMaterial(tx, grant)]
        : undefined,
    ask(input) {
      const prior = input.prior[0];
      if (input.triggeringReply)
        return { decisions: [{ status: 'kept', askId: prior!.id }] };
      const intro = input.messages[0]!;
      return {
        outstanding: [
          {
            kind: 'decision',
            askerId: intro.author,
            introducingMessageId: intro.id,
            supportingMessageIds: [intro.id],
            existingAskId: prior?.id ?? null,
            text:
              prior?.text ?? 'Ask [account](ac-ref:r1) in [place](ac-ref:r2)',
          },
        ],
        handled: [],
      };
    },
  });
  context.properties = f.properties;
  try {
    f.db.transaction((tx) => {
      const { properties } = f;
      properties.materialAccessGained(tx, [grant]);
      properties.materialChanged(tx, grant, 1);
    });
    const place = { kind: 'place', id: f.placeId() } as const;
    const accountLink =
      '[Original name](accomplice://accounts/' + target.id + ')';
    const placeLink = '[Original place](accomplice://places/' + place.id + ')';
    const intro = f.post(1);
    const sibling = f.post(2);
    f.body(intro, 'Ask ' + accountLink + ' in ' + placeLink, true, [
      { kind: 'account', target },
      { kind: 'place', target: place },
    ]);
    f.body(sibling, accountLink + ' ![:shipit:](accomplice://emoji/fixture)');
    f.jobs.start();
    await f.advance();
    const initial = f.asks.mock.calls[0]?.[0];
    expect(initial?.messages[0]?.text).toContain('[account](ac-ref:r1)');
    expect(initial?.messages[0]?.text).toContain('(ac-ref:r2)');
    expect(initial?.messages[1]?.text).not.toContain('ac-ref:');
    expect(initial?.messages[1]?.text).toContain(':shipit:');
    const stored = () =>
      f.db.read((db) => db.select().from(attentionAsks).get()!);
    const first = stored();
    expect(first).toMatchObject({ descriptionFormat: 'normalized-v1' });
    expect(first.text).toContain('accomplice://accounts/' + target.id);
    expect(first.text).toContain('accomplice://places/' + place.id);
    f.body(intro, 'Ask about the launch');
    const trigger = f.post(3, '', true);
    await f.advance();
    const reply = f.asks.mock.calls.find(
      ([input]) => input.triggeringReply === trigger,
    )?.[0];
    expect(reply?.prior[0]?.text).toContain('[account](ac-ref:r1)');
    expect(reply?.prior[0]?.text).toContain('(ac-ref:r2)');
    expect(f.asks.mock.calls.at(-1)?.[0].prior[0]?.text).toContain(
      '(ac-ref:r2)',
    );
    expect(f.rules.mock.calls.at(-1)?.[0].asks?.[0]?.need).toContain(
      '(ac-ref:r2)',
    );
    expect(stored().askId).toBe(first.askId);
    for (const [request] of [...f.asks.mock.calls, ...f.rules.mock.calls])
      expect(JSON.stringify(request)).not.toContain('accomplice://');

    // Saved wording without its exact account edge cannot borrow a permit from
    // the place link or from a new reference grant.
    f.db.transaction((tx) =>
      tx.db
        .delete(attentionAskSupport)
        .where(
          and(
            eq(attentionAskSupport.askId, first.askId),
            eq(attentionAskSupport.ownerOrdinal, 0),
            eq(attentionAskSupport.materialRef, grant),
          ),
        )
        .run(),
    );
    f.body(sibling, 'A real new input');
    await f.advance();
    const prior = f.asks.mock.calls.at(-1)?.[0].prior[0];
    expect(prior?.text).not.toContain('[account]');
    expect(prior?.text).toContain('(ac-ref:r1)');
  } finally {
    await f.stop();
  }
});

test('an absent body outside the selected excerpts still closes the shared gate', async () => {
  const f = modelFixture();
  try {
    const selected = f.post(1, 'Request an update');
    const omitted = f.post(2);
    const address = f.address(selected);
    const port = {
      author: () => undefined,
      profile: () => ({
        accounts: [],
        self: null,
        manager: null,
        material: [],
      }),
    };
    const capture = () =>
      f.db.read((db) => {
        const binding = currentConversationBinding(db)!;
        const admitted = admitMessages(db, port, binding, address);
        return [true, false].map((tombstones) =>
          captureModelMessages(db, admitted, undefined, {
            tombstones,
            select: (id) => id !== omitted,
          }),
        );
      });
    for (const result of capture()) {
      expect(result.coverage.missingNormalized).toBe(1);
      expect(result.messagesRead.map(({ id }) => id)).toEqual([selected]);
    }
    f.body(omitted, '');
    for (const result of capture())
      expect(result.coverage).toMatchObject({
        missingNormalized: 0,
        omitted: 1,
      });
  } finally {
    await f.stop();
  }
});

test('repeated captures reuse plain text but recheck every reference', async () => {
  const f = modelFixture();
  try {
    const plain = f.post(1);
    const linked = f.post(2);
    const link = '[Name](accomplice://accounts/' + target.id + ')';
    f.body(plain, 'Reused plain text');
    f.body(linked, 'Rechecked ' + link, true, [{ kind: 'account', target }]);
    const address = f.address(plain);
    const port = {
      author: () => undefined,
      profile: () => ({
        accounts: [],
        self: null,
        manager: null,
        material: [],
      }),
    };
    const encoded = vi.mocked(markdown.encodeGeneratedExcerpt);
    const capture = (proof?: readonly MaterialEvidence[]) => {
      encoded.mockClear();
      const { messages } = f.db.read((db) =>
        captureModelMessages(
          db,
          admitMessages(db, port, currentConversationBinding(db)!, address),
          () => proof,
          { tombstones: false },
        ),
      );
      return {
        texts: messages.map(({ text }) => text?.trim()),
        encoded: encoded.mock.calls.map(([source]) => source),
      };
    };
    const proof = [
      { materialRef: grant, observedVersion: 1, accessEpoch: 1 },
    ] as MaterialEvidence[];
    const first = capture(proof);
    expect(first.encoded).toHaveLength(2);
    expect(first.texts).toEqual([
      'Reused plain text',
      'Rechecked [account](ac-ref:r1)',
    ]);
    const again = capture(proof);
    expect(again.encoded).toEqual(['Rechecked ' + link]);
    expect(again.texts).toEqual(first.texts);
    const denied = capture();
    expect(denied.texts[0]).toBe('Reused plain text');
    expect(denied.texts[1]).not.toContain('ac-ref:');
  } finally {
    await f.stop();
  }
});
