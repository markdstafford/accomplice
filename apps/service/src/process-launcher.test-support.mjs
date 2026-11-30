import { LOCAL_ACCESS_ITEM, MemorySecretStore } from '@accomplice/store';
import { boot } from '../dist/boot.js';

// Generic provider: deliberately unrelated to scratch IDs and field names.
const proof = {
  kind: 'fixture',
  views: ['proof'],
  read() {
    return {
      view: () => ({
        snapshot: () => [
          { itemRef: { kind: 'fixture', id: 'other' }, fields: { score: 17 } },
        ],
      }),
      visibility: {
        isVisible: () => true,
        *denied() {},
        withdrawal: () => undefined,
        project: (row, views) =>
          views.has('proof')
            ? [
                {
                  type: 'left',
                  position: row.position,
                  viewId: 'proof',
                  itemRef: { kind: 'fixture', id: row.subjectId },
                },
              ]
            : [],
      },
    };
  },
};

process.once(
  'message',
  async ({ accountHome, bearer, composition, jobFixture, viewFixture }) => {
    try {
      const secrets = new MemorySecretStore();
      await secrets.set(LOCAL_ACCESS_ITEM, bearer);
      process.disconnect();
      process.exitCode = await boot(composition, {
        accountHome,
        secrets,
        jobFixture,
        liveProviders: viewFixture ? [proof] : [],
        // These process tests prove publication correctness, not CPU speed.
        // Only the rendering budget is virtual; the permit and sockets are real.
        liveWorkNow: () => 0,
      });
    } catch {
      process.stderr.write('Test service launcher failed\n');
      process.exitCode = 1;
      if (process.connected) process.disconnect();
    }
  },
);
