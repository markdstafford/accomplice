import {
  editableBinding,
  editableShortcutIds,
  overlaps,
  sameBinding,
  shortcutAction,
  shortcutBindingIssue,
  shortcutsPreference,
  type EditableShortcutId,
  type ShortcutBinding,
  type ShortcutOverrides,
} from '@accomplice/contract';

export type Edit =
  { id: EditableShortcutId; binding: ShortcutBinding } | { id: 'all' };
export type Conflict = { id: EditableShortcutId; lost: ShortcutBinding };
export type Proposal = {
  edit: Edit;
  conflicts: Conflict[];
  value: ShortcutOverrides;
};
export const reset = (id: EditableShortcutId): Edit => ({
  id,
  binding: shortcutAction(id).defaults,
});

export function propose(
  current: ShortcutOverrides,
  edit: Edit,
): Proposal | string {
  if (edit.id === 'all') return { edit, conflicts: [], value: {} };
  const issue = shortcutBindingIssue(edit.id, edit.binding);
  if (issue) return issue;
  const value = { ...current };
  const conflicts: Conflict[] = [];
  function set(id: EditableShortcutId, binding: ShortcutBinding) {
    if (sameBinding(binding, shortcutAction(id).defaults)) delete value[id];
    else value[id] = binding;
  }
  set(edit.id, edit.binding);
  for (const id of editableShortcutIds) {
    if (id === edit.id) continue;
    const branches = editableBinding(current, id);
    const loses = (branch: ShortcutBinding[number]) =>
      edit.binding.some((other) => overlaps(branch, other));
    const lost = branches.filter(loses);
    if (!lost.length) continue;
    conflicts.push({ id, lost });
    set(
      id,
      branches.filter((branch) => !loses(branch)),
    );
  }
  const parsed = shortcutsPreference.safeParse(value);
  return parsed.success
    ? { edit, conflicts, value: parsed.data }
    : 'These shortcuts can’t be saved together.';
}

export function sameConflicts(left: Conflict[], right: Conflict[]) {
  return (
    left.length === right.length &&
    left.every(
      (item, index) =>
        item.id === right[index]!.id &&
        sameBinding(item.lost, right[index]!.lost),
    )
  );
}
