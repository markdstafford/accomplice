import { expect, test } from 'vitest';
import {
  aiEmbeddingsProgress,
  aiEmbeddingsStatus,
  projectAiEmbeddingsStatus,
} from './index.js';

test.each([
  ['not-started', null],
  ['downloading', null],
  ['verifying', null],
  ['verified', null],
  ['retrying', 'transport'],
  ['retrying', 'insufficient-space'],
  ['retrying', 'checksum-mismatch'],
  ['failed', 'storage'],
  ['failed', 'runtime-unavailable'],
  ['failed', 'dimension-mismatch'],
] as const)(
  'projects %s / %s to the old strict schema from one snapshot',
  (state, reason) => {
    const progress = aiEmbeddingsProgress.parse({
      download: {
        state,
        reason,
        bytesReceived: 1,
        totalBytes: 15,
        bytesPerSecond: state === 'downloading' ? 2.5 : null,
      },
      serving: {
        spaceId: 's',
        profileId: 'p',
        model: 'synthetic',
        available: true,
      },
      pendingReason: null,
      rebuild: {
        spaceId: 's2',
        profileId: 'p2',
        model: 'synthetic',
        phase: 'catching-up',
        covered: 9,
        remaining: 6,
        throughPosition: 1,
      },
    });
    expect(aiEmbeddingsStatus.safeParse(progress).success).toBe(false);
    const legacy = aiEmbeddingsStatus.parse(
      projectAiEmbeddingsStatus(progress),
    );
    expect(legacy).toEqual({
      ...progress,
      download: {
        state,
        reason: reason === 'insufficient-space' ? 'storage' : reason,
        bytesReceived: 1,
        totalBytes: 15,
      },
    });
  },
);
