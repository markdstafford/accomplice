import {
  editableBinding,
  normalizeShortcutEvent,
  sameStroke,
  shortcutIds,
  type ShortcutOverrides,
  type ShortcutStroke,
} from '@accomplice/contract';

export type CommandId =
  | 'nextItem'
  | 'previousItem'
  | 'done'
  | 'mute'
  | 'openInSource'
  | 'askAboutThis'
  | 'undo'
  | 'triage'
  | 'viewSettings'
  | 'toggleViews'
  | 'togglePreview'
  | 'chat'
  | 'searchOrAsk'
  | 'settings'
  | 'shortcuts';
export type Command = {
  run: () => void;
  available: () => boolean;
  repeats?: true;
};
export type Commands = Partial<Record<CommandId, Command>>;

export function interactiveOverlay(except?: HTMLElement | null) {
  const selector =
    '[data-state="open"][role="dialog"]:not([data-preview]), [data-state="open"][role="menu"], [data-state="open"][role="listbox"]';
  return except
    ? Array.from(document.querySelectorAll(selector)).some(
        (el) => el !== except,
      )
    : document.querySelector(selector) !== null;
}

const editableTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    !!target.closest(
      'input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])',
    ));

type Candidate = { id: CommandId; next: ShortcutStroke };
const isCommand = (id: string, commands: Commands): id is CommandId =>
  Object.hasOwn(commands, id);

export class ShortcutDispatch {
  #prefix: { until: number; candidates: Candidate[] } | undefined;

  get pending() {
    if (this.#prefix && this.clock() >= this.#prefix.until) this.clear();
    return this.#prefix !== undefined;
  }

  constructor(private readonly clock = () => performance.now()) {}

  clear = () => {
    this.#prefix = undefined;
  };

  invoke = (commands: Commands, id: CommandId) => {
    if (id === 'undo' && editableTarget(document.activeElement)) return;
    if (!interactiveOverlay() && commands[id]?.available()) commands[id]?.run();
  };

  keydown(event: KeyboardEvent, value: ShortcutOverrides, commands: Commands) {
    if (
      event.defaultPrevented ||
      document.hidden ||
      !document.hasFocus() ||
      editableTarget(event.target) ||
      interactiveOverlay()
    ) {
      this.clear();
      return;
    }
    const stroke = normalizeShortcutEvent(event);
    if (typeof stroke === 'string') {
      // A held modifier used to form the next stroke is not a mismatch.
      if (
        event.isComposing ||
        event.altKey ||
        event.getModifierState('AltGraph') ||
        !['Control', 'Shift', 'Meta'].includes(event.key)
      )
        this.clear();
      return;
    }
    const prefix = this.pending ? this.#prefix : undefined;
    if (prefix && !event.repeat) {
      this.clear();
      const candidate = prefix.candidates.find(
        ({ next, id }) => sameStroke(next, stroke) && commands[id]?.available(),
      );
      if (candidate) {
        event.preventDefault();
        commands[candidate.id]?.run();
        return;
      }
    }
    const candidates: Candidate[] = [];
    for (const id of shortcutIds) {
      if (!isCommand(id, commands)) continue;
      const command = commands[id];
      if (!command?.available()) continue;
      for (const [first, next] of editableBinding(value, id)) {
        if (!first || !sameStroke(first, stroke)) continue;
        if (next) {
          if (!event.repeat) candidates.push({ id, next });
        } else if (command.repeats || !event.repeat) {
          this.clear();
          event.preventDefault();
          command.run();
          return;
        }
      }
    }
    if (candidates.length) {
      event.preventDefault();
      this.#prefix = { until: this.clock() + 750, candidates };
    }
  }
}
