import { expect, test, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { currentConversationBinding } from '@accomplice/conversations';
import { ApplicationDatabase } from '@accomplice/store';
import {
  referenceResolution,
  type ReferenceResult,
} from './reference-resolution.js';
import {
  referenceFixture,
  repeatedBody,
  sourceId,
  viewer,
  workspace,
} from './reference-resolution.test-support.js';

test('one row and 240 repeated rows use the same store lookups, with no network', () => {
  const writer = new ApplicationDatabase(':memory:');
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('Unexpected network'));
  try {
    writer.migrate();
    const { author, participants } = referenceFixture(writer);
    const measure = (count: number, markdown = repeatedBody) =>
      writer.read((db) => {
        const lookup = vi.fn();
        const picture = vi.fn(() => 'https://fixtures.invalid/emoji.png');
        const resolver = referenceResolution(
          () => db,
          currentConversationBinding(db)!,
          workspace,
          { lookup, picture },
        );
        const rows: ReferenceResult[] = [];
        const inputs = Array.from({ length: count }, (_, i) => ({
          key: 'row-' + i,
          markdown,
          sourceAuthor: author,
          containingPlace: { sourceId, identifier: 'CROOM' },
        }));
        const steps = resolver.project(inputs, (result) => {
          rows.push(result);
        });
        while (!steps.next().done) {
          // Advance inside the same committed scope.
        }
        return { rows, lookups: lookup.mock.calls, picture };
      });
    const one = measure(1);
    const page = measure(240);
    expect(page.rows).toHaveLength(240);
    expect(page.lookups).toEqual(one.lookups);
    expect(one.lookups).toEqual([
      ['native', 1],
      ['place', 1],
      ['emoji', 1],
    ]);
    expect(page.rows[239]).toMatchObject({
      key: 'row-239',
      text: 'Ask @Alex in #rollout :shipit:',
      author: {
        label: 'Alex',
        target: { kind: 'account', id: 'account-alex' },
      },
    });
    expect(page.rows[0]?.markdown).toContain(
      'https://fixtures.invalid/emoji.png',
    );
    const distinct = Array.from(
      { length: 83 },
      (_, i) => `[x](accomplice://accounts/id-${i})`,
    ).join(' ');
    expect(measure(4, distinct).lookups).toEqual([
      ['native', 1],
      ['account', 32],
      ['account', 32],
      ['account', 19],
    ]);
    writer.transaction((tx) =>
      participants.setAccountReferenceLabel(
        tx,
        sourceId,
        viewer,
        'account-alex',
        'My Alex',
      ),
    );
    expect(measure(1).rows[0]).toMatchObject({
      text: 'Ask @My Alex in #rollout :shipit:',
      author: {
        label: 'My Alex',
        target: { kind: 'account', id: 'account-alex' },
      },
    });
    const clockKey =
      'property:source-account:account-alex:personalReferenceLabel';
    const checkedLabel = () =>
      writer.read((db) =>
        participants.accountReferenceLabel(
          db,
          sourceId,
          viewer,
          'account-alex',
        ),
      );
    expect(checkedLabel()).toBe('My Alex');
    writer.transaction(({ db }) =>
      db.run(
        sql`UPDATE material_state SET current_version = current_version + 1 WHERE material_ref = ${clockKey}`,
      ),
    );
    expect(checkedLabel()).toBe('Alex');
    expect(measure(1).rows[0]?.author?.label).toBe('Alex');
    writer.transaction(({ db }) =>
      db.run(
        sql`UPDATE material_state SET current_version = current_version - 1 WHERE material_ref = ${clockKey}`,
      ),
    );
    writer.transaction(({ db }) =>
      db.run(sql`INSERT INTO material_source_gate (source_id, generation, held)
      VALUES (${sourceId}, 1, 1)`),
    );
    expect(measure(1).rows[0]?.author?.label).toBe('Alex');
    writer.transaction(({ db }) =>
      db.run(sql`DELETE FROM material_source_gate`),
    );
    expect(measure(1).rows[0]?.author?.label).toBe('My Alex');
    writer.transaction(({ db }) =>
      db.run(
        sql`INSERT INTO participant_binding_access VALUES (${sourceId}, 0)`,
      ),
    );
    expect(checkedLabel()).toBeUndefined();
    expect(measure(1).rows[0]?.author?.label).toBe('Unknown author');
    writer.transaction(({ db }) =>
      db.run(sql`DELETE FROM participant_binding_access`),
    );
    writer.transaction(({ db }) => {
      db.run(sql`INSERT INTO source_emoji (id, shortcode, source_id, place_identifier)
        VALUES ('room-art', 'shipit', ${sourceId}, 'CROOM'), ('other-art', 'shipit', ${sourceId}, 'CREFERENCE')`);
    });
    const scoped = measure(
      1,
      '![:shipit:](accomplice://emoji/room-art) ![:shipit:](accomplice://emoji/other-art)',
    );
    expect(scoped.picture).toHaveBeenCalledOnce();
    expect(scoped.rows[0]?.markdown).toBe(
      '![:shipit:](https://fixtures.invalid/emoji.png) :shipit:',
    );
    // Model a merged participant whose representative is the other account.
    writer.transaction(({ db }) => {
      db.run(sql`INSERT INTO participant_views (id, viewer, revision, account_set, name_account)
        VALUES ('merged', 'local', 'fixture', '["account-alex","account-other"]', 'account-other')`);
      db.run(sql`INSERT INTO participant_view_accounts VALUES
        ('local', 'account-alex', 'merged'), ('local', 'account-other', 'merged')`);
    });
    expect(measure(1).rows[0]?.author).toEqual({
      label: 'My Alex',
      target: { kind: 'account', id: 'account-alex' },
    });
    writer.transaction(({ db }) => {
      db.run(
        sql`UPDATE source_place_access SET visible = 0 WHERE place = 'CREFERENCE'`,
      );
      db.run(
        sql`INSERT INTO source_account_access VALUES ('account-alex', ${viewer}, 0, '{}')`,
      );
    });
    expect(
      writer.read((db) =>
        participants.accountReferenceLabel(
          db,
          sourceId,
          viewer,
          'account-alex',
        ),
      ),
    ).toBeUndefined();
    const denied = measure(1).rows[0]!;
    expect(denied).toMatchObject({
      text: 'Ask @someone in #channel :shipit:',
      author: { label: 'Unknown author' },
    });
    expect(denied.markdown).not.toMatch(
      /account-alex|place-reference|old label|private label|emoji-id/,
    );
    writer.transaction(({ db }) => {
      db.run(sql`INSERT INTO participant_views (id, viewer, revision, account_set, name_account)
        VALUES ('split', 'local', 'fixture-2', '["account-alex"]', 'account-alex')`);
      db.run(
        sql`UPDATE participant_view_accounts SET view_id = 'split' WHERE account_id = 'account-alex'`,
      );
    });
    expect(measure(1).rows[0]).toEqual(denied);
    const emoji = measure(
      1,
      '![:shipit:](accomplice://emoji/wrong-workspace) ![:wrong:](accomplice://emoji/emoji-id) ![wrong](accomplice://emoji/emoji-id)',
    );
    expect(emoji.rows[0]?.text).toBe(':shipit: :wrong: :emoji:');
    expect(emoji.picture).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
    writer.close();
  }
});
