import type { AiEmbeddingsProgress } from '@accomplice/contract';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { SimilarTextStatus } from './embedding-status.js';

type Download = AiEmbeddingsProgress['download'];
const serving = {
  spaceId: 'space',
  profileId: 'local',
  model: 'Qwen3-Embedding-0.6B',
  available: true,
};
const rebuild = {
  spaceId: 'next',
  profileId: 'local',
  model: 'Qwen3-Embedding-0.6B',
  phase: 'enumerating',
  covered: 1200,
  remaining: 300,
  throughPosition: 7,
} as const;
const show = (
  download: Partial<Download> = {},
  value: Partial<AiEmbeddingsProgress> = {},
) =>
  renderToStaticMarkup(
    <SimilarTextStatus
      loading={false}
      status={{
        download: {
          state: 'verified',
          bytesReceived: 0,
          totalBytes: null,
          reason: null,
          bytesPerSecond: null,
          ...download,
        },
        serving: null,
        pendingReason: null,
        rebuild: null,
        ...value,
      }}
    />,
  );
const words = (markup: string) =>
  markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const ready = 'Ready · Qwen3 0.6B · Runs on this Mac';

test('it is ready only when it can serve, not when its file is verified', () => {
  expect(words(show({}, { serving }))).toBe(`|${ready}|`);
  expect(words(show())).toBe('|Similar text is unavailable.|');
  expect(words(show({}, { serving: { ...serving, available: false } }))).toBe(
    '|Similar text is unavailable.|',
  );
  expect(words(show({}, { pendingReason: 'no-serving-space' }))).toBe(
    '|Preparing Similar text…|',
  );
});

test.each([
  ['not-started', null, 'Waiting to set up the local model.'],
  ['verifying', null, 'Verifying the local model…'],
  [
    'retrying',
    'insufficient-space',
    'Free up disk space. Accomplice will check again.',
  ],
  [
    'retrying',
    'checksum-mismatch',
    'The model file failed verification and was not used. Accomplice will download it again.',
  ],
  [
    'retrying',
    'transport',
    'Model download interrupted. Accomplice will retry.',
  ],
  ['retrying', 'storage', 'Local model setup is waiting to retry.'],
  ['retrying', null, 'Local model setup is waiting to retry.'],
  ['failed', 'transport', 'Model download interrupted.'],
  [
    'failed',
    'checksum-mismatch',
    'Model verification failed. The file was not used.',
  ],
  [
    'failed',
    'dimension-mismatch',
    'Model verification failed. The file was not used.',
  ],
  ['failed', 'runtime-unavailable', 'The local model runtime is unavailable.'],
  ['failed', 'storage', 'The local model could not be saved or read.'],
  [
    'failed',
    'insufficient-space',
    'Not enough disk space to set up the local model.',
  ],
  ['failed', null, 'Local model setup failed.'],
] as const)('%s because of %s', (state, reason, text) => {
  expect(words(show({ state, reason }))).toBe(`|${text}|`);
});

test('a download shows what it has, and an unknown size shows no share', () => {
  const known = show({
    state: 'downloading',
    bytesReceived: 420e6,
    totalBytes: 1.2e9,
    bytesPerSecond: 8e6,
  });
  expect(words(known)).toContain(
    'Downloading 420 MB of 1.2 GB · 8 MB/s · Qwen3 0.6B · Runs on this Mac',
  );
  expect(known).toMatch(/<progress aria-label="Similar text download" max=/);
  const unknown = show({ state: 'downloading', bytesReceived: 420e6 });
  expect(words(unknown)).toContain('Downloading 420 MB · Qwen3 0.6B');
  expect(unknown).toContain('<progress aria-label="Similar text download">');
});

test('preparing shows beside a model that still serves, without internal places', () => {
  const both = show({}, { serving, rebuild });
  expect(words(both)).toBe(
    `|${ready}|Preparing Similar text · 1,200 ready · 300 remaining|`,
  );
  expect(both).toMatch(
    /<progress aria-label="Preparing Similar text" max="1500" value="1200"/,
  );
  expect(
    words(show({}, { rebuild: { ...rebuild, covered: 0, remaining: null } })),
  ).toBe('|Preparing Similar text…|');
});

test('no reading yet, and none to be had', () => {
  const missing = (loading: boolean) =>
    words(
      renderToStaticMarkup(
        <SimilarTextStatus status={undefined} loading={loading} />,
      ),
    );
  expect(missing(true)).toBe('|Loading Similar text status…|');
  expect(missing(false)).toBe('|Similar text status is unavailable.|');
});
