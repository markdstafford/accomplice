import type {
  AiEmbeddingsProgress,
  AiEmbeddingsStatus,
} from '@accomplice/contract';

const bytes = (count: number) =>
  count >= 1e9
    ? (count / 1e9).toFixed(1) + ' GB'
    : count >= 1e6
      ? Math.round(count / 1e6) + ' MB'
      : count >= 1e3
        ? Math.round(count / 1e3) + ' kB'
        : Math.round(count) + ' B';

const reasonLabels = {
  transport: 'Model download interrupted.',
  'checksum-mismatch': 'Model verification failed. The file was not used.',
  'runtime-unavailable': 'The local model runtime is unavailable.',
  'dimension-mismatch':
    'Model verification failed. The embedding dimension did not match.',
  'insufficient-space': 'Free up disk space. Accomplice will check again.',
  storage: 'The local model could not be saved or read.',
};

export function EmbeddingStatus({
  status,
  loading,
  label,
}: {
  status: AiEmbeddingsStatus | AiEmbeddingsProgress | undefined;
  loading: boolean;
  label(profileId: string, model: string): string;
}) {
  if (!status)
    return (
      <p role="status">
        {loading
          ? 'Loading embedding status…'
          : 'Embedding status unavailable.'}
      </p>
    );
  const { download, serving, pendingReason, rebuild } = status;
  const servingName = serving && label(serving.profileId, serving.model);
  const rebuildName = rebuild && label(rebuild.profileId, rebuild.model);
  const downloadMessage = {
    'not-started': 'Waiting to set up the local model.',
    downloading: 'Downloading local model',
    verifying: 'Verifying local model…',
    verified: 'Local model file verified.',
    retrying:
      download.reason === 'insufficient-space'
        ? reasonLabels['insufficient-space']
        : download.reason === 'checksum-mismatch'
          ? 'The file failed verification and was not used. Accomplice will download it again.'
          : download.reason === 'transport'
            ? 'Model download interrupted. Accomplice will retry.'
            : 'Local model setup is waiting to retry.',
    failed: download.reason
      ? reasonLabels[download.reason]
      : 'Local model setup failed.',
  }[download.state];
  return (
    <div>
      <div role="status" aria-atomic="true">
        {downloadMessage && <p>{downloadMessage}</p>}
        {serving && (
          <p>
            {serving.available ? 'Serving: ' : 'Previous space: '}
            {servingName}
          </p>
        )}
        {pendingReason && (
          <p>
            Similarity pending ·{' '}
            {pendingReason === 'no-serving-space'
              ? 'first index not ready'
              : 'previous profile unavailable'}
          </p>
        )}
        {rebuild && (
          <p>
            Building {rebuildName} ·{' '}
            {rebuild.remaining === null
              ? 'Counting inputs…'
              : 'Checking coverage'}
          </p>
        )}
      </div>
      {download.state === 'downloading' && (
        <p>
          {bytes(download.bytesReceived)}
          {download.totalBytes === null
            ? ''
            : ' of ' + bytes(download.totalBytes)}{' '}
          {'bytesPerSecond' in download && download.bytesPerSecond != null && (
            <>{bytes(download.bytesPerSecond)}/s </>
          )}
          <progress
            aria-label="Local model download"
            {...(download.totalBytes
              ? { max: download.totalBytes, value: download.bytesReceived }
              : {})}
          />
        </p>
      )}
      {rebuild && rebuild.remaining !== null && (
        <p>
          {rebuild.covered} covered, {rebuild.remaining} remaining · checked
          through change {rebuild.throughPosition}{' '}
          {rebuild.covered + rebuild.remaining > 0 && (
            <progress
              aria-label="Embedding rebuild coverage"
              max={rebuild.covered + rebuild.remaining}
              value={rebuild.covered}
            />
          )}
        </p>
      )}
    </div>
  );
}
