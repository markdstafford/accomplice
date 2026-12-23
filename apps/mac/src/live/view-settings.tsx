import { useState, type ReactElement } from 'react';
import type { ViewPatch, ViewPreset } from '@accomplice/contract';
import {
  ActionFailure,
  Button,
  Popover,
  Select,
  Switch,
  TextField,
  ViewSettingLink,
  ViewSettingRow,
  ViewSettingsPanel,
} from '@accomplice/ui';

type Panel = 'main' | 'properties' | 'pins' | 'sort' | 'filter' | 'group';
const labels: Record<Panel, string> = {
  main: 'View settings',
  properties: 'Properties',
  pins: 'Pinned preview properties',
  sort: 'Sort',
  filter: 'Filter',
  group: 'Group',
};
const reorder = <T,>(values: readonly T[], i: number, j: number) => {
  if (i === j || i < 0 || j < 0 || i >= values.length || j >= values.length)
    return [...values];
  const next = [...values];
  next.splice(j, 0, next.splice(i, 1)[0]!);
  return next;
};

export function ViewSettings({
  preset,
  save,
  retry,
  saving,
  open,
  setOpen,
  trigger,
  boundary,
  returnFocus,
}: {
  preset: ViewPreset;
  save: (patch: ViewPatch) => void;
  retry: (() => void) | undefined;
  saving: boolean;
  open: boolean;
  setOpen: (value: boolean) => void;
  trigger: ReactElement;
  boundary: HTMLElement | null;
  returnFocus: () => void;
}) {
  const [panel, setPanel] = useState<Panel>('main');
  const [search, setSearch] = useState('');
  const [drag, setDrag] = useState<number>();
  const def = preset.definition;
  const label = (name: string) =>
    preset.catalog.find((p) => p.property === name)?.label ?? name;
  const propertyList =
    panel === 'pins' ? def.pinnedPreviewProperties : def.rowProperties;
  const writeProperties = (value: string[]) =>
    save(
      panel === 'pins'
        ? { pinnedPreviewProperties: value }
        : { rowProperties: value },
    );
  const visible = (name: string) =>
    label(name).toLowerCase().includes(search.trim().toLowerCase());
  const reorderButtons = (
    name: string,
    i: number,
    length: number,
    move: (i: number, j: number) => void,
  ) => (
    <>
      <Button
        variant="ghost"
        aria-label={`Move ${name} up`}
        disabled={i === 0}
        onClick={() => move(i, i - 1)}
      >
        ↑
      </Button>
      <Button
        variant="ghost"
        aria-label={`Move ${name} down`}
        disabled={i === length - 1}
        onClick={() => move(i, i + 1)}
      >
        ↓
      </Button>
    </>
  );
  const filter =
    preset.key === 'todo'
      ? 'Set by attention'
      : preset.key === 'catch-up'
        ? 'Watching with activity since opened'
        : 'All conversations';
  return (
    <Popover
      width="view-settings"
      title={labels[panel]}
      trigger={trigger}
      boundary={boundary}
      onCloseAutoFocus={(event) => {
        if (document.activeElement === document.body) {
          event.preventDefault();
          returnFocus();
        }
      }}
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) {
          setPanel('main');
          setSearch('');
        }
      }}
    >
      <ViewSettingsPanel busy={saving} page={panel}>
        {panel !== 'main' && (
          <Button
            variant="ghost"
            aria-label="Back to view settings"
            onClick={() => {
              setPanel(panel === 'pins' ? 'properties' : 'main');
              setSearch('');
            }}
          >
            ← Back
          </Button>
        )}
        {panel === 'main' && (
          <>
            <ViewSettingRow label="Name">{def.name}</ViewSettingRow>
            <ViewSettingLink
              kind="properties"
              label={labels.properties}
              onClick={() => setPanel('properties')}
            >
              {def.rowProperties.length} shown
            </ViewSettingLink>
            <ViewSettingLink
              kind="filter"
              label={labels.filter}
              onClick={() => setPanel('filter')}
            >
              {filter}
            </ViewSettingLink>
            <ViewSettingLink
              kind="sort"
              label={labels.sort}
              onClick={() => setPanel('sort')}
            >
              {def.sort.map((s) => label(s.property)).join(', ') || 'Default'}
            </ViewSettingLink>
            <ViewSettingLink
              kind="group"
              label={labels.group}
              onClick={() => setPanel('group')}
            >
              {def.group ? label(def.group) : 'None'}
            </ViewSettingLink>
            <Switch
              label="Pin to sidebar"
              checked={def.pinned}
              onCheckedChange={(pinned) => save({ pinned })}
            />
            {preset.key === 'todo' && (
              <p>To do is always shown in the sidebar.</p>
            )}
            <ViewSettingRow label="Built in">
              <Button variant="ghost" disabled>
                Delete view
              </Button>
            </ViewSettingRow>
          </>
        )}
        {(panel === 'properties' || panel === 'pins') && (
          <>
            <TextField
              label="Search properties"
              value={search}
              onChange={(event) => setSearch(event.currentTarget.value)}
            />
            <h3>{panel === 'pins' ? 'Pinned' : 'Shown on rows'}</h3>
            {propertyList.map(
              (name, i) =>
                visible(name) && (
                  <ViewSettingRow
                    key={name}
                    label={label(name)}
                    onReorder={{
                      start: () => setDrag(i),
                      drop: () => {
                        if (drag !== undefined)
                          writeProperties(reorder(propertyList, drag, i));
                        setDrag(undefined);
                      },
                    }}
                  >
                    {reorderButtons(
                      label(name),
                      i,
                      propertyList.length,
                      (i, j) => writeProperties(reorder(propertyList, i, j)),
                    )}
                    <Button
                      variant="ghost"
                      aria-label={`Hide ${label(name)}`}
                      disabled={panel === 'properties' && name === 'title'}
                      onClick={() =>
                        writeProperties(propertyList.filter((p) => p !== name))
                      }
                    >
                      Hide
                    </Button>
                  </ViewSettingRow>
                ),
            )}
            <h3>Hidden</h3>
            {preset.catalog
              .filter(
                (p) =>
                  !propertyList.includes(p.property) && visible(p.property),
              )
              .map((p) => (
                <ViewSettingRow key={p.property} label={p.label}>
                  <Button
                    variant="ghost"
                    aria-label={`Show ${p.label}`}
                    onClick={() =>
                      writeProperties([...propertyList, p.property])
                    }
                  >
                    Show
                  </Button>
                </ViewSettingRow>
              ))}
            {panel === 'properties' && (
              <Button
                variant="ghost"
                onClick={() => {
                  setPanel('pins');
                  setSearch('');
                }}
              >
                Pinned preview properties ›
              </Button>
            )}
          </>
        )}
        {panel === 'sort' && (
          <>
            {def.sort.map((sort, i) => (
              <ViewSettingRow
                key={sort.property}
                label={label(sort.property)}
                onReorder={{
                  start: () => setDrag(i),
                  drop: () => {
                    if (drag !== undefined)
                      save({ sort: reorder(def.sort, drag, i) });
                    setDrag(undefined);
                  },
                }}
              >
                <Select
                  label={`Direction for ${label(sort.property)}`}
                  value={sort.direction}
                  options={[
                    { value: 'asc', label: 'Ascending' },
                    { value: 'desc', label: 'Descending' },
                  ]}
                  onValueChange={(value) =>
                    save({
                      sort: def.sort.map((entry, n) =>
                        n === i
                          ? {
                              ...entry,
                              direction: value === 'desc' ? 'desc' : 'asc',
                            }
                          : entry,
                      ),
                    })
                  }
                />
                {reorderButtons(
                  label(sort.property),
                  i,
                  def.sort.length,
                  (i, j) => save({ sort: reorder(def.sort, i, j) }),
                )}
                <Button
                  variant="ghost"
                  aria-label={`Remove ${label(sort.property)} sort`}
                  onClick={() =>
                    save({ sort: def.sort.filter((_, n) => n !== i) })
                  }
                >
                  Remove
                </Button>
              </ViewSettingRow>
            ))}
            {preset.catalog.some(
              (p) =>
                p.sortable && !def.sort.some((s) => s.property === p.property),
            ) && (
              <Select
                label="Add sort property"
                placeholder="Add sort property"
                options={preset.catalog
                  .filter(
                    (p) =>
                      p.sortable &&
                      !def.sort.some((s) => s.property === p.property),
                  )
                  .map((p) => ({ label: p.label, value: p.property }))}
                onValueChange={(property) =>
                  save({ sort: [...def.sort, { property, direction: 'asc' }] })
                }
              />
            )}
          </>
        )}
        {panel === 'group' && (
          <>
            <Select
              label="Group by"
              value={def.group ?? 'none'}
              options={[
                { value: 'none', label: 'None' },
                ...preset.catalog
                  .filter(({ groupable }) => groupable)
                  .map(({ property, label }) => ({ value: property, label })),
              ]}
              onValueChange={(group) =>
                save({ group: group === 'none' ? null : group })
              }
            />
            <Switch
              label="Hide empty groups"
              checked={def.hideEmptyGroups ?? true}
              disabled={!def.group}
              onCheckedChange={(hideEmptyGroups) => save({ hideEmptyGroups })}
            />
          </>
        )}
        {panel === 'filter' && <p>{filter}</p>}
        {retry && <ActionFailure action="save view settings" retry={retry} />}
      </ViewSettingsPanel>
    </Popover>
  );
}
