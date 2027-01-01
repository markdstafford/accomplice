import { Ellipsis, Pin, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Badge,
  AnchoredInspector,
  Banner,
  Button,
  Card,
  Checkbox,
  Chip,
  ContextMenu,
  ConversationTimeline,
  Dialog,
  FieldNote,
  IconButton,
  Keys,
  Menu,
  NavItem,
  Panel,
  HoverPopover,
  Icon,
  Popover,
  PopoverBody,
  PopoverFooter,
  PopoverSection,
  PopoverStatus,
  ProgressBar,
  Spinner,
  shellIcons,
  type HoverPopoverMode,
  RadioGroup,
  Row,
  SectionLabel,
  SecretField,
  ShortcutGroup,
  ShortcutRow,
  SegmentedControl,
  Select,
  SelectValue,
  Skeleton,
  StatePane,
  Switch,
  Tag,
  TextField,
  TimelineAvatar,
  Tooltip,
  UndoMarker,
} from '../index.ts';
import type { KeyHint, Tone } from '../index.ts';
import { LiveViewSpecimen, ShellSpecimen } from './shell-specimen.tsx';

const variants = ['primary', 'secondary', 'ghost', 'danger'] as const;
const actionStates = [
  'default',
  'hover',
  'focus',
  'press',
  'disabled',
  'busy',
] as const;
const fieldStates = [
  'default',
  'focus',
  'filled',
  'placeholder',
  'disabled',
  'invalid',
  'help',
] as const;
const choiceStates = [
  'off',
  'on',
  'focus',
  'selected-focus',
  'disabled',
] as const;
const tones = ['ok', 'warn', 'danger', 'accent', 'plain'] as const;
const key = { kind: 'key', keys: ['E'] } satisfies KeyHint;
const combination = { kind: 'combination', keys: ['⌘', 'K'] } satisfies KeyHint;
const sequence = { kind: 'sequence', keys: ['G', 'J'] } satisfies KeyHint;
const alternatives = {
  kind: 'alternatives',
  keys: ['J', '↓'],
} satisfies KeyHint;
const mixed = {
  kind: 'binding',
  branches: [[['⌘', 'G'], ['J']], [['↓']]],
} satisfies KeyHint;
const choices = [
  { label: 'Birch', value: 'birch', hint: key },
  { label: 'Cedar', value: 'cedar', hint: combination },
  { label: 'Juniper', value: 'juniper', disabled: true, hint: sequence },
];
const labelForAction: Record<(typeof actionStates)[number], string> = {
  default: 'Default',
  hover: 'Hover with pointer',
  focus: 'Focus with Tab',
  press: 'Hold pointer to press',
  disabled: 'Disabled',
  busy: 'Busy',
};

function Specimen({
  id,
  label,
  children,
  fill = false,
}: {
  id: string;
  label: string;
  children: ReactNode;
  fill?: boolean;
}) {
  return (
    <div
      className={fill ? 'ui-lab-specimen ui-lab-fill' : 'ui-lab-specimen'}
      data-specimen={id}
    >
      <p className="ui-lab-specimen-label">{label}</p>
      {children}
    </div>
  );
}

function Actions() {
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const act = () => setCount((n) => n + 1);
  return (
    <>
      <SectionLabel>Buttons and icon buttons</SectionLabel>
      <div className="ui-lab-action-grid">
        {variants.flatMap((variant) =>
          actionStates.map((state) => {
            const props = {
              variant,
              busy: state === 'busy',
              disabled: state === 'disabled',
              onClick: act,
            };
            return (
              <Specimen
                key={`${variant}-${state}`}
                id={`button-${variant}-${state}`}
                label={`${variant} · ${variant === 'primary' && state === 'disabled' ? 'Disabled · neutral' : labelForAction[state]}`}
              >
                <Button {...props}>Run sample</Button>
              </Specimen>
            );
          }),
        )}
      </div>
      <div className="ui-lab-action-grid">
        {variants.flatMap((variant) =>
          actionStates.map((state) => {
            const props = {
              variant,
              busy: state === 'busy',
              disabled: state === 'disabled',
              onClick: act,
            };
            return (
              <Specimen
                key={`${variant}-${state}`}
                id={`icon-${variant}-${state}`}
                label={`${variant} icon · ${variant === 'primary' && state === 'disabled' ? 'Disabled · neutral' : labelForAction[state]}`}
              >
                <IconButton
                  {...props}
                  label={`Add sample, ${variant} ${state}`}
                  icon={Plus}
                  hint={key}
                />
              </Specimen>
            );
          }),
        )}
      </div>
      <div className="ui-lab-action-grid">
        <IconToggle state="off" />
        <IconToggle state="pressed" />
        <IconToggle state="pressed-focus" />
        <IconToggle state="disabled-pressed" />
      </div>
      <Specimen
        id="button-become-busy"
        label="Activate to become busy without losing focus"
      >
        <Button variant="primary" busy={busy} onClick={() => setBusy(true)}>
          Begin sample
        </Button>
        <Button onClick={() => setBusy(false)}>Reset sample</Button>
      </Specimen>
      <p role="status" className="ui-lab-muted" data-activations>
        Sample activations: {count}
      </p>
    </>
  );
}

function IconToggle({
  state,
}: {
  state: 'off' | 'pressed' | 'pressed-focus' | 'disabled-pressed';
}) {
  const [pressed, setPressed] = useState(state !== 'off');
  return (
    <Specimen
      id={`icon-toggle-${state}`}
      label={`Icon toggle · ${state === 'pressed-focus' ? 'pressed, focus with Tab' : state}`}
    >
      <IconButton
        icon={Pin}
        label={`Pin sample, ${state}`}
        pressed={pressed}
        disabled={state === 'disabled-pressed'}
        onPressedChange={setPressed}
      />
    </Specimen>
  );
}

function seedDemoSecret(input: HTMLInputElement | null) {
  if (input) input.value = 'demo-sentinel';
}

function Fields() {
  return (
    <>
      <SectionLabel>Fields and form rows</SectionLabel>
      {(['text', 'secret'] as const).flatMap((kind) =>
        fieldStates.map((state) => {
          const Field = kind === 'text' ? TextField : SecretField;
          return (
            <Specimen
              key={`${kind}-${state}`}
              id={`${kind}-${state}`}
              label={`${kind} field · ${state === 'focus' ? 'focus with Tab' : state}`}
            >
              <Field
                label={kind === 'text' ? 'Project name' : 'Access phrase'}
                defaultValue={
                  state === 'filled' && kind === 'text'
                    ? 'Night garden'
                    : undefined
                }
                ref={
                  state === 'filled' && kind === 'secret'
                    ? seedDemoSecret
                    : null
                }
                disabled={state === 'disabled'}
                placeholder={
                  state === 'placeholder' ? 'Example only' : undefined
                }
                error={
                  state === 'invalid' ? 'This field is required.' : undefined
                }
                help={
                  state === 'help'
                    ? 'Use an invented value for this demo.'
                    : undefined
                }
                autoComplete="off"
              />
            </Specimen>
          );
        }),
      )}
      {(['base', 'help', 'error', 'saved'] as const).map((state) => (
        <FormExample key={state} state={state} />
      ))}
    </>
  );
}

function FormExample({
  state,
}: {
  state: 'base' | 'help' | 'error' | 'saved';
}) {
  const [saved, setSaved] = useState(state === 'saved');
  return (
    <Specimen id={`form-${state}`} label={`Form row · ${state}`}>
      <TextField
        label="Display name"
        defaultValue={state === 'error' ? '' : 'Summer garden'}
        help={state === 'help' ? 'Shown only in this demo.' : undefined}
        error={state === 'error' ? 'Enter a display name.' : undefined}
        saved={saved}
        onBlur={state === 'saved' ? () => setSaved(true) : undefined}
        onChange={state === 'saved' ? () => setSaved(false) : undefined}
      />
    </Specimen>
  );
}

function ChoiceDemo({
  kind,
  state,
}: {
  kind: string;
  state: (typeof choiceStates)[number];
}) {
  const selected =
    state === 'on' || state === 'selected-focus' || state === 'disabled';
  const [checked, setChecked] = useState(selected);
  const [value, setValue] = useState(selected ? 'cedar' : 'birch');
  const disabled = state === 'disabled';
  const label = `${kind} ${state}`;
  const Group = kind === 'radio' ? RadioGroup : SegmentedControl;
  const Binary = kind === 'switch' ? Switch : Checkbox;
  const group = kind === 'radio' || kind === 'segment';
  return (
    <Specimen
      id={`${kind}-${state}`}
      label={`${kind} · ${state === 'selected-focus' ? 'selected, focus with Tab' : state === 'focus' ? 'focus with Tab' : state}`}
    >
      {group ? (
        <Group
          label={label}
          value={value}
          options={choices}
          onValueChange={setValue}
          disabled={disabled}
        />
      ) : (
        <Binary
          label={label}
          checked={checked}
          onCheckedChange={setChecked}
          disabled={disabled}
        />
      )}
    </Specimen>
  );
}

function ChoiceDemos() {
  return (
    <>
      <SectionLabel>Choices</SectionLabel>
      {['switch', 'checkbox', 'radio', 'segment'].flatMap((kind) =>
        choiceStates.map((state) => (
          <ChoiceDemo key={`${kind}-${state}`} kind={kind} state={state} />
        )),
      )}
    </>
  );
}

function OverlayDemos() {
  const [select, setSelect] = useState('birch');
  const [menu, setMenu] = useState('birch');
  const [context, setContext] = useState('birch');
  const [rowSelected, setRowSelected] = useState(false);
  const [pinned, setPinned] = useState(false);
  return (
    <>
      <SectionLabel>Overlays</SectionLabel>
      <Specimen
        id="select"
        label="Select · open and move highlight with an arrow"
      >
        <Select
          label="Tree type"
          options={choices}
          value={select}
          onValueChange={setSelect}
        />
      </Specimen>
      <Specimen id="menu" label="Menu · open and move highlight with an arrow">
        <Menu
          label="Tree menu"
          trigger={<Button>Open example menu</Button>}
          options={choices}
          value={menu}
          onValueChange={setMenu}
        />
        <p className="ui-lab-muted">Current: {menu}</p>
      </Specimen>
      <Specimen id="icon-menu" label="Actions from an icon button">
        <Menu
          label="Sample actions"
          trigger={
            <IconButton
              label="More sample actions"
              variant="ghost"
              icon={Ellipsis}
            />
          }
          items={[
            {
              kind: 'action',
              id: 'pin',
              label: 'Pin sample',
              icon: Pin,
              hint: key,
              onSelect: () => setPinned(true),
            },
            { kind: 'separator', id: 'separator' },
            {
              kind: 'action',
              id: 'archive',
              label: 'Archive sample',
              disabled: true,
              onSelect: () => setPinned(false),
            },
          ]}
        />
        <div role="status">{pinned && 'Sample pinned.'}</div>
      </Specimen>
      <Specimen
        id="context-menu"
        label="Context menu · right-click or press Shift+F10"
        fill
      >
        <ContextMenu
          label="Tree context menu"
          trigger={
            <Row
              title="Example context target"
              state="Fictional tree order"
              time="10:04"
              selected={rowSelected}
              onSelect={() => setRowSelected((selected) => !selected)}
            />
          }
          options={choices}
          value={context}
          onValueChange={setContext}
        />
        <p className="ui-lab-muted">Current: {context}</p>
      </Specimen>
      <Specimen id="dialog" label="Dialog · open and try the nested popover">
        <Dialog
          trigger={<Button>Open example dialog</Button>}
          title="Review sample"
          description="These changes stay in the lab."
        >
          <Popover
            trigger={<Button>Open nested popover</Button>}
            title="Nested details"
          >
            <Button>Inspect nested sample</Button>
          </Popover>
          <TextField label="Project name" error="Enter a project name." />
        </Dialog>
      </Specimen>
      <Specimen id="popover" label="Popover · open without a focus trap">
        <Popover
          trigger={<Button>Open example popover</Button>}
          title="Sample details"
        >
          <p>Fictional project.</p>
        </Popover>
      </Specimen>
      <Specimen
        id="hover-popover"
        label="Hover popover · point to look, click to keep it"
      >
        <HoverPopoverExample />
      </Specimen>
      <Specimen
        id="scrolling-popover"
        label="Popover · scrolling notes and fixed controls"
      >
        {(['available', 'updating', 'failed'] as const).map((state) => (
          <Popover
            key={state}
            layout="scrolling"
            title={
              state === 'failed'
                ? 'Accomplice wasn’t updated'
                : state === 'updating'
                  ? 'Updating Accomplice'
                  : 'Accomplice 2.0.2 is available'
            }
            trigger={
              <Button
                variant="ghost"
                tone={state === 'failed' ? 'danger' : 'accent'}
              >
                {state === 'updating' ? (
                  <Spinner />
                ) : (
                  <Icon
                    icon={
                      state === 'failed'
                        ? shellIcons.serviceDown
                        : shellIcons.download
                    }
                  />
                )}
                {state === 'available'
                  ? 'Update'
                  : state === 'failed'
                    ? 'Update failed'
                    : 'Updating…'}
              </Button>
            }
          >
            {state === 'failed' ? (
              <p>
                Accomplice couldn’t verify a copy of your data. Nothing was
                changed.
              </p>
            ) : (
              <>
                <PopoverBody label="Release notes">
                  {Array.from({ length: 10 }, (_, i) => (
                    <PopoverSection
                      key={i}
                      title={'Accomplice 2.0.' + (12 - i)}
                    >
                      <time dateTime="2000-01-01">2000-01-01</time>
                      <ul>
                        <li>Review fictional changes before restarting.</li>
                      </ul>
                    </PopoverSection>
                  ))}
                </PopoverBody>
                <PopoverStatus>
                  {state === 'updating' && (
                    <>
                      <p role="status">Downloading 2.0.2: 34 of 85 MB</p>
                      <ProgressBar
                        label="Example download"
                        value={34}
                        max={85}
                      />
                    </>
                  )}
                  <p>
                    Accomplice will close and reopen. It backs up your data
                    first.
                  </p>
                </PopoverStatus>
              </>
            )}
            <PopoverFooter
              leading={
                state !== 'failed' && (
                  <Button variant="ghost">
                    Full changelog <Icon icon={shellIcons.externalLink} />
                  </Button>
                )
              }
            >
              {state === 'updating' ? (
                <Button>Cancel</Button>
              ) : (
                <>
                  <Button variant="ghost">Not now</Button>
                  <Button variant="primary">
                    {state === 'failed' ? 'Try again' : 'Restart to update'}
                  </Button>
                </>
              )}
            </PopoverFooter>
          </Popover>
        ))}
      </Specimen>
      <Specimen id="progress-bar" label="Progress bar · unknown, part, done">
        <ProgressBar label="Not started" value={0} max={0} />
        <ProgressBar label="Part way" value={34} max={85} />
        <ProgressBar label="Done" value={1} max={1} />
      </Specimen>
      <Specimen id="tooltip" label="Tooltip · hover or use Tab">
        <Tooltip
          trigger={<Button>Tooltip example</Button>}
          label="Sample tooltip"
          hint={combination}
        />
      </Specimen>
    </>
  );
}

const badgeLabel: Record<Tone, string> = {
  ok: 'Ready',
  warn: 'Review',
  danger: 'Blocked',
  accent: 'Pinned',
  plain: 'Draft',
};
function Displays() {
  return (
    <>
      <SectionLabel>Structure and status</SectionLabel>
      <Specimen id="section-label" label="Section label">
        <SectionLabel>Recent samples</SectionLabel>
      </Specimen>
      <Specimen id="card" label="Card" fill>
        <Card>Night garden · Card</Card>
      </Specimen>
      <Specimen id="panel" label="Panel" fill>
        <Panel>Summer garden · Panel</Panel>
      </Specimen>
      <div className="ui-lab-action-grid">
        {tones.flatMap((tone) =>
          [false, true].map((dot) => {
            const badge = (
              <Badge tone={tone} dot={dot}>
                {badgeLabel[tone]}
              </Badge>
            );
            return (
              <Specimen
                key={`${tone}-${dot}`}
                id={`badge-${tone}-${dot ? 'dot' : 'plain'}`}
                label={`${tone} badge${dot ? ' with dot' : ''}`}
              >
                {tone === 'plain' ? <Card>{badge}</Card> : badge}
              </Specimen>
            );
          }),
        )}
      </div>
      <Specimen id="tag" label="Tag">
        <Tag>Garden</Tag>
      </Specimen>
      <Specimen id="select-value" label="Single-select value">
        <SelectValue tone="ok">Ready</SelectValue>
      </Specimen>
      <Specimen id="banner-warn" label="Warning banner">
        <Banner tone="warn">Some samples may need review.</Banner>
      </Specimen>
      <Specimen id="banner-danger" label="Danger banner">
        <Banner tone="danger">Could not load sample results.</Banner>
      </Specimen>
      <Specimen id="banner-dismiss" label="Banner that can be dismissed">
        <Banner
          tone="warn"
          action={<Button>Open sample</Button>}
          onDismiss={() => {}}
        >
          Samples have stopped arriving.
        </Banner>
      </Specimen>
    </>
  );
}

function SampleRow({
  state,
}: {
  state: 'read' | 'unread' | 'selected' | 'focus' | 'selected-focus';
}) {
  const [selected, setSelected] = useState(
    state === 'selected' || state === 'selected-focus',
  );
  return (
    <Specimen
      id={`row-${state}`}
      label={`Row · ${state.includes('focus') ? state.replace('focus', 'focus with Tab') : state}`}
      fill
    >
      <Row
        title="Night garden"
        unread={state !== 'read'}
        state="A deliberately long status line for a fictional design review"
        properties={<Tag>Garden</Tag>}
        time="10:04"
        selected={selected}
        onSelect={() => setSelected(!selected)}
      />
    </Specimen>
  );
}

function UndoDemo({ next }: { next: boolean }) {
  const [status, setStatus] = useState<'pending' | 'undone' | 'expired'>(
    'pending',
  );
  const reset = useRef<HTMLButtonElement>(null);
  return (
    <Specimen
      id={next ? 'undo-next' : 'undo'}
      label={next ? 'Undo marker · next to undo' : 'Undo marker'}
      fill
    >
      {status === 'pending' && (
        <UndoMarker
          action="Archived"
          title={next ? 'Night garden' : 'Summer garden'}
          nextHint={
            next ? { kind: 'combination', keys: ['⌘', 'Z'] } : undefined
          }
          onUndo={() => {
            reset.current?.focus();
            setStatus('undone');
          }}
        />
      )}
      <div role="status">
        {status === 'undone'
          ? 'Demo action undone.'
          : status === 'expired'
            ? 'Undo expired.'
            : null}
      </div>
      <Button
        ref={reset}
        onClick={() => setStatus(status === 'pending' ? 'expired' : 'pending')}
      >
        {status === 'pending' ? 'Expire example' : 'Reset undo example'}
      </Button>
    </Specimen>
  );
}

function Feedback({ showToast }: { showToast: () => void }) {
  const [nav, setNav] = useState(true);
  const [chip, setChip] = useState(true);
  const [attempts, setAttempts] = useState(0);
  return (
    <>
      <SectionLabel>Rows, states and feedback</SectionLabel>
      <div className="ui-lab-list">
        {(
          ['read', 'unread', 'selected', 'focus', 'selected-focus'] as const
        ).map((state) => (
          <SampleRow key={state} state={state} />
        ))}
      </div>
      <Specimen id="nav-current" label="Current nav item" fill>
        <NavItem current={nav} count={3} onActivate={() => setNav(!nav)}>
          Garden views
        </NavItem>
      </Specimen>
      <Specimen id="chip-active" label="Active chip">
        <Chip active={chip} onActivate={() => setChip(!chip)}>
          Open projects
        </Chip>
      </Specimen>
      <Specimen
        id="toast"
        label="Toast · appears at the bottom of this visible preview"
      >
        <Button onClick={showToast}>Show example toast</Button>
      </Specimen>
      <UndoDemo next={false} />
      <UndoDemo next />
      <Specimen id="state-empty" label="Empty state">
        <StatePane
          kind="empty"
          title="No samples yet"
          detail="This collection is empty."
        />
      </Specimen>
      <Specimen id="state-waiting" label="Empty state that is not good news">
        <StatePane
          kind="waiting"
          title="Samples need a tray"
          detail="No tray is set up yet. Until then, your samples are in All."
          action={{ label: 'Show all samples', onClick: () => showToast() }}
        />
      </Specimen>
      <Specimen id="state-error" label="Error state">
        <StatePane
          kind="error"
          title="Could not load samples"
          detail="No changes were made."
          action={{
            label: 'Retry demo',
            onClick: () => setAttempts(attempts + 1),
          }}
        />
        <p role="status">{attempts > 0 && `Demo retries: ${attempts}`}</p>
      </Specimen>
      <Specimen
        id="state-error-two-actions"
        label="Error state with two actions"
      >
        <StatePane
          kind="error"
          title="Example service disconnected"
          detail="Your samples are safe."
          action={{
            label: 'Retry connection',
            onClick: () => setAttempts(attempts + 1),
          }}
          secondaryAction={{
            label: 'Show options',
            onClick: () => showToast(),
          }}
        />
      </Specimen>
      <Specimen id="skeleton-row" label="Row skeleton">
        <Skeleton kind="row" label="Loading row" />
      </Specimen>
      <Specimen id="skeleton-preview" label="Preview skeleton">
        <Skeleton kind="preview" label="Loading preview" />
      </Specimen>
    </>
  );
}

function TimelineSpecimen({ scheme }: { scheme: 'light' | 'dark' }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const noop = () => {};
  const place = {
    key: 'demo',
    name: '#planning',
    sourceKind: 'slack',
    action: {
      url: 'https://example.test/planning',
      open: noop,
    },
  };
  const at = Date.UTC(2026, 11, 22, 9);
  return (
    <>
      <ConversationTimeline
        sampleNow={at}
        places={new Map([[place.key, place]])}
        preferences={{
          locale: 'en-US',
          timeZone: 'UTC',
          showAvatar: true,
          hourCycle: 'h12',
          showRelativeDate: true,
          showCalendarDate: true,
          centerPlace: true,
          alwaysShowFollowUpTime: false,
        }}
        messages={[
          {
            id: scheme + '-lead',
            at,
            shown: true,
            author: 'Ari Sample',
            authorKey: 'one',
            placeKey: place.key,
            slot: 0,
            body: 'The rehearsal is ready.',
            onPerson: (event) => setAnchor(event.currentTarget),
            original: { url: 'https://example.test/planning/1', open: noop },
          },
          {
            id: scheme + '-follow',
            at: at + 60_000,
            shown: true,
            author: 'Ari Sample',
            authorKey: 'one',
            placeKey: place.key,
            body: 'The checklist is here, too.',
          },
          {
            id: scheme + '-unknown',
            at: at + 120_000,
            shown: false,
            author: null,
            authorKey: null,
            placeKey: null,
            body: 'Message unavailable.',
          },
        ]}
      />
      <div
        className="ui-lab-action-grid"
        role="group"
        aria-label="Timeline hue slots"
      >
        {Array.from({ length: 13 }, (_, slot) => (
          <TimelineAvatar key={slot} name="Ari Sample" slot={slot} />
        ))}
      </div>
      {anchor && (
        <AnchoredInspector
          anchor={anchor}
          label="Participant"
          onDismiss={() => {
            setAnchor(null);
            anchor.focus();
          }}
        >
          <strong>Ari Sample</strong>
          <p>Person · Planning workspace</p>
        </AnchoredInspector>
      )}
    </>
  );
}

export function ComponentGallery({
  showToast,
  showLiveToast,
  scheme,
}: {
  showToast: () => void;
  showLiveToast: () => void;
  scheme: 'light' | 'dark';
}) {
  return (
    <div className="ui-lab-gallery">
      <Actions />
      <Fields />
      <ChoiceDemos />
      <OverlayDemos />
      <Displays />
      <Specimen id="reading-timeline" label="Reading timeline">
        <TimelineSpecimen scheme={scheme} />
      </Specimen>
      <Feedback showToast={showToast} />
      <SectionLabel>Key hints</SectionLabel>
      <div className="ui-lab-action-grid">
        {([key, combination, sequence, alternatives, mixed] as const).map(
          (hint) => (
            <Specimen
              key={hint.kind}
              id={`keys-${hint.kind}`}
              label={hint.kind}
            >
              <Keys hint={hint} />
            </Specimen>
          ),
        )}
      </div>
      <Specimen id="shortcut-rows" label="Shortcut states">
        <TextField layout="stacked" label="Search sample shortcuts" />
        <ShortcutGroup title="Sample navigation" heading="h3">
          <ShortcutRow
            label="Next sample"
            editor
            changed
            detail="Changed · Fixed: Down arrow"
            reset={<Button variant="ghost">Reset</Button>}
            feedback={<FieldNote feedback={{ kind: 'pending' }} />}
          >
            <Button variant="secondary" aria-label="Edit next sample">
              <Keys hint={mixed} />
            </Button>
          </ShortcutRow>
          <ShortcutRow editor label="Sample settings" detail="Coming later">
            <Button variant="secondary" disabled>
              Not assigned
            </Button>
          </ShortcutRow>
          <ShortcutRow editor label="Pause samples" detail="Reserved">
            <Keys hint={{ kind: 'key', keys: ['S'] }} />
          </ShortcutRow>
        </ShortcutGroup>
      </Specimen>
      <SectionLabel>Window shell</SectionLabel>
      <Specimen id="live-view" label="Live view · preview and settings">
        <LiveViewSpecimen scheme={scheme} showToast={showLiveToast} />
      </Specimen>
      {(
        [
          'in-place',
          'overlay',
          'peek',
          'stacked',
          'empty',
          'error',
          'loading',
        ] as const
      ).map((mode) => (
        <Specimen
          key={mode}
          id={`shell-${mode}`}
          label={`Shell · ${mode}`}
          fill
        >
          <ShellSpecimen mode={mode} scheme={scheme} />
        </Specimen>
      ))}
    </div>
  );
}

function HoverPopoverExample() {
  const [mode, setMode] = useState<HoverPopoverMode>('closed');
  return (
    <HoverPopover
      mode={mode}
      onModeChange={setMode}
      trigger={<Button>Point at this example</Button>}
      title="Sample problems"
    >
      <PopoverSection title="Garden">
        <p>The hose is leaking.</p>
        <Button>Open garden</Button>
      </PopoverSection>
      <PopoverSection title="Shed">
        <p>The door is stuck.</p>
      </PopoverSection>
    </HoverPopover>
  );
}
