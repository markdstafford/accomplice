import { ApplicationDatabase } from '@accomplice/store';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  checkedHealth,
  initialHealth,
  projectHealth,
  readHealth,
  writeSourceHealth,
  type PersistedHealth,
} from './health.js';
import { registerSourceChanges, writeSlackConnection } from './records.js';
import type { SlackIdentity } from '@accomplice/contract';

const identity: SlackIdentity = {
  workspaceId: 'TACME',
  workspaceName: 'Acme',
  workspaceDomain: 'acme',
  slackUserId: 'UPRIYA',
  slackUserDisplayName: 'Priya',
  appId: 'AAPPCOMP',
  grantedScopes: ['search:read'],
};
const coverage: PersistedHealth = {
  ...initialHealth(1),
  live: { status: 'current', since: 12 },
  history: {
    status: 'loading',
    completed: 4,
    total: 5,
    unit: 'channels',
    oldestCoveredAt: 1,
  },
  connectorRateLimitDelay: { retryAt: 100, reason: 'History reads paused.' },
};
let db: ApplicationDatabase;
beforeEach(() => {
  db = new ApplicationDatabase(':memory:');
  db.migrate();
  registerSourceChanges(db);
});
afterEach(() => db.close());

test('validation overlays live without changing history or connector-owned delay', () => {
  const revoked = checkedHealth(coverage, {
    outcome: 'needs-attention',
    issue: { code: 'token-revoked' },
  });
  const delay = checkedHealth(revoked, {
    outcome: 'check-deferred',
    notice: { code: 'slack-unreachable', retryAt: 200 },
    rateLimited: true,
  });
  expect(projectHealth(delay, 50)).toMatchObject({
    live: projectHealth(revoked, 50).live,
    history: coverage.history,
    accessIssue: revoked.accessIssue,
    rateLimitDelay: { retryAt: 200 },
  });
  expect(projectHealth(delay, 200)).toMatchObject({
    validationNotice: { code: 'slack-unreachable' },
    rateLimitDelay: null,
  });
  const restored = checkedHealth(delay, { outcome: 'verified', identity });
  expect(projectHealth(restored, 50)).toMatchObject({
    live: coverage.live,
    history: coverage.history,
    rateLimitDelay: coverage.connectorRateLimitDelay,
    accessIssue: null,
    validationNotice: null,
  });
});

test('health and its identifier-only change publish or roll back together', () => {
  db.transaction((tx) => {
    writeSlackConnection(tx, 'source-a', identity, 1, false);
    writeSourceHealth(tx, 'source-a', initialHealth(1), 1);
  });
  expect(db.changeLog.readAfter(0, 2)).toMatchObject([
    {
      kind: 'source-health-changed',
      subjectKind: 'source',
      subjectId: 'source-a',
      data: {},
    },
  ]);
  expect(() =>
    db.transaction((tx) => {
      writeSourceHealth(tx, 'source-a', coverage, 12);
      throw new Error('roll back');
    }),
  ).toThrow('roll back');
  expect(db.readCommitted((reader) => readHealth(reader, 'source-a'))).toEqual(
    initialHealth(1),
  );
  expect(db.changeLog.head()).toBe(1);
  db.transaction((tx) => writeSourceHealth(tx, 'source-a', coverage, 12));
  expect(db.readCommitted((reader) => readHealth(reader, 'source-a'))).toEqual({
    ...coverage,
    updatedAt: 12,
  });
  expect(db.changeLog.head()).toBe(2);
});
