import {
  Button,
  Icon,
  Popover,
  PopoverBody,
  PopoverFooter,
  PopoverSection,
  PopoverStatus,
  ProgressBar,
  Spinner,
} from '@accomplice/ui';
import { useEffect, useRef, useState } from 'react';
import type {
  NativeClient,
  ReleaseState,
  UpdateFailure,
  UpdateProgress,
} from '../connection/native.js';
import { interactiveOverlay } from '../keyboard/dispatch.js';
import { shellActions } from './actions.js';

const openedKey = 'release-update-panel-v1';
const updatingLabel = 'Updating…';

/** Only a changed step is announced. The amount moves too often for that. */
function Progress({ value }: { value: UpdateProgress }) {
  const { step, received, version } = value;
  const total = value.total ?? 0;
  if (step === 'checking') return 'Checking the download…';
  if (step === 'canceling') return 'Canceling…';
  const name = version ? ' ' + version : '';
  if (step === 'installing') return 'Installing' + name + '…';
  return (
    <>
      Downloading{name}
      <span aria-hidden="true">
        {total > 0
          ? ': ' +
            Math.floor(received / 1e6) +
            ' of ' +
            Math.round(total / 1e6) +
            ' MB'
          : '…'}
      </span>
    </>
  );
}

function explanation(failure: UpdateFailure) {
  switch (failure.reason) {
    case 'space': {
      const bytes = failure.requiredFreeBytes;
      const amount =
        bytes && Number.isSafeInteger(bytes) && bytes > 0
          ? ' ' + Math.ceil(bytes / 1024 ** 3) + ' GB'
          : ' some disk space';
      return (
        'There isn’t enough space to prepare the update. Free up' +
        amount +
        ', then try again.'
      );
    }
    case 'download':
      return 'The download didn’t finish. Check your internet connection and try again.';
    case 'verification':
      return 'The download couldn’t be verified. Try again later.';
    case 'backup':
      return 'Accomplice couldn’t verify a copy of your data. Try again later.';
    case 'stop':
      return 'The background service couldn’t stop cleanly. Let it finish its work, then try again.';
    case 'window':
      return 'Accomplice couldn’t close its window. Finish what you’re doing, then try again.';
    case 'exchange':
      return 'macOS didn’t replace the app. Try again later or use the verified release image from Terminal.';
    case 'refused':
      return 'Accomplice couldn’t prepare this update. Try again later.';
  }
}

export function useReleaseUpdate(native?: NativeClient) {
  const [value, setValue] = useState<ReleaseState>({ state: 'none' });
  const [canceling, setCanceling] = useState(false);
  const [canceled, setCanceled] = useState(false);
  const working = useRef(false);
  const canceledAttempt = useRef(false);
  const checkSoon = useRef<(() => void) | undefined>(undefined);
  const current = useRef(native);

  /** Canceling ends with the same offer, so only this window can say why. */
  function adopt(next: ReleaseState) {
    setValue(next);
    if (next.state === 'preparing') return;
    if (canceledAttempt.current && next.state === 'available')
      setCanceled(true);
    canceledAttempt.current = false;
    setCanceling(false);
  }

  useEffect(() => {
    current.current = native;
    if (!native?.releaseUpdate) return;
    let stopped = false;
    let checking = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function schedule(delay: number) {
      if (stopped) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => void check(), delay);
    }
    async function check() {
      if (checking) return;
      if (timer !== undefined) clearTimeout(timer);
      checking = true;
      let delay = 30_000;
      const during = working.current;
      try {
        if (!stopped) {
          const next = await native?.releaseUpdate?.();
          // The consenting call owns the outcome. Until it replies, a poll
          // may only add progress, and one that crosses it is out of date.
          if (
            next &&
            next.state !== 'busy' &&
            !stopped &&
            during === working.current &&
            (!during || next.state === 'preparing')
          )
            adopt(next);
          if (next?.state === 'handedOff' || next?.state === 'busy')
            delay = 1500;
          else if (next?.state === 'preparing')
            delay = next.step === 'installing' ? 1500 : 500;
        }
      } catch {
        // Background errors do not obscure an existing verified offer.
      } finally {
        checking = false;
        schedule(working.current ? Math.min(delay, 500) : delay);
      }
    }
    const wake = (event: string) => {
      if (event === 'did-wake') void check();
    };
    const unlisten = native
      .listen('service-power', wake)
      .catch(() => undefined);
    const soon = () => schedule(working.current ? 500 : 1500);
    checkSoon.current = soon;
    void check();
    return () => {
      stopped = true;
      if (checkSoon.current === soon) checkSoon.current = undefined;
      if (timer !== undefined) clearTimeout(timer);
      void unlisten.then((stop) => stop?.());
    };
  }, [native]);

  async function start(id: string) {
    const owner = current.current;
    if (!owner?.releaseUpdate || working.current) return;
    const before = value;
    working.current = true;
    canceledAttempt.current = false;
    setCanceled(false);
    setValue({
      state: 'preparing',
      step: 'downloading',
      received: 0,
      total: null,
      ...(before.state === 'available'
        ? {
            version: before.version,
            notes: before.notes,
            missingHistory: before.missingHistory,
          }
        : { version: null, notes: [], missingHistory: false }),
    });
    checkSoon.current?.();
    try {
      let next = await owner.releaseUpdate(id);
      if (next.state === 'busy') {
        // A background check owns the native flight. No install was started.
        next = await owner.releaseUpdate();
      }
      if (current.current === owner)
        adopt(next.state === 'busy' ? before : next);
    } catch {
      // Lost IPC is not proof of an unchanged installation.
      if (current.current === owner) adopt({ state: 'handedOff' });
    } finally {
      working.current = false;
      checkSoon.current?.();
    }
  }

  async function cancel() {
    const owner = current.current;
    if (!owner?.cancelUpdate || canceling) return;
    setCanceling(true);
    canceledAttempt.current = true;
    let accepted = false;
    try {
      accepted = await owner.cancelUpdate();
    } catch {
      // Not known to have stopped. The next poll says what is happening.
    }
    if (accepted) return;
    canceledAttempt.current = false;
    setCanceling(false);
  }

  return {
    value:
      canceling && value.state === 'preparing' && value.step !== 'installing'
        ? { ...value, step: 'canceling' as const }
        : value,
    canceled,
    start,
    cancel: () => void cancel(),
    dismissCanceled: () => setCanceled(false),
    changelog: () => {
      void native?.openReleaseChangelog?.().catch(() => undefined);
    },
  };
}

export function ReleaseUpdate({
  controller,
  visible,
}: {
  controller: ReturnType<typeof useReleaseUpdate>;
  visible: boolean;
}) {
  const { value, canceled, start, cancel, changelog, dismissCanceled } =
    controller;
  const [open, setOpen] = useState(false);
  const shown = useRef<string | undefined>(undefined);
  const failure = value.state === 'failed' ? value : undefined;
  const progress = value.state === 'preparing' ? value : undefined;
  const step = progress?.step;
  const attemptId = failure?.attemptId;
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!visible || value.state === 'handedOff' || value.state === 'none')
      setOpen(false);
  }, [visible, value.state]);
  useEffect(() => {
    if (!visible || attemptId === undefined || shown.current === attemptId)
      return;
    try {
      if (localStorage.getItem(openedKey) === attemptId) return;
    } catch {
      /* A missing presentation preference cannot affect consent. */
    }
    let frame = 0;
    const maybeOpen = () => {
      if (shown.current === attemptId) return;
      cancelAnimationFrame(frame);
      // Let Radix's previous surface release focus before opening this one.
      frame = requestAnimationFrame(() => {
        if (interactiveOverlay(content.current)) return;
        shown.current = attemptId;
        observer.disconnect();
        try {
          localStorage.setItem(openedKey, attemptId);
        } catch {
          /* memory fallback */
        }
        setOpen(true);
      });
    };
    const observer = new MutationObserver(maybeOpen);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-state', 'role'],
    });
    maybeOpen();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [attemptId, visible]);
  // Each step can replace the button that was just pressed. Keep the keyboard
  // in the panel, but never on Cancel, where a held Enter would press it.
  useEffect(() => {
    if (open && document.activeElement === document.body)
      content.current?.focus();
  }, [open, step, canceled]);
  function change(next: boolean) {
    setOpen(next);
    if (!next) dismissCanceled();
  }
  const offer = value.state === 'available' ? value : undefined;
  if (!visible || !(offer || failure || progress)) return null;
  const release = offer ?? progress;
  const id = offer?.id ?? failure?.id;
  const action = failure ? shellActions.updateFailed : shellActions.update;
  return (
    <Popover
      layout="scrolling"
      open={open}
      onOpenChange={change}
      contentRef={content}
      title={
        failure
          ? 'Accomplice wasn’t updated'
          : offer
            ? 'Accomplice ' + offer.version + ' is available'
            : 'Updating Accomplice'
      }
      trigger={
        // Not `busy`: that would keep the panel, and Cancel, out of reach.
        <Button variant="ghost" tone={failure ? 'danger' : 'accent'}>
          {progress ? <Spinner /> : <Icon icon={action.icon} />}
          {progress ? updatingLabel : action.label}
        </Button>
      }
    >
      {failure && (
        <>
          <p>{explanation(failure)}</p>
          <p>
            Nothing was changed. You’re still using {failure.installedVersion}.
          </p>
        </>
      )}
      {!!release?.notes.length && (
        <PopoverBody label="Release notes">
          {release.notes.map((note) => (
            <PopoverSection
              key={note.version}
              title={
                release.notes.length === 1
                  ? undefined
                  : 'Accomplice ' + note.version
              }
            >
              <time dateTime={note.date}>{note.date}</time>
              <ul>
                {note.bullets.map((text, index) => (
                  <li key={index}>{text}</li>
                ))}
              </ul>
            </PopoverSection>
          ))}
          {release.missingHistory && (
            <p>Some earlier release notes aren’t included here.</p>
          )}
        </PopoverBody>
      )}
      {release && (
        <PopoverStatus>
          {(progress || canceled) && (
            <p role="status">
              {progress ? (
                <Progress value={progress} />
              ) : (
                'Update canceled. You’re still using ' +
                offer?.installedVersion +
                '.'
              )}
            </p>
          )}
          {progress && (
            <ProgressBar
              label="Update download"
              value={
                step === 'checking' || step === 'installing'
                  ? 1
                  : progress.received
              }
              max={
                step === 'checking' || step === 'installing'
                  ? 1
                  : (progress.total ?? 0)
              }
            />
          )}
          <p>Accomplice will close and reopen. It backs up your data first.</p>
        </PopoverStatus>
      )}
      <PopoverFooter
        leading={
          release && (
            <Button variant="ghost" onClick={changelog}>
              {shellActions.fullChangelog.label}
              <Icon icon={shellActions.fullChangelog.icon} />
            </Button>
          )
        }
      >
        {progress ? (
          step !== 'installing' && (
            <Button disabled={step === 'canceling'} onClick={cancel}>
              {shellActions.cancelUpdate.label}
            </Button>
          )
        ) : (
          <>
            <Button variant="ghost" onClick={() => change(false)}>
              {shellActions.deferUpdate.label}
            </Button>
            {id !== undefined && (
              <Button variant="primary" onClick={() => void start(id)}>
                {
                  (failure
                    ? shellActions.retryUpdate
                    : shellActions.restartUpdate
                  ).label
                }
              </Button>
            )}
          </>
        )}
      </PopoverFooter>
    </Popover>
  );
}
