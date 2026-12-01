import {
  appearanceDefaults,
  appearanceKeys,
  appearanceSchemas,
  type AppearanceKey,
  type AppearanceValues,
  type ConfigListResponse,
} from '@accomplice/contract';
import { ApiError, InvalidReplyError } from '@accomplice/sdk';
import { bounded } from '../connection/async.js';
import { State } from '../connection/state.js';
import type { Session } from '../live/use-live-view.js';

type Value = AppearanceValues[AppearanceKey];
type Intent = {
  value: Value;
  identity: string;
  baseline: number;
  stage: 'writing' | 'checking' | 'uncertain' | 'failed';
};
type Field = {
  value: Value;
  revision: number;
  available: boolean;
  intent?: Intent;
  saved?: number;
};
type Fields = Record<AppearanceKey, Field>;

function defaults() {
  return Object.fromEntries(
    appearanceKeys.map((key) => [
      key,
      { value: appearanceDefaults[key], revision: 0, available: false },
    ]),
  ) as Fields;
}

export class AppearancePreference {
  readonly state = new State<Fields>(defaults());
  #session: Session | undefined;
  #life: AbortController | undefined;
  #serial = 0;
  #accepted = 0;
  #latest: { serial: number; promise: Promise<ConfigListResponse> } | undefined;
  #after: Partial<Record<AppearanceKey, number>> = {};

  constructor(
    private readonly identity = () => crypto.randomUUID(),
    private readonly acceptShortcuts?: (
      serial: number,
      response?: ConfigListResponse,
    ) => void,
  ) {}

  get readOrder() {
    return this.#serial;
  }
  get acceptedRead() {
    return this.#accepted;
  }
  get latestRead() {
    return this.#latest;
  }

  connect(session: Session | undefined, healthy: boolean) {
    if (session !== this.#session) {
      this.#life?.abort();
      this.#life = undefined;
      this.#session = session;
      this.#latest = undefined;
      this.#after = {};
      this.state.set(defaults());
    }
    if (session && healthy) {
      this.#life ??= new AbortController();
    } else if (this.#life) {
      this.#life.abort();
      this.#life = undefined;
      this.#latest = undefined;
      const fields = { ...this.state.get() };
      for (const key of appearanceKeys) {
        const { value, revision, intent } = fields[key];
        fields[key] = {
          value,
          revision,
          available: false,
          ...(intent && {
            intent: {
              ...intent,
              stage: intent.stage === 'failed' ? 'failed' : 'uncertain',
            },
          }),
        };
      }
      this.state.set(fields);
    }
  }

  // Motion schedules its existing reads. Both consumers validate their own keys.
  read = (session: Session, signal: AbortSignal) => {
    const serial = ++this.#serial;
    const life = this.#life;
    const current = () =>
      !!life &&
      !life.signal.aborted &&
      this.#life === life &&
      this.#session === session &&
      !signal.aborted &&
      serial >= this.#accepted;
    const promise = bounded(signal, 5000, (signal) =>
      session.client.listConfig({ params: { namespace: 'ui' }, signal }),
    )
      .then(
        (response) => {
          if (current()) this.#accept(serial, response);
          return response;
        },
        (error: unknown) => {
          if (current()) this.#accept(serial);
          throw error;
        },
      )
      .finally(() => {
        if (this.#latest?.serial === serial) this.#latest = undefined;
      });
    this.#latest = { serial, promise };
    return promise;
  };

  #accept(serial: number, response?: ConfigListResponse) {
    this.#accepted = serial;
    this.acceptShortcuts?.(serial, response);
    const fields = { ...this.state.get() };
    for (const key of appearanceKeys) {
      const field = fields[key];
      if (
        serial <= (this.#after[key] ?? 0) ||
        field.intent?.stage === 'writing'
      )
        continue;
      const records = response?.records.filter((record) => record.key === key);
      const record = records?.[0];
      const parsed = appearanceSchemas[key].safeParse(record?.value);
      if (
        response?.namespace !== 'ui' ||
        (record &&
          (records!.length !== 1 ||
            record.namespace !== 'ui' ||
            !parsed.success ||
            !Number.isSafeInteger(record.revision) ||
            record.revision <= 0))
      ) {
        fields[key] = { ...field, available: false };
        continue;
      }
      const revision = record?.revision ?? 0;
      const value = parsed.success ? parsed.data : appearanceDefaults[key];
      if (
        revision < field.revision ||
        (revision === field.revision && value !== field.value)
      )
        continue;
      const intent = field.intent;
      if (
        (intent?.stage === 'checking' || intent?.stage === 'uncertain') &&
        value === intent.value &&
        revision > intent.baseline
      ) {
        fields[key] = { value, revision, available: true, saved: Date.now() };
      } else {
        fields[key] = { ...field, value, revision, available: true };
      }
    }
    this.state.set(fields);
  }

  #set(key: AppearanceKey, field: Field) {
    this.state.set({ ...this.state.get(), [key]: field });
  }

  choose = (key: AppearanceKey, option: string) => {
    const field = this.state.get()[key];
    const parsed = appearanceSchemas[key].safeParse(option);
    if (
      !parsed.success ||
      !field.available ||
      (field.intent && field.intent.stage !== 'failed') ||
      option === field.value
    )
      return;
    void this.#write(key, {
      value: parsed.data,
      identity: this.identity(),
      baseline: field.revision,
      stage: 'writing',
    });
  };

  retry = (key: AppearanceKey) => {
    const { intent, available } = this.state.get()[key];
    if (
      intent &&
      available &&
      (intent.stage === 'uncertain' || intent.stage === 'failed')
    )
      void this.#write(key, { ...intent, stage: 'writing' });
  };

  async #write(key: AppearanceKey, intent: Intent) {
    const session = this.#session;
    const life = this.#life;
    if (!session || !life) return;
    const field = this.state.get()[key];
    this.#after[key] = this.#serial;
    const { value, revision, available } = field;
    this.#set(key, { value, revision, available, intent });
    const current = () =>
      this.#life === life && this.state.get()[key].intent === intent;
    try {
      const record = await bounded(life.signal, 5000, (signal) =>
        session.client.putConfig({
          params: { namespace: 'ui', key },
          body: { value: intent.value },
          identity: intent.identity,
          signal,
        }),
      );
      if (!current()) return;
      if (
        record.namespace !== 'ui' ||
        record.key !== key ||
        record.value !== intent.value ||
        !Number.isSafeInteger(record.revision) ||
        record.revision <= intent.baseline ||
        record.revision < revision ||
        (record.revision === revision && record.value !== value)
      )
        throw new InvalidReplyError();
      this.#after[key] = this.#serial;
      this.#set(key, {
        value: intent.value,
        revision: record.revision,
        available: true,
        saved: Date.now(),
      });
    } catch (error) {
      if (!current()) return;
      const definite =
        error instanceof ApiError &&
        error.status < 500 &&
        error.code !== 'idempotency_in_progress';
      if (definite) {
        this.#set(key, {
          value,
          revision,
          available,
          intent: { ...intent, stage: 'failed' },
        });
      } else {
        const checking = { ...intent, stage: 'checking' } as const;
        this.#set(key, { value, revision, available, intent: checking });
        const stillChecking = () =>
          this.#life === life && this.state.get()[key].intent === checking;
        const inFlight = this.#latest;
        const canReuse = inFlight && inFlight.serial > (this.#after[key] ?? 0);
        if (canReuse) {
          try {
            await inFlight.promise;
          } catch {
            /* use accepted results, if any */
          }
        }
        if (
          stillChecking() &&
          (!canReuse || this.#accepted < inFlight.serial)
        ) {
          try {
            await this.read(session, life.signal);
          } catch {
            /* no confirmed result */
          }
        }
        if (stillChecking())
          this.#set(key, {
            ...this.state.get()[key],
            intent: { ...intent, stage: 'uncertain' },
          });
      }
    }
  }
}
