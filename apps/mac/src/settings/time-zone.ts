import type { ConfigListResponse } from '@accomplice/contract';
import type { Session } from '../live/use-live-view.js';

/** Report just the first absent value or an observed change to this Mac's zone. */
export class TimeZoneReporter {
  #session: Session | undefined;
  #osZone: string;
  #configured: string | null | undefined;
  #pending: { zone: string; identity: string; initial: boolean } | undefined;
  #writing = false;

  constructor(
    private readonly read = () =>
      Intl.DateTimeFormat().resolvedOptions().timeZone,
  ) {
    this.#osZone = read();
  }
  connect(session: Session | undefined) {
    if (session === this.#session) return;
    this.#session = session;
    this.#configured = undefined;
    if (session) this.observe();
  }
  accept(response?: ConfigListResponse) {
    if (!this.#session || response?.namespace !== 'ui') return;
    const value = response.records.find(({ key }) => key === 'timeZone')?.value;
    this.#configured = typeof value === 'string' ? value : null;
    if (typeof value === 'string' && this.#pending?.initial)
      this.#pending = undefined;
    if (value === undefined && !this.#pending) this.#report(this.#osZone, true);
    this.#write();
  }
  observe = () => {
    const zone = this.read();
    if (zone && zone !== this.#osZone) {
      this.#osZone = zone;
      this.#report(zone);
    }
    this.#write();
  };
  #report(zone: string, initial = false) {
    if (zone) this.#pending = { zone, identity: crypto.randomUUID(), initial };
  }
  #write() {
    const session = this.#session;
    const intent = this.#pending;
    if (!session || !intent || this.#configured === undefined || this.#writing)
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
      })
      .then((saved) => {
        if (session !== this.#session) return;
        if (typeof saved.value === 'string') this.#configured = saved.value;
        if (this.#pending === intent) this.#pending = undefined;
      })
      .catch(() => {
        // A later observation retries the same intent, never writes on an unread basis.
      })
      .finally(() => {
        this.#writing = false;
        if (this.#pending !== intent) this.#write();
      });
  }
}
