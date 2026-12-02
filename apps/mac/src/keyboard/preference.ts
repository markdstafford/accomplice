import {
  sameShortcuts,
  shortcutsPreference,
  type ConfigListResponse,
  type ShortcutOverrides,
} from '@accomplice/contract';
import { ApiError, InvalidReplyError } from '@accomplice/sdk';
import { bounded } from '../connection/async.js';
import { State } from '../connection/state.js';
import type { Session } from '../live/use-live-view.js';
import type { AppearancePreference } from '../settings/preference.js';
import { propose, sameConflicts, type Proposal } from './proposal.js';

type Snapshot = { value: ShortcutOverrides; revision: number };
type Intent = {
  proposal: Proposal;
  identity: string;
  baseline: number;
  stage: 'writing' | 'checking' | 'uncertain' | 'failed';
};
type Status = {
  snapshot: Snapshot;
  available: boolean;
  intent?: Intent;
  saved?: { id: Proposal['edit']['id']; at: number };
  superseded?: boolean;
};
const initial = (): Status => ({
  snapshot: { value: {}, revision: 0 },
  available: false,
});

export class ShortcutPreference {
  readonly state = new State<Status>(initial());
  #session: Session | undefined;
  #life: AbortController | undefined;
  #after = 0;
  #reload: AbortController | undefined;

  constructor(
    private readonly config: Pick<
      AppearancePreference,
      'read' | 'readOrder' | 'latestRead' | 'acceptedRead'
    >,
    private readonly identity: () => string = () => crypto.randomUUID(),
  ) {}

  connect(session: Session | undefined, healthy: boolean) {
    if (session !== this.#session) {
      this.#life?.abort();
      this.#life = undefined;
      this.#session = session;
      this.#after = 0;
      this.state.set(initial());
    }
    if (session && healthy) this.#life ??= new AbortController();
    else if (this.#life) {
      this.#life.abort();
      this.#life = undefined;
      const { snapshot, intent } = this.state.get();
      this.state.set({
        snapshot,
        available: false,
        ...(intent && {
          intent: {
            ...intent,
            stage: intent.stage === 'failed' ? 'failed' : 'uncertain',
          },
        }),
      });
    }
  }

  accept = (serial: number, response: ConfigListResponse | undefined) => {
    if (!this.#life || serial <= this.#after) return;
    const current = this.state.get();
    const found = response?.records.filter(
      (record) => record.key === 'shortcuts',
    );
    const record = found?.[0];
    const parsed = shortcutsPreference.safeParse(record ? record.value : {});
    if (
      response?.namespace !== 'ui' ||
      !parsed.success ||
      (record &&
        (found!.length !== 1 ||
          record.namespace !== 'ui' ||
          !Number.isSafeInteger(record.revision) ||
          record.revision <= 0))
    ) {
      this.state.set({ ...current, available: false });
      return;
    }
    const revision = record?.revision ?? 0;
    if (revision < current.snapshot.revision) return;
    if (
      revision === current.snapshot.revision &&
      !sameShortcuts(parsed.data, current.snapshot.value)
    ) {
      this.state.set({ ...current, available: false });
      return;
    }
    const snapshot =
      revision === current.snapshot.revision
        ? current.snapshot
        : { value: parsed.data, revision };
    const intent = current.intent;
    if (
      intent &&
      (intent.stage === 'checking' || intent.stage === 'uncertain') &&
      revision > intent.baseline
    ) {
      this.#resolve(snapshot, intent);
    } else if (snapshot !== current.snapshot) {
      this.state.set({ snapshot, available: true, ...(intent && { intent }) });
    } else {
      this.state.set({ ...current, available: true });
    }
  };

  #resolve(snapshot: Snapshot, intent: Intent) {
    this.state.set({
      snapshot,
      available: true,
      ...(sameShortcuts(snapshot.value, intent.proposal.value)
        ? { saved: { id: intent.proposal.edit.id, at: Date.now() } }
        : { superseded: true }),
    });
  }

  reload = async () => {
    const life = this.#life;
    const session = this.#session;
    if (!life || !session || this.#reload === life) return;
    this.#reload = life;
    try {
      await this.config.read(session, life.signal);
    } catch {
      // The shared read reports the outage; the snapshot stays in use.
    } finally {
      if (this.#reload === life) this.#reload = undefined;
    }
  };

  save = (snapshot: Snapshot, proposal: Proposal) => {
    const current = this.state.get();
    if (
      snapshot !== current.snapshot ||
      !current.available ||
      (current.intent && current.intent.stage !== 'failed')
    )
      return false;
    const verified = propose(snapshot.value, proposal.edit);
    if (
      typeof verified === 'string' ||
      !sameConflicts(verified.conflicts, proposal.conflicts) ||
      !sameShortcuts(verified.value, proposal.value)
    )
      return false;
    if (sameShortcuts(snapshot.value, verified.value)) {
      if (current.intent?.stage === 'failed')
        this.state.set({ snapshot, available: true });
      return true;
    }
    void this.#write({
      proposal: verified,
      identity: this.identity(),
      baseline: snapshot.revision,
      stage: 'writing',
    });
    return true;
  };

  retry = () => {
    const { intent, snapshot, available } = this.state.get();
    if (!intent) return;
    if (intent.stage === 'uncertain') {
      if (this.#life) void this.#write({ ...intent, stage: 'writing' });
    } else if (available && intent.stage === 'failed') {
      const proposal = propose(snapshot.value, intent.proposal.edit);
      if (typeof proposal === 'string') return;
      if (!sameConflicts(proposal.conflicts, intent.proposal.conflicts))
        return proposal;
      this.save(snapshot, proposal);
    }
  };

  async #write(intent: Intent) {
    const life = this.#life;
    const session = this.#session;
    const parsed = shortcutsPreference.safeParse(intent.proposal.value);
    if (!life || !session || !parsed.success) return;
    const { snapshot, available } = this.state.get();
    this.#after = this.config.readOrder;
    this.state.set({ snapshot, available, intent });
    const current = (expected: Intent) =>
      this.#life === life && this.state.get().intent === expected;
    try {
      const record = await bounded(life.signal, 5000, (signal) =>
        session.client.putConfig({
          params: { namespace: 'ui', key: 'shortcuts' },
          body: { value: intent.proposal.value },
          identity: intent.identity,
          signal,
        }),
      );
      if (!current(intent)) return;
      const result = shortcutsPreference.safeParse(record.value);
      if (
        record.namespace !== 'ui' ||
        record.key !== 'shortcuts' ||
        !result.success ||
        !sameShortcuts(result.data, intent.proposal.value) ||
        !Number.isSafeInteger(record.revision) ||
        record.revision <= intent.baseline
      )
        throw new InvalidReplyError();
      const latest = this.state.get().snapshot;
      this.#after = this.config.readOrder;
      if (record.revision <= latest.revision) this.#resolve(latest, intent);
      else
        this.#resolve(
          { value: result.data, revision: record.revision },
          intent,
        );
    } catch (error) {
      if (!current(intent)) return;
      const status = this.state.get();
      const definite =
        error instanceof ApiError &&
        error.status < 500 &&
        error.code !== 'idempotency_in_progress';
      if (definite) {
        this.state.set({ ...status, intent: { ...intent, stage: 'failed' } });
        return;
      }
      if (status.available && status.snapshot.revision > intent.baseline) {
        this.#resolve(status.snapshot, intent);
        return;
      }
      const checking = { ...intent, stage: 'checking' } as const;
      this.state.set({ ...status, intent: checking });
      const pending = this.config.latestRead;
      const reuse = pending && pending.serial > this.#after;
      if (reuse) {
        try {
          await pending.promise;
        } catch {
          /* accept handles unavailable reads */
        }
      }
      if (
        current(checking) &&
        (!reuse || this.config.acceptedRead < pending.serial)
      ) {
        await this.reload();
      }
      if (current(checking))
        this.state.set({
          ...this.state.get(),
          intent: { ...checking, stage: 'uncertain' },
        });
    }
  }
}
