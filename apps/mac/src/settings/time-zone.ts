import type { ConfigListResponse } from '@accomplice/contract';
import { State } from '../connection/state.js';
import type { Session } from '../live/use-live-view.js';

function validZone(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_/+-]*$/.test(value))
    return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Report just the first absent value or an observed change to this Mac's zone. */
export class TimeZoneReporter {
  #session: Session | undefined;
  #life: AbortController | undefined;
  #osZone: string;
  #configured: string | null | undefined;
  #revision = 0;
  #pending: { zone: string; identity: string; initial: boolean } | undefined;
  #writing = false;
  readonly #effective: State<string>;
  readonly state: Pick<State<string>, 'get' | 'subscribe'>;

  constructor(
    private readonly read = () =>
      Intl.DateTimeFormat().resolvedOptions().timeZone,
  ) {
    const zone = read();
    this.#osZone = validZone(zone) ? zone : 'UTC';
    this.#effective = new State(this.#osZone);
    this.state = {
      get: this.#effective.get,
      subscribe: this.#effective.subscribe,
    };
  }
  connect(session: Session | undefined) {
    if (session === this.#session) return;
    this.#life?.abort();
    this.#life = session ? new AbortController() : undefined;
    this.#session = session;
    this.#configured = undefined;
    this.#revision = 0;
    this.#writing = false;
    if (session) this.observe();
    else this.#publish();
  }
  accept(response?: ConfigListResponse) {
    if (!this.#session || response?.namespace !== 'ui') return;
    const records = response.records.filter(({ key }) => key === 'timeZone');
    const record = records[0];
    if (record) {
      // A malformed present record is not permission to initialize the zone.
      if (this.#pending?.initial) this.#pending = undefined;
      if (
        records.length !== 1 ||
        record.namespace !== 'ui' ||
        !validZone(record.value) ||
        !this.#commit(record.value, record.revision)
      )
        this.#configured ??= null;
    } else if (!this.#revision) {
      this.#configured = null;
      if (!this.#pending) this.#report(this.#osZone, true);
    }
    this.#write();
  }
  observe = () => {
    const zone = this.read();
    if (zone !== this.#osZone && validZone(zone)) {
      this.#osZone = zone;
      this.#report(zone);
    }
    this.#publish();
    this.#write();
  };
  #publish() {
    const effective = this.#configured ?? this.#osZone;
    if (effective !== this.#effective.get()) this.#effective.set(effective);
  }
  #commit(zone: string, revision: number) {
    if (
      !Number.isSafeInteger(revision) ||
      revision <= 0 ||
      revision < this.#revision ||
      (revision === this.#revision && zone !== this.#configured)
    )
      return false;
    this.#configured = zone;
    this.#revision = revision;
    this.#publish();
    return true;
  }
  #report(zone: string, initial = false) {
    this.#pending = { zone, identity: crypto.randomUUID(), initial };
  }
  #write() {
    const session = this.#session;
    const life = this.#life;
    const intent = this.#pending;
    if (
      !session ||
      !life ||
      !intent ||
      this.#configured === undefined ||
      this.#writing
    )
      return;
    if (intent.zone === this.#configured) {
      this.#pending = undefined;
      return;
    }
    this.#writing = true;
    void session.client
      .putConfig({
        params: { namespace: 'ui', key: 'timeZone' },
        body: { value: intent.zone },
        identity: intent.identity,
        signal: life.signal,
      })
      .then((saved) => {
        if (
          life === this.#life &&
          saved.namespace === 'ui' &&
          saved.key === 'timeZone' &&
          validZone(saved.value)
        ) {
          this.#commit(saved.value, saved.revision);
          if (this.#pending === intent) this.#pending = undefined;
        }
      })
      .catch(() => {
        // A later observation retries the same intent, never writes on an unread basis.
      })
      .finally(() => {
        if (life !== this.#life) return;
        this.#writing = false;
        if (this.#pending !== intent) this.#write();
      });
  }
}
