import {
  shortcutAction,
  shortcutIds,
  type ShortcutId,
  type ShortcutOverrides,
} from '@accomplice/contract';
import {
  Keys,
  ShortcutGroup,
  ShortcutRow,
  TextField,
  spokenKeys,
} from '@accomplice/ui';
import { useState, type Ref } from 'react';
import { fixedHint, hintFor, searchableKeys } from './hints.js';

const groups = ['Navigate', 'Item actions', 'App', 'Fixed controls'] as const;

export function ShortcutGroups({
  render,
  filter,
  heading,
}: {
  render: (id: ShortcutId) => React.ReactNode;
  filter?: (id: ShortcutId) => boolean;
  heading?: 'h2' | 'h3';
}) {
  return groups.map((group) => {
    const ids = shortcutIds.filter(
      (id) => shortcutAction(id).group === group && (!filter || filter(id)),
    );
    return ids.length > 0 ? (
      <ShortcutGroup key={group} title={group} {...(heading && { heading })}>
        {ids.map(render)}
      </ShortcutGroup>
    ) : null;
  });
}

export function bindingDetail(id: ShortcutId, changed = false) {
  const action = shortcutAction(id);
  return (
    [
      changed && 'Changed',
      action.reserved && 'Reserved',
      action.fixed && 'Fixed: ' + spokenKeys(fixedHint(id)),
      action.scope === 'planned' && !action.reserved && 'Coming later',
    ]
      .filter(Boolean)
      .join(' · ') || undefined
  );
}

export function Binding({
  value,
  id,
  descriptionId,
}: {
  value: ShortcutOverrides;
  id: ShortcutId;
  descriptionId?: string;
}) {
  const hint = hintFor(value, id);
  return hint.branches.length > 0 ? (
    <Keys hint={hint} id={descriptionId} />
  ) : (
    <span id={descriptionId}>Not assigned</span>
  );
}

export function ShortcutList({
  value,
  search,
}: {
  value: ShortcutOverrides;
  search: Ref<HTMLInputElement>;
}) {
  const [query, setQuery] = useState('');
  function matches(id: ShortcutId) {
    const action = shortcutAction(id);
    const text = [
      action.label,
      action.group,
      searchableKeys(hintFor(value, id)),
      bindingDetail(id),
    ].join(' ');
    return text.toLowerCase().includes(query.trim().toLowerCase());
  }
  return (
    <>
      <TextField
        layout="stacked"
        label="Search shortcuts"
        ref={search}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {shortcutIds.some(matches) ? (
        <ShortcutGroups
          filter={matches}
          heading="h3"
          render={(id) => (
            <ShortcutRow
              label={shortcutAction(id).label}
              detail={bindingDetail(id)}
              key={id}
            >
              <Binding value={value} id={id} />
            </ShortcutRow>
          )}
        />
      ) : (
        <p role="status">No matching shortcuts</p>
      )}
    </>
  );
}
