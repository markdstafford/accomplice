import { useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import {
  defaultPreviewDetails,
  type ViewPatch,
  type ViewPreset,
} from '@accomplice/contract';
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
  restoreFocusWithoutTooltip,
} from '@accomplice/ui';

type Panel = 'main' | 'properties' | 'pins' | 'sort' | 'filter' | 'group';
const labels: Record<Panel, string> = {
  main: 'View settings',
  properties: 'Properties',
  pins: 'Shown when open',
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
  const [drag, setDrag] = useState<number | 'divider'>();
  const moved = useRef<{ button: HTMLButtonElement; expected?: string } | null>(
    null,
  );
  const def = preset.definition;
  const order = def.pinnedPreviewProperties;
  const fold = def.previewFold ?? order.length;
  useLayoutEffect(() => {
    if (!moved.current) return;
    const { button, expected } = moved.current;
    const doc = button.ownerDocument;
    if (
      !open ||
      !button.isConnected ||
      (doc.activeElement !== doc.body && doc.activeElement !== button)
    ) {
      moved.current = null;
      return;
    }
    if (doc.activeElement === doc.body) restoreFocusWithoutTooltip(button);
    button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    // Either the receipt or the directory frame can arrive first. Reclaim
    // focus if moving the keyed row disconnected it, even before the receipt.
    if (!saving && (retry || expected === JSON.stringify([order, fold])))
      moved.current = null;
  }, [saving, open, order, fold, retry]);
  const label = (name: string) =>
    preset.catalog.find((p) => p.property === name)?.label ?? name;
  const propertyList = def.rowProperties;
  const writeProperties = (rowProperties: string[]) => save({ rowProperties });
  const filtered = search.trim() !== '';
  const writeOrder = (
    pinnedPreviewProperties: string[],
    previewFold = fold,
  ) => {
    if (saving) return;
    if (moved.current)
      moved.current.expected = JSON.stringify([
        pinnedPreviewProperties,
        previewFold,
      ]);
    save({ pinnedPreviewProperties, previewFold });
  };
  const defaults: readonly string[] = defaultPreviewDetails;
  const visible = (name: string) =>
    label(name).toLowerCase().includes(search.trim().toLowerCase());
  const reorderButtons = (
    name: string,
    i: number,
    length: number,
    move: (i: number, j: number) => void,
    preserveFocus = false,
  ) => (
    <>
      <Button
        variant="ghost"
        aria-label={`Move ${name} up`}
        disabled={!preserveFocus && i === 0}
        aria-disabled={preserveFocus && (saving || i === 0) ? true : undefined}
        onClick={({ currentTarget }) => {
          if (preserveFocus) moved.current = { button: currentTarget };
          move(i, i - 1);
        }}
      >
        ↑
      </Button>
      <Button
        variant="ghost"
        aria-label={`Move ${name} down`}
        disabled={!preserveFocus && i === length - 1}
        aria-disabled={
          preserveFocus && (saving || i === length - 1) ? true : undefined
        }
        onClick={({ currentTarget }) => {
          if (preserveFocus) moved.current = { button: currentTarget };
          move(i, i + 1);
        }}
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
      <ViewSettingsPanel
        busy={saving}
        lockWhileBusy={panel !== 'pins'}
        page={panel}
      >
        {panel !== 'main' && (
          <Button
            variant="ghost"
            disabled={panel === 'pins' && saving}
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
          <TextField
            label="Search properties"
            disabled={panel === 'pins' && saving}
            value={search}
            onChange={(event) => {
              setSearch(event.currentTarget.value);
              setDrag(undefined);
            }}
          />
        )}
        {panel === 'properties' && (
          <>
            <h3>Shown on rows</h3>
            {propertyList.map(
              (name, i) =>
                visible(name) && (
                  <ViewSettingRow
                    key={name}
                    label={label(name)}
                    onReorder={{
                      start: () => setDrag(i),
                      drop: () => {
                        if (typeof drag === 'number')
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
                      disabled={name === 'title'}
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
            <Button
              variant="ghost"
              onClick={() => {
                setPanel('pins');
                setSearch('');
                setDrag(undefined);
              }}
            >
              Shown when open ›
            </Button>
          </>
        )}
        {panel === 'pins' && (
          <>
            {!order.includes('title') && <p>Title (always shown at the top)</p>}
            {filtered && (
              <p>Clear search to move properties or the Details divider.</p>
            )}
            {[...order.slice(0, fold), null, ...order.slice(fold)].map(
              (name, position) => {
                if (name === null)
                  return filtered ? null : (
                    <ViewSettingRow
                      key="details-divider"
                      label="Details"
                      divider
                      onReorder={{
                        start: () => setDrag('divider'),
                        drop: () => {
                          if (typeof drag === 'number') {
                            const destination = drag < fold ? fold : fold - 1;
                            writeOrder(reorder(order, drag, destination));
                          }
                          setDrag(undefined);
                        },
                      }}
                    >
                      {reorderButtons(
                        'Details',
                        fold,
                        order.length + 1,
                        (_from, to) => writeOrder(order, to),
                        true,
                      )}
                    </ViewSettingRow>
                  );
                if (!visible(name)) return null;
                const i = position > fold ? position - 1 : position;
                return (
                  <ViewSettingRow
                    key={name}
                    label={
                      name === 'title'
                        ? 'Title (always shown at the top)'
                        : label(name)
                    }
                    onReorder={
                      filtered
                        ? undefined
                        : {
                            start: () => setDrag(i),
                            drop: () => {
                              if (drag === 'divider')
                                writeOrder(order, i < fold ? i : i + 1);
                              else if (typeof drag === 'number')
                                writeOrder(reorder(order, drag, i));
                              setDrag(undefined);
                            },
                          }
                    }
                  >
                    {!filtered &&
                      reorderButtons(
                        label(name),
                        i,
                        order.length,
                        (from, to) => writeOrder(reorder(order, from, to)),
                        true,
                      )}
                    {name !== 'title' && (
                      <Button
                        variant="ghost"
                        disabled={saving}
                        aria-label={
                          defaults.includes(name)
                            ? `Return ${label(name)} to default`
                            : `Remove ${label(name)}`
                        }
                        onClick={() =>
                          writeOrder(
                            order.filter((p) => p !== name),
                            i < fold ? fold - 1 : fold,
                          )
                        }
                      >
                        {defaults.includes(name)
                          ? 'Return to default'
                          : 'Remove'}
                      </Button>
                    )}
                  </ViewSettingRow>
                );
              },
            )}
            <h3>Included in Details by default</h3>
            {defaults
              .filter((name) => !order.includes(name) && visible(name))
              .map((name) => (
                <ViewSettingRow key={name} label={label(name)}>
                  <Button
                    variant="ghost"
                    disabled={saving || order.length >= 32}
                    aria-label={`Add ${label(name)} to order`}
                    onClick={() => writeOrder([...order, name])}
                  >
                    Add to order
                  </Button>
                </ViewSettingRow>
              ))}
            <ViewSettingRow label="Also asked">Automatic</ViewSettingRow>
            <h3>Available properties</h3>
            {preset.catalog
              .filter(
                ({ property }) =>
                  property !== 'title' &&
                  !order.includes(property) &&
                  !defaults.includes(property) &&
                  visible(property),
              )
              .map(({ property, label }) => (
                <ViewSettingRow key={property} label={label}>
                  <Button
                    variant="ghost"
                    disabled={saving || order.length >= 32}
                    aria-label={`Add ${label} to order`}
                    onClick={() => writeOrder([...order, property])}
                  >
                    Add to order
                  </Button>
                </ViewSettingRow>
              ))}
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
                    if (typeof drag === 'number')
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
        {retry && (
          <ActionFailure
            action="save view settings"
            retry={panel === 'pins' && saving ? undefined : retry}
          />
        )}
      </ViewSettingsPanel>
    </Popover>
  );
}
