import {
  Button,
  Icon,
  Popover,
  PopoverBody,
  PopoverFooter,
  PopoverSection,
} from '@accomplice/ui';
import { useEffect, useRef, useState } from 'react';
import type {
  NativeClient,
  ReleaseState,
  UpdateFailure,
} from '../connection/native.js';
import { interactiveOverlay } from '../keyboard/dispatch.js';
import { shellActions } from './actions.js';

const openedKey = 'release-update-panel-v1';
const preparingLabel = 'Preparing update…';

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
  const [preparing, setPreparing] = useState(false);
  const working = useRef(false);
  const checkSoon = useRef<(() => void) | undefined>(undefined);
  const current = useRef(native);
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
      let soon = false;
      try {
        if (!stopped && !working.current) {
          const next = await native?.releaseUpdate?.();
          if (next && next.state !== 'busy' && !stopped && !working.current)
            setValue(next);
          soon =
            next?.state === 'preparing' ||
            next?.state === 'handedOff' ||
            next?.state === 'busy';
        } else soon = true;
      } catch {
        // Background errors do not obscure an existing verified offer.
      } finally {
        checking = false;
        schedule(soon ? 1500 : 30_000);
      }
    }
    const wake = (event: string) => {
      if (event === 'did-wake') void check();
    };
    const unlisten = native
      .listen('service-power', wake)
      .catch(() => undefined);
    const soon = () => schedule(1500);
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
    working.current = true;
    setPreparing(true);
    try {
      let next = await owner.releaseUpdate(id);
      if (next.state === 'busy') {
        // A background check owns the native flight. No install was started.
        next = await owner.releaseUpdate();
      }
      if (current.current === owner && next.state !== 'busy') setValue(next);
    } catch {
      // Lost IPC is not proof of an unchanged installation.
      if (current.current === owner) setValue({ state: 'handedOff' });
    } finally {
      working.current = false;
      setPreparing(false);
      checkSoon.current?.();
    }
  }

  return {
    value,
    preparing: preparing || value.state === 'preparing',
    start,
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
  const { value, preparing, start, changelog } = controller;
  const [open, setOpen] = useState(false);
  const shown = useRef<string | undefined>(undefined);
  const failure = !preparing && value.state === 'failed' ? value : undefined;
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
  if (
    !visible ||
    (!preparing && value.state !== 'available' && value.state !== 'failed')
  )
    return null;
  const offer = value.state === 'available' ? value : undefined;
  const id = offer?.id ?? (value.state === 'failed' ? value.id : undefined);
  const action = failure ? shellActions.updateFailed : shellActions.update;
  return (
    <Popover
      layout="scrolling"
      open={open}
      onOpenChange={setOpen}
      contentRef={content}
      title={
        failure
          ? 'Accomplice wasn’t updated'
          : offer
            ? 'Accomplice ' + offer.version + ' is available'
            : 'Accomplice update'
      }
      trigger={
        <Button
          variant="ghost"
          tone={failure ? 'danger' : 'accent'}
          busy={preparing}
        >
          {!preparing && <Icon icon={action.icon} />}
          {preparing ? preparingLabel : action.label}
        </Button>
      }
    >
      {preparing && <p role="status">{preparingLabel}</p>}
      {failure ? (
        <>
          <p>{explanation(failure)}</p>
          <p>
            Nothing was changed. You’re still using {failure.installedVersion}.
          </p>
        </>
      ) : (
        offer && (
          <>
            <PopoverBody label="Release notes">
              {offer.notes.map((note) => (
                <PopoverSection
                  key={note.version}
                  title={
                    offer.notes.length === 1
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
              {offer.missingHistory && (
                <p>Some earlier release notes aren’t included here.</p>
              )}
            </PopoverBody>
            <p>
              Accomplice will close and reopen. It saves a copy of your data
              first.
            </p>
          </>
        )
      )}
      <PopoverFooter
        leading={
          offer && (
            <Button variant="ghost" onClick={changelog}>
              {shellActions.fullChangelog.label}
              <Icon icon={shellActions.fullChangelog.icon} />
            </Button>
          )
        }
      >
        <Button variant="ghost" onClick={() => setOpen(false)}>
          {shellActions.deferUpdate.label}
        </Button>
        {id !== undefined && (
          <Button
            variant="primary"
            busy={preparing}
            onClick={() => void start(id)}
          >
            {
              (value.state === 'failed'
                ? shellActions.retryUpdate
                : shellActions.restartUpdate
              ).label
            }
          </Button>
        )}
      </PopoverFooter>
    </Popover>
  );
}
