import {
  defaultMotionStyle,
  motionStyle,
  type MotionStyle,
} from '@accomplice/contract';
import { ApiError, InvalidReplyError, TransportError } from '@accomplice/sdk';
import type { QueryClient } from '@tanstack/react-query';
import { bounded, Deadline } from '../connection/async.js';
import { State } from '../connection/state.js';
import type { Session } from '../live/use-live-view.js';

interface Saved {
  choice: MotionStyle;
  revision: number;
}
interface Intent {
  choice: MotionStyle;
  identity: string;
  uncertain: boolean;
}
interface Appearance {
  choice: MotionStyle;
  status: 'offline' | 'loading' | 'unavailable' | 'ready' | 'saving';
  issue?: 'save-failed' | 'unconfirmed';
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
    choice: defaultMotionStyle,
    status: 'offline',
  });
  #session: Session | undefined;
  #lifetime: AbortController | undefined;
  #read: AbortController | undefined;
  #intent: Intent | undefined;
  #writing = false;

  constructor(
    private readonly cache: QueryClient,
    private readonly identity = () => crypto.randomUUID(),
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

  #show(status: Appearance['status'], issue?: Appearance['issue']) {
    const choice =
      status === 'saving' && this.#intent
        ? this.#intent.choice
        : this.#confirmedChoice();
    this.state.set({ choice, status, ...(issue ? { issue } : {}) });
  }

  #saveConfirmed(session: Session, saved: Saved) {
    this.cache.setQueryData(['motion', session.id], saved);
  }

  #confirmedChoice() {
    const confirmed =
      this.#session &&
      this.cache.getQueryData<Saved>(['motion', this.#session.id]);
    return confirmed?.choice ?? defaultMotionStyle;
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
    void bounded(signal, 5_000, (signal) =>
      session.client.listConfig({ params: { namespace: 'ui' }, signal }),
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
        const saved = record
          ? {
              choice: motionStyle.parse(record.value),
              revision: record.revision,
            }
          : { choice: defaultMotionStyle, revision: 0 };
        this.#saveConfirmed(session, saved);
        if (this.#intent?.uncertain && this.#intent.choice === saved.choice)
          this.#intent = undefined;
        this.#show(
          'ready',
          this.#intent &&
            (this.#intent.uncertain ? 'unconfirmed' : 'save-failed'),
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

  choose = (choice: MotionStyle) => {
    if (this.state.get().status !== 'ready') return;
    if (choice === this.#confirmedChoice()) {
      this.discardFailedSave();
      return;
    }
    if (this.#intent?.choice !== choice)
      this.#intent = { choice, identity: this.identity(), uncertain: false };
    this.retry();
  };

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
        body: { value: intent.choice },
        identity: intent.identity,
        signal,
      }),
    )
      .then((record) => {
        if (!current()) return;
        if (
          record.namespace !== 'ui' ||
          record.key !== 'motion' ||
          record.value !== intent.choice
        )
          throw new InvalidReplyError();
        this.#saveConfirmed(session, {
          choice: intent.choice,
          revision: record.revision,
        });
        this.#writing = false;
        this.#intent = undefined;
        this.#show('ready');
      })
      .catch((error: unknown) => {
        if (!current()) return;
        this.#writing = false;
        if (error instanceof ApiError && error.code === 'unknown_namespace') {
          this.#show('unavailable');
        } else if (intent.uncertain || uncertain(error)) {
          intent.uncertain = true;
          this.refresh();
        } else {
          this.#show('ready', 'save-failed');
        }
      });
  };
}
