import {
  shortcutAction,
  shortcutBranches,
  type ShortcutBinding,
  type ShortcutId,
  type ShortcutOverrides,
  type ShortcutStroke,
} from '@accomplice/contract';
import { spokenKeys, type KeyHint } from '@accomplice/ui';

type BindingHint = Extract<KeyHint, { kind: 'binding' }>;

const glyph = {
  Control: '⌃',
  Shift: '⇧',
  Meta: '⌘',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: '⎋',
  Enter: '⏎',
};
const caps = ({ key, modifiers }: ShortcutStroke) => [
  ...modifiers.map((modifier) => glyph[modifier]),
  key.toUpperCase(),
];
export const bindingHint = (binding: ShortcutBinding): BindingHint => ({
  kind: 'binding',
  branches: binding.map((branch) => branch.map(caps)),
});
export const fixedHint = (id: ShortcutId): BindingHint => ({
  kind: 'binding',
  branches: (shortcutAction(id).fixed ?? []).map((key) => [[glyph[key]]]),
});
export const hintFor = (
  value: ShortcutOverrides,
  id: ShortcutId,
): BindingHint => ({
  kind: 'binding',
  branches: [
    ...shortcutBranches(value, id).map((branch) => branch.map(caps)),
    ...(shortcutAction(id).fixed ?? []).map((key) => [[glyph[key]]]),
  ],
});
export const hintText = (hint: BindingHint) =>
  hint.branches
    .map((branch) => branch.map((stroke) => stroke.join('')).join(' then '))
    .join(' or ');
export const searchableKeys = (hint: BindingHint) =>
  hintText(hint) + ' ' + spokenKeys(hint);

export function controlHint(value: ShortcutOverrides, id: ShortcutId) {
  const hint = hintFor(value, id);
  const immediate = shortcutBranches(value, id).flatMap(([stroke, next]) =>
    stroke && !next && /^[a-z0-9]$/.test(stroke.key)
      ? [[...stroke.modifiers, stroke.key.toUpperCase()].join('+')]
      : [],
  );
  return {
    ...(hint.branches.length > 0 && { hint }),
    ...(immediate.length && { shortcut: immediate.join(' ') }),
  };
}
