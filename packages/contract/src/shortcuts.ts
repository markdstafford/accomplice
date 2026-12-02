import { z } from 'zod';

const modifiers = ['Control', 'Shift', 'Meta'] as const;
const printable = /^[!-~]$/;
const letterOrDigit = /^[a-z0-9]$/;
const stroke = z
  .strictObject({
    key: z
      .string()
      .regex(printable)
      .refine((key) => key === key.toLowerCase()),
    modifiers: z.array(z.enum(modifiers)).max(modifiers.length),
  })
  .refine(({ key, modifiers: held }) =>
    held.every(
      (modifier, index) =>
        (!index ||
          modifiers.indexOf(held[index - 1]!) < modifiers.indexOf(modifier)) &&
        (modifier !== 'Shift' || letterOrDigit.test(key)),
    ),
  );
const branch = z.array(stroke).min(1).max(2);
const binding = z.array(branch).max(3);
export type ShortcutStroke = z.infer<typeof stroke>;
export type ShortcutBranch = z.infer<typeof branch>;
export type ShortcutBinding = z.infer<typeof binding>;

type FixedKey =
  'Escape' | 'Enter' | 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight';
type Action = {
  label: string;
  group: 'Navigate' | 'Item actions' | 'App' | 'Fixed controls';
  scope: 'list' | 'shell' | 'app' | 'planned' | 'local';
  defaults: ShortcutBinding;
  sequences?: true;
  fixed?: readonly FixedKey[];
  reserved?: true;
};

const single = (
  key: string,
  ...modifiers: ShortcutStroke['modifiers']
): ShortcutBinding => [[{ key, modifiers }]];
export const shortcutCatalog = {
  nextItem: {
    label: 'Next item',
    group: 'Navigate',
    scope: 'list',
    defaults: single('j'),
    sequences: true,
    fixed: ['ArrowDown'],
  },
  previousItem: {
    label: 'Previous item',
    group: 'Navigate',
    scope: 'list',
    defaults: single('k'),
    sequences: true,
    fixed: ['ArrowUp'],
  },
  toggleViews: {
    label: 'Toggle Views',
    group: 'Navigate',
    scope: 'shell',
    defaults: single('['),
    sequences: true,
  },
  togglePreview: {
    label: 'Toggle preview',
    group: 'Navigate',
    scope: 'shell',
    defaults: single(']'),
    sequences: true,
  },
  viewSettings: {
    label: 'View settings',
    group: 'Navigate',
    scope: 'planned',
    defaults: single('.'),
    sequences: true,
  },
  done: {
    label: 'Done',
    group: 'Item actions',
    scope: 'planned',
    defaults: single('e'),
  },
  mute: {
    label: 'Mute',
    group: 'Item actions',
    scope: 'planned',
    defaults: single('m'),
  },
  openInSource: {
    label: 'Open in source',
    group: 'Item actions',
    scope: 'planned',
    defaults: single('v'),
  },
  askAboutThis: {
    label: 'Ask about this',
    group: 'Item actions',
    scope: 'planned',
    defaults: single('a'),
  },
  triage: {
    label: 'Triage',
    group: 'Item actions',
    scope: 'planned',
    defaults: single('t'),
  },
  undo: {
    label: 'Undo',
    group: 'Item actions',
    scope: 'planned',
    defaults: single('z', 'Meta'),
  },
  snooze: {
    label: 'Snooze',
    group: 'Item actions',
    scope: 'planned',
    defaults: single('s'),
    reserved: true,
  },
  chat: {
    label: 'Chat',
    group: 'App',
    scope: 'planned',
    defaults: single('j', 'Meta'),
  },
  searchOrAsk: {
    label: 'Search or ask',
    group: 'App',
    scope: 'planned',
    defaults: single('k', 'Meta'),
  },
  settings: {
    label: 'Settings',
    group: 'App',
    scope: 'app',
    defaults: single(',', 'Meta'),
  },
  shortcuts: {
    label: 'Keyboard shortcuts',
    group: 'App',
    scope: 'app',
    defaults: single('?'),
  },
  dismiss: {
    label: 'Dismiss',
    group: 'Fixed controls',
    scope: 'local',
    defaults: [],
    fixed: ['Escape'],
  },
  activate: {
    label: 'Activate',
    group: 'Fixed controls',
    scope: 'local',
    defaults: [],
    fixed: ['Enter'],
  },
  moveOrResize: {
    label: 'Move or resize',
    group: 'Fixed controls',
    scope: 'local',
    defaults: [],
    fixed: ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'],
  },
} satisfies Record<string, Action>;

export type ShortcutId = keyof typeof shortcutCatalog;
export type EditableShortcutId = Exclude<
  ShortcutId,
  'snooze' | 'dismiss' | 'activate' | 'moveOrResize'
>;
export const shortcutIds = Object.keys(shortcutCatalog) as ShortcutId[];
export const shortcutAction = (id: ShortcutId): Action => shortcutCatalog[id];
export function isEditableShortcut(id: ShortcutId): id is EditableShortcutId {
  const action = shortcutAction(id);
  return !action.reserved && action.scope !== 'local';
}
export const editableShortcutIds = shortcutIds.filter(isEditableShortcut);
export type ShortcutOverrides = Partial<
  Record<EditableShortcutId, ShortcutBinding>
>;
export const editableBinding = (
  value: ShortcutOverrides,
  id: EditableShortcutId,
) => value[id] ?? shortcutAction(id).defaults;
export const shortcutBranches = (value: ShortcutOverrides, id: ShortcutId) =>
  isEditableShortcut(id)
    ? editableBinding(value, id)
    : shortcutAction(id).defaults;

export function sameStroke(left: ShortcutStroke, right: ShortcutStroke) {
  return (
    left.key === right.key && left.modifiers.join() === right.modifiers.join()
  );
}
export function overlaps(left: ShortcutBranch, right: ShortcutBranch) {
  return left
    .slice(0, right.length)
    .every((stroke, index) => sameStroke(stroke, right[index]!));
}
export function sameBinding(left: ShortcutBinding, right: ShortcutBinding) {
  return (
    left.length === right.length &&
    left.every(
      (branch, index) =>
        branch.length === right[index]!.length &&
        overlaps(branch, right[index]!),
    )
  );
}
export function sameShortcuts(
  left: ShortcutOverrides,
  right: ShortcutOverrides,
) {
  return editableShortcutIds.every((id) =>
    sameBinding(editableBinding(left, id), editableBinding(right, id)),
  );
}

// Cocoa Edit/menu and OS equivalents. Special keys (including Space and Tab)
// are excluded by the stroke grammar, irrespective of modifiers.
export function reservedStroke({ key, modifiers }: ShortcutStroke) {
  const held = modifiers.join('+');
  return (
    (!held && key === 's') ||
    (held === 'Meta' && 'acfhmnopqstvwxyz`.~?#$%^'.includes(key)) ||
    (held === 'Shift+Meta' && '3456dghqz'.includes(key)) ||
    (held === 'Control' && 'abdefhknoptuv'.includes(key)) ||
    (held === 'Control+Meta' && 'fq'.includes(key))
  );
}

export function shortcutBindingIssue(
  id: EditableShortcutId,
  value: ShortcutBinding,
) {
  if (!binding.safeParse(value).success)
    return 'Record a supported key for each step.';
  if (
    !shortcutAction(id).sequences &&
    value.some((branch) => branch.length > 1)
  )
    return 'Only navigation shortcuts can have a second step.';
  if (
    value.some((branch) =>
      branch.some(
        (stroke) =>
          reservedStroke(stroke) &&
          !(
            id === 'undo' &&
            branch.length === 1 &&
            sameStroke(stroke, { key: 'z', modifiers: ['Meta'] })
          ),
      ),
    )
  )
    return 'That key is reserved and can’t be reassigned.';
  if (
    value.some((branch, index) =>
      value.slice(0, index).some((other) => overlaps(branch, other)),
    )
  )
    return 'Alternatives can’t match or start with another complete alternative.';
  return undefined;
}

export const shortcutsPreference = z
  .partialRecord(z.enum(editableShortcutIds), binding)
  .superRefine((value, context) => {
    const seen: ShortcutBranch[] = [];
    for (const id of editableShortcutIds) {
      const branches = value[id] ?? shortcutAction(id).defaults;
      const issue = shortcutBindingIssue(id, branches);
      if (
        issue ||
        (value[id] !== undefined &&
          sameBinding(branches, shortcutAction(id).defaults)) ||
        branches.some((branch) => seen.some((other) => overlaps(branch, other)))
      ) {
        context.addIssue({
          code: 'custom',
          path: [id],
          message: issue ?? 'Noncanonical or overlapping shortcut.',
        });
      }
      seen.push(...branches);
    }
  });

export function normalizeShortcutEvent(event: {
  key: string;
  isComposing: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  getModifierState: (name: string) => boolean;
}): ShortcutStroke | string {
  if (event.altKey || event.getModifierState('AltGraph'))
    return 'Option combinations aren’t supported';
  if (event.isComposing || event.key.length !== 1 || !printable.test(event.key))
    return 'That key isn’t supported for shortcuts.';
  const key = event.key.toLowerCase();
  return {
    key,
    modifiers: [
      ...(event.ctrlKey ? ['Control' as const] : []),
      ...(event.shiftKey && letterOrDigit.test(key) ? ['Shift' as const] : []),
      ...(event.metaKey ? ['Meta' as const] : []),
    ],
  };
}
