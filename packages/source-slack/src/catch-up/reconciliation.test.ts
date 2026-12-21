import { ApplicationDatabase } from '@accomplice/store';
import { sourcePlaceAccess, sourcePlaces, sources } from '@accomplice/sources';
import { eq } from 'drizzle-orm';
import { expect, test, vi } from 'vitest';
import { eligibleReconciliationPlaces } from './reconciliation.js';
import { pageBodyIdentities } from '../map/identities.js';
import { slackMessage } from '../read.js';

test('prepares distinct text and rich identity candidates at most once per reconciliation page', () => {
  const db = new ApplicationDatabase(':memory:');
  try {
    db.transaction((tx) => {
      const preloadSourceIdentities = vi.fn();
      const rows = [
        slackMessage.parse({
          ts: '100.000001',
          text: '<@ULEGACY> <#CLEGACY>',
          blocks: [
            { type: 'section', text: { type: 'mrkdwn', text: '<@USECTION>' } },
            {
              type: 'rich_text',
              elements: [
                {
                  type: 'rich_text_list',
                  elements: [
                    {
                      type: 'rich_text_section',
                      elements: [
                        { type: 'user', user_id: 'URICH' },
                        { type: 'channel', channel_id: 'CRICH' },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }),
        slackMessage.parse({ ts: '101.000001', text: '<@URICH> <#CRICH>' }),
      ];
      const prepare = pageBodyIdentities(
        { preloadSourceIdentities },
        tx,
        'src',
        rows,
      );
      expect(preloadSourceIdentities).not.toHaveBeenCalled();
      prepare();
      prepare();
      expect(preloadSourceIdentities.mock.calls).toEqual([
        [tx, 'src', 'account', new Set(['ULEGACY', 'USECTION', 'URICH'])],
        [tx, 'src', 'place', new Set(['CLEGACY', 'CRICH'])],
      ]);
    });
  } finally {
    db.close();
  }
});

test('reconciliation excludes reference-only places before applying the enrollment limit', () => {
  const db = new ApplicationDatabase(':memory:');
  db.migrate();
  try {
    const sourceId = 'src';
    const viewer = 'USELF';
    const sourceVersion = { kind: 'snapshot', sequence: 1 } as const;
    db.transaction((tx) => {
      tx.db
        .insert(sources)
        .values({
          id: sourceId,
          kind: 'slack',
          displayName: 'Fixture',
          status: 'connected',
          createdAt: 1,
        })
        .run();
      for (const [place, type, referenceOnly] of [
        ['C1', 'unknown', true],
        ['C2', 'channel', false],
      ] as const) {
        tx.db
          .insert(sourcePlaces)
          .values({
            id: place,
            sourceId,
            identifier: place,
            type,
            referenceOnly,
            sourceVersion,
            materialVersion: 1,
          })
          .run();
        tx.db
          .insert(sourcePlaceAccess)
          .values({
            sourceId,
            place,
            viewer,
            sourceVersion,
            visible: true,
            epoch: 1,
          })
          .run();
      }
    });
    const first = () =>
      db.readCommitted((r) =>
        eligibleReconciliationPlaces(r, sourceId, viewer, '', 1),
      );
    expect(first()).toEqual([{ place: 'C2', type: 'channel', epoch: 1 }]);
    db.transaction((tx) => {
      tx.db
        .update(sourcePlaces)
        .set({ type: 'channel', referenceOnly: false })
        .where(eq(sourcePlaces.id, 'C1'))
        .run();
    });
    expect(first()).toEqual([{ place: 'C1', type: 'channel', epoch: 1 }]);
  } finally {
    db.close();
  }
});
