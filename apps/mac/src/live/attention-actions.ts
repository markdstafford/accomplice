import type {
  AttentionActionResult,
  AttentionChoiceKind,
  ExtendedItemAttention,
  ItemRef,
  ViewRow,
} from '@accomplice/contract';
import { ApiError, InvalidReplyError, TransportError } from '@accomplice/sdk';
import { State } from '../connection/state.js';
import { itemKey } from './reducer.js';
import type { Session } from './use-live-view.js';

type Choice = AttentionChoiceKind;
export type ActiveChoice = ExtendedItemAttention['activeChoice'];
export type Via = 'keyboard' | 'preview' | 'row_menu';
export type Origin = { ref: ItemRef; occurrence?: string };
type Access = ReadonlyMap<string, number>;
export type AccessFence = ReadonlyMap<string, number | undefined>;

export function accessIsCurrent(fence: AccessFence, access: Access) {
  return [...fence].every(([key, position]) => access.get(key) === position);
}

type Target = { kind: 'clear' | 'undo'; undoneId: string };
type Operation =
  | { kind: 'apply'; choice: Choice; scopeVersion: string; replaces?: string }
  | Target;
type Affected = {
  ref: ItemRef;
  activeChoice: ActiveChoice;
  scopeVersion: string;
  checking: boolean;
};
type Result = { receiptId: string; items: readonly Affected[] };
export type ChoiceResult = Result &
  (
    | {
        kind: 'apply';
        choice: Choice;
        selection: Origin & { intent: 'advance' };
      }
    | {
        kind: 'clear';
        undoneId: string;
        selection: Origin & { intent: 'stay' };
      }
    | {
        kind: 'undo';
        undoneId: string;
        selection: Origin & { intent: 'return' };
      }
  );

type Surface = {
  current: () => boolean;
  accepted: (result: ChoiceResult, fence: AccessFence, replay: boolean) => void;
  failed: (error: unknown, fence: AccessFence, retry?: () => void) => void;
};
type Entry = {
  id: string;
  origin: Origin;
  fence: AccessFence;
  status: 'eligible' | 'dormant';
};
type Attempt = {
  operation: Operation;
  origin: Origin;
  via: Via;
  trigger: Choice | 'undo';
  identity: string;
  access: Access;
  fence: AccessFence;
};
const eligible = (entry: Entry) => entry.status === 'eligible';

/** One in-memory write lane and Undo stack per authorized service session. */
export class AttentionActions {
  readonly state = new State<{
    busy: boolean;
    eligible: readonly string[];
    retired: ReadonlySet<string>;
  }>({
    busy: false,
    eligible: [],
    retired: new Set(),
  });
  readonly #life = new AbortController();
  readonly #receipts = new Set<string>();
  readonly #retired = new Set<string>();
  readonly #history: Entry[] = [];
  readonly #unsubscribe: () => void;
  #pending: Attempt | undefined;
  readonly #uncertain = new Map<string, Attempt>();

  constructor(
    private readonly session: Session,
    private readonly access: State<Access>,
    readonly surfaceIsCurrent: (viewId: string, generation: number) => boolean,
    private readonly refresh: () => void,
  ) {
    this.#unsubscribe = access.subscribe(this.#purge);
  }

  dispose() {
    this.#life.abort();
    this.#unsubscribe();
    this.#pending = undefined;
    this.#uncertain.clear();
    this.#history.length = 0;
    this.#receipts.clear();
    this.#retired.clear();
    this.#publish();
  }

  #publish() {
    this.state.set({
      busy: !!this.#pending,
      eligible: this.#history.filter(eligible).map(({ id }) => id),
      retired: new Set(this.#retired),
    });
  }

  #purge = () => {
    const access = this.access.get();
    for (const entry of [...this.#history])
      if (!accessIsCurrent(entry.fence, access)) this.#retire(entry.id);
    for (const [key, attempt] of this.#uncertain)
      if (!accessIsCurrent(attempt.fence, access)) this.#uncertain.delete(key);
    this.#publish();
  };

  #retire(id: string) {
    const index = this.#history.findIndex((entry) => entry.id === id);
    if (index >= 0) {
      this.#history.splice(index, 1);
      this.#retired.add(id);
    }
  }

  pendingFor(key: string) {
    return this.#pending?.fence.has(key);
  }

  choose(
    origin: Origin,
    action: NonNullable<ViewRow['action']>,
    choice: Choice,
    via: Via,
    surface: Surface,
  ) {
    const operation: Operation =
      action.activeChoice?.kind === choice
        ? { kind: 'clear', undoneId: action.activeChoice.actionId }
        : {
            kind: 'apply',
            choice,
            scopeVersion: action.scopeVersion,
            ...(action.activeChoice
              ? { replaces: action.activeChoice.actionId }
              : {}),
          };
    this.#submit(origin, operation, choice, via, surface);
  }

  undo(id: string, via: Via, surface: Surface) {
    const entry = this.#history.find(
      (entry) => entry.id === id && eligible(entry),
    );
    if (entry)
      this.#submit(
        entry.origin,
        { kind: 'undo', undoneId: id },
        'undo',
        via,
        surface,
      );
  }

  #submit(
    origin: Origin,
    operation: Operation,
    trigger: Attempt['trigger'],
    via: Via,
    surface: Surface,
  ) {
    if (this.#pending || !surface.current()) return;
    const key = itemKey(origin.ref);
    const prior = this.#uncertain.get(key);
    if (prior) {
      // A committed-but-unanswered write may already have changed the pressed
      // state. An explicit Retry always means the original command, not a toggle.
      if (
        prior.trigger === trigger &&
        (operation.kind !== 'undo' ||
          (prior.operation.kind === 'undo' &&
            operation.undoneId === prior.operation.undoneId))
      ) {
        void this.#run(prior, surface, true);
        return;
      }
      this.#uncertain.delete(key);
    }
    const access = this.access.get();
    const fence = new Map<string, number | undefined>([[key, access.get(key)]]);
    if (operation.kind !== 'apply') {
      const entry = this.#history.find(({ id }) => id === operation.undoneId);
      if (entry)
        for (const [key, position] of entry.fence) fence.set(key, position);
    }
    void this.#run(
      {
        origin,
        operation,
        trigger,
        via,
        identity: crypto.randomUUID(),
        access,
        fence,
      },
      surface,
    );
  }

  async #run(attempt: Attempt, surface: Surface, replay = false) {
    const { operation, fence } = attempt;
    const signal = this.#life.signal;
    const current = () =>
      !signal.aborted && accessIsCurrent(fence, this.access.get());
    if (this.#pending || !surface.current() || !current()) return;
    if (
      operation.kind === 'undo' &&
      !this.state.get().eligible.includes(operation.undoneId)
    )
      return;
    this.#pending = attempt;
    this.#publish();
    try {
      let receipt: AttentionActionResult;
      try {
        receipt = await this.#send(attempt, signal);
      } catch (error: unknown) {
        if (current()) this.#reject(attempt, surface, error);
        return;
      }
      if (current()) this.#accept(attempt, surface, receipt, replay);
    } finally {
      if (this.#pending === attempt) {
        this.#pending = undefined;
        this.#publish();
      }
    }
  }

  #send({ origin, operation, identity, via }: Attempt, signal: AbortSignal) {
    const { client } = this.session;
    if (operation.kind === 'apply') {
      const request =
        operation.choice === 'done' ? client.markItemDone : client.muteItem;
      return request({
        params: { id: origin.ref.id },
        body: { scopeVersion: operation.scopeVersion, via },
        identity,
        signal,
      });
    }
    return client.undoAttentionChoice({
      params: { actionId: operation.undoneId },
      body: { via },
      identity,
      signal,
    });
  }

  #reject(attempt: Attempt, surface: Surface, error: unknown) {
    const { origin, operation, fence } = attempt;
    const key = itemKey(origin.ref);
    const code = error instanceof ApiError ? error.code : undefined;
    if (
      operation.kind !== 'apply' &&
      (code === 'not_found' || code === 'attention_undo_conflict')
    )
      this.#retire(operation.undoneId);
    const uncertain =
      error instanceof TransportError ||
      error instanceof InvalidReplyError ||
      code === 'idempotency_in_progress' ||
      (error instanceof ApiError && error.status >= 500);
    if (uncertain) this.#uncertain.set(key, attempt);
    else if (this.#uncertain.get(key) === attempt) this.#uncertain.delete(key);
    if (surface.current())
      surface.failed(
        error,
        fence,
        uncertain
          ? () => {
              if (this.#uncertain.get(key) === attempt)
                void this.#run(attempt, surface, true);
            }
          : undefined,
      );
    if (
      code === 'attention_scope_changed' ||
      code === 'attention_undo_conflict' ||
      code === 'not_found'
    )
      this.refresh();
  }

  #accept(
    attempt: Attempt,
    surface: Surface,
    receipt: AttentionActionResult,
    replay: boolean,
  ) {
    const { origin, operation, access, fence } = attempt;
    const key = itemKey(origin.ref);
    if (this.#uncertain.get(key) === attempt) this.#uncertain.delete(key);
    if (this.#receipts.has(receipt.actionId)) return;
    const items: Affected[] = receipt.items.map(
      ({ itemId, activeChoice, scopeVersion, checking }) => ({
        ref: { kind: 'conversation', id: itemId },
        activeChoice,
        scopeVersion,
        checking,
      }),
    );
    const affected = new Map(fence);
    for (const { ref } of items) {
      const key = itemKey(ref);
      affected.set(key, access.get(key));
    }
    if (!accessIsCurrent(affected, this.access.get())) {
      if (operation.kind !== 'apply') this.#retire(operation.undoneId);
      return;
    }
    this.#receipts.add(receipt.actionId);
    let result: ChoiceResult;
    if (operation.kind === 'apply') {
      const predecessor = this.#history.find(
        ({ id }) => id === operation.replaces,
      );
      if (predecessor && predecessor.status === 'eligible')
        predecessor.status = 'dormant';
      this.#history.unshift({
        id: receipt.actionId,
        origin,
        fence: affected,
        status: items.some(
          ({ activeChoice }) => activeChoice?.actionId === receipt.actionId,
        )
          ? 'eligible'
          : 'dormant',
      });
      result = {
        kind: 'apply',
        receiptId: receipt.actionId,
        items,
        choice: operation.choice,
        selection: { ...origin, intent: 'advance' },
      };
    } else {
      this.#retire(operation.undoneId);
      for (const { ref, activeChoice } of items) {
        const restored = this.#history.find(
          ({ id }) => id === activeChoice?.actionId,
        );
        if (restored) {
          restored.status = 'eligible';
          restored.fence = new Map([
            ...restored.fence,
            [itemKey(ref), access.get(itemKey(ref))],
          ]);
        }
      }
      const common = {
        receiptId: receipt.actionId,
        items,
        undoneId: operation.undoneId,
      };
      result =
        operation.kind === 'clear'
          ? {
              ...common,
              kind: 'clear',
              selection: { ...origin, intent: 'stay' },
            }
          : {
              ...common,
              kind: 'undo',
              selection: { ...origin, intent: 'return' },
            };
    }
    if (surface.current()) surface.accepted(result, affected, replay);
  }
}
