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
const number = new Intl.NumberFormat('en-US');
const modelName = (model: string) => model.replace('-Embedding-', ' ');
/** The one model Similar text uses, before the service can name it. */
const pinned = 'Qwen3 0.6B';
const here = 'Runs on this Mac';

type Status = AiEmbeddingsStatus | AiEmbeddingsProgress;
const notUsed = 'Model verification failed. The file was not used.';
const failed: Record<NonNullable<Status['download']['reason']>, string> = {
  transport: 'Model download interrupted.',
  'checksum-mismatch': notUsed,
  'dimension-mismatch': notUsed,
  'runtime-unavailable': 'The local model runtime is unavailable.',
  storage: 'The local model could not be saved or read.',
  'insufficient-space': 'Not enough disk space to set up the local model.',
};
const retrying: Partial<typeof failed> = {
  'insufficient-space': 'Free up disk space. Accomplice will check again.',
  'checksum-mismatch':
    'The model file failed verification and was not used. Accomplice will download it again.',
  transport: 'Model download interrupted. Accomplice will retry.',
};

/** What the local model's own file is waiting for, if anything. */
function setup({ download: { state, reason }, serving }: Status) {
  switch (state) {
    case 'not-started':
      return serving?.available
        ? undefined
        : 'Waiting to set up the local model.';
    case 'verifying':
      return 'Verifying the local model…';
    case 'retrying':
      return (
        (reason && retrying[reason]) ?? 'Local model setup is waiting to retry.'
      );
    case 'failed':
      return reason ? failed[reason] : 'Local model setup failed.';
    default:
      return undefined;
  }
}

/** Whether related messages can be found now, and what is under way. */
export function SimilarTextStatus({
  status,
  loading,
}: {
  status: Status | undefined;
  loading: boolean;
}) {
  if (!status)
    return (
      <div role="status">
        {loading
          ? 'Loading Similar text status…'
          : 'Similar text status is unavailable.'}
      </div>
    );
  const { download, serving, pendingReason, rebuild } = status;
  const downloading = download.state === 'downloading';
  const waiting = setup(status);
  const total =
    rebuild?.remaining == null
      ? undefined
      : rebuild.covered + rebuild.remaining;
  const preparing = rebuild
    ? rebuild.remaining === null
      ? 'Preparing Similar text…'
      : `Preparing Similar text · ${number.format(rebuild.covered)} ready · ${number.format(rebuild.remaining)} remaining`
    : download.state === 'verified' &&
        !serving?.available &&
        pendingReason === 'no-serving-space'
      ? 'Preparing Similar text…'
      : undefined;
  return (
    <>
      <div role="status">
        {serving?.available && (
          <div>
            Ready · {modelName(serving.model)} · {here}
          </div>
        )}
        {waiting && <div>{waiting}</div>}
        {preparing && !total && <div>{preparing}</div>}
        {!serving?.available && !waiting && !preparing && !downloading && (
          <div>Similar text is unavailable.</div>
        )}
      </div>
      {downloading && (
        <>
          <div>
            {[
              'Downloading ' +
                bytes(download.bytesReceived) +
                (download.totalBytes === null
                  ? ''
                  : ' of ' + bytes(download.totalBytes)),
              ...('bytesPerSecond' in download &&
              download.bytesPerSecond != null
                ? [bytes(download.bytesPerSecond) + '/s']
                : []),
              pinned,
              here,
            ].join(' · ')}
          </div>
          <progress
            aria-label="Similar text download"
            {...(download.totalBytes
              ? { max: download.totalBytes, value: download.bytesReceived }
              : {})}
          />
        </>
      )}
      {/* The counts move often, so they are not announced. */}
      {preparing && !!total && <div>{preparing}</div>}
      {rebuild && (
        <progress
          aria-label="Preparing Similar text"
          {...(total ? { max: total, value: rebuild.covered } : {})}
        />
      )}
    </>
  );
}
