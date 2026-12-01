import {
  defaultMotionPreference,
  motionPreference,
  type ConfigListResponse,
  type MotionPreferenceValue,
  type MotionSpeed,
  type MotionStyle,
} from '@accomplice/contract';
import { ApiError, InvalidReplyError, TransportError } from '@accomplice/sdk';
import type { QueryClient } from '@tanstack/react-query';
import { bounded, Deadline } from '../connection/async.js';
import { State } from '../connection/state.js';
import type { Session } from '../live/use-live-view.js';

interface Saved {
  value: MotionPreferenceValue;
  format: 'object' | 'legacy' | 'absent';
  revision: number;
}
interface Intent {
  value: MotionPreferenceValue;
  identity: string;
  uncertain: boolean;
  field: 'style' | 'speed';
}
interface Appearance {
  value: MotionPreferenceValue;
  status: 'offline' | 'loading' | 'unavailable' | 'ready' | 'saving';
  issue?: 'save-failed' | 'unconfirmed';
}

const absent: Saved = {
  value: defaultMotionPreference,
  format: 'absent',
  revision: 0,
};

function resolve(value: unknown, revision: number): Saved {
  const parsed = motionPreference.safeParse(value);
  if (parsed.success) return { value: parsed.data, format: 'object', revision };
  switch (value) {
    case 'slide':
    case 'crossfade':
    case 'calm':
    case 'spring':
    case 'highlight-then-move':
      return {
        value: {
          ...defaultMotionPreference,
          style:
            value === 'spring' || value === 'highlight-then-move'
              ? 'slide'
              : value,
        },
        format: 'legacy',
        revision,
      };
    default:
      throw new InvalidReplyError();
  }
}

function matches(left: MotionPreferenceValue, right: MotionPreferenceValue) {
  return (
    left.style === right.style &&
    left.speeds.slide === right.speeds.slide &&
    left.speeds.lift === right.speeds.lift &&
    left.speeds.crossfade === right.speeds.crossfade
  );
}

function uncertain(error: unknown) {
  return (
    error instanceof TransportError ||
    error instanceof Deadline ||
    error instanceof InvalidReplyError ||
    (error instanceof ApiError &&
      (error.status >= 500 || error.code === 'idempotency_in_progress'))
  );
}

export class MotionPreference {
  readonly state = new State<Appearance>({
    value: defaultMotionPreference,
    status: 'offline',
  });
  readonly feedback = new State<
    { field: Intent['field']; saved?: number; uncertain?: boolean } | undefined
  >(undefined);
  #session: Session | undefined;
  #lifetime: AbortController | undefined;
  #read: AbortController | undefined;
  #intent: Intent | undefined;
  #writing = false;

  constructor(
    private readonly cache: QueryClient,
    private readonly identity = () => crypto.randomUUID(),
    private readonly readConfig?: (
      session: Session,
      signal: AbortSignal,
    ) => Promise<ConfigListResponse>,
  ) {}

  connect(session: Session | undefined, healthy: boolean) {
    if (session !== this.#session) {
      this.#cancel();
      if (this.#session)
        this.cache.removeQueries({
          queryKey: ['motion', this.#session.id],
          exact: true,
        });
      this.#session = session;
      this.#intent = undefined;
    }
    if (!session || !healthy) {
      this.#cancel();
      this.#show('offline');
    } else if (!this.#lifetime) {
      this.#lifetime = new AbortController();
      this.refresh();
    }
  }

  dispose() {
    this.connect(undefined, false);
  }

  #cancel() {
    if (this.#writing && this.#intent) this.#intent.uncertain = true;
    this.#lifetime?.abort();
    this.#lifetime = undefined;
    this.#read?.abort();
    this.#read = undefined;
    this.#writing = false;
  }

  #show(
    status: Appearance['status'],
    issue?: Appearance['issue'],
    confirmed?: Intent,
  ) {
    const value =
      status === 'saving' && this.#intent
        ? this.#intent.value
        : this.#confirmed().value;
    const field = (confirmed ?? this.#intent)?.field;
    this.feedback.set(
      field
        ? {
            field,
            ...(confirmed
              ? { saved: Date.now() }
              : { uncertain: this.#intent?.uncertain === true }),
          }
        : undefined,
    );
    this.state.set({ value, status, ...(issue && { issue }) });
  }

  #saveConfirmed(session: Session, saved: Saved) {
    this.cache.setQueryData(['motion', session.id], saved);
  }

  #confirmed(): Saved {
    const confirmed =
      this.#session &&
      this.cache.getQueryData<Saved>(['motion', this.#session.id]);
    return confirmed ?? absent;
  }

  refresh = () => {
    const lifetime = this.#lifetime;
    const session = this.#session;
    if (!lifetime || !session || this.#writing) return;
    this.#read?.abort();
    const read = new AbortController();
    this.#read = read;
    const current = () => this.#lifetime === lifetime && this.#read === read;
    const signal = AbortSignal.any([lifetime.signal, read.signal]);
    this.#show('loading');
    void (
      this.readConfig?.(session, signal) ??
      bounded(signal, 5_000, (signal) =>
        session.client.listConfig({ params: { namespace: 'ui' }, signal }),
      )
    )
      .then((response) => {
        if (!current()) return;
        const record = response.records.find(
          (record) => record.key === 'motion',
        );
        if (
          response.namespace !== 'ui' ||
          (record && record.namespace !== 'ui')
        )
          throw new InvalidReplyError();
        const saved = record ? resolve(record.value, record.revision) : absent;
        this.#saveConfirmed(session, saved);
        let confirmed: Intent | undefined;
        if (
          this.#intent?.uncertain &&
          saved.format === 'object' &&
          matches(this.#intent.value, saved.value)
        ) {
          confirmed = this.#intent;
          this.#intent = undefined;
        }
        this.#show(
          'ready',
          this.#intent &&
            (this.#intent.uncertain ? 'unconfirmed' : 'save-failed'),
          confirmed,
        );
      })
      .catch(() => {
        if (current()) this.#show('unavailable');
      })
      .finally(() => {
        if (this.#read === read) this.#read = undefined;
      });
  };

  discardFailedSave = () => {
    if (!this.#intent || this.#intent.uncertain || this.#writing) return;
    this.#intent = undefined;
    this.#show(this.state.get().status);
  };

  choose = (style: MotionStyle) => {
    this.#edit({ ...this.#confirmed().value, style }, 'style');
  };

  chooseSpeed = (speed: MotionSpeed) => {
    const { style, speeds } = this.#confirmed().value;
    if (style !== 'calm')
      this.#edit({ style, speeds: { ...speeds, [style]: speed } }, 'speed');
  };

  #edit(value: MotionPreferenceValue, field: Intent['field']) {
    if (this.state.get().status !== 'ready') return;
    const confirmed = this.#confirmed();
    if (confirmed.format !== 'legacy' && matches(confirmed.value, value)) {
      this.discardFailedSave();
      return;
    }
    this.#intent = {
      value,
      identity: this.identity(),
      uncertain: false,
      field,
    };
    this.retry();
  }

  retry = () => {
    const session = this.#session;
    const lifetime = this.#lifetime;
    const intent = this.#intent;
    if (
      !session ||
      !lifetime ||
      !intent ||
      this.#writing ||
      this.state.get().status !== 'ready'
    )
      return;
    this.#read?.abort();
    this.#read = undefined;
    this.#writing = true;
    this.#show('saving');
    const current = () =>
      this.#lifetime === lifetime && this.#intent === intent;
    void bounded(lifetime.signal, 5_000, (signal) =>
      session.client.putConfig({
        params: { namespace: 'ui', key: 'motion' },
        body: { value: intent.value },
        identity: intent.identity,
        signal,
      }),
    )
      .then((record) => {
        if (!current()) return;
        const parsed = motionPreference.safeParse(record.value);
        if (
          record.namespace !== 'ui' ||
          record.key !== 'motion' ||
          !parsed.success ||
          !matches(parsed.data, intent.value)
        )
          throw new InvalidReplyError();
        this.#saveConfirmed(session, {
          value: parsed.data,
          format: 'object',
          revision: record.revision,
        });
        this.#writing = false;
        this.#intent = undefined;
        this.#show('ready', undefined, intent);
      })
      .catch((error: unknown) => {
        if (!current()) return;
        this.#writing = false;
        if (error instanceof ApiError && error.code === 'unknown_namespace') {
          this.#show('unavailable');
        } else if (uncertain(error)) {
          intent.uncertain = true;
          this.refresh();
        } else {
          intent.uncertain = false;
          this.#show('ready', 'save-failed');
        }
      });
  };
}
