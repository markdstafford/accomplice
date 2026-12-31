import { Ellipsis, Pencil } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  Banner,
  DetailEntry,
  DetailLine,
  IconButton,
  Menu,
  SearchSelect,
  AppIconPicture,
  AppearancePreview,
  ConversationSample,
  SettingsHeading,
  Typeahead,
  Button,
  SettingsActions,
  ChoiceField,
  CheckField,
  CodeExcerpt,
  Checklist,
  ChecklistStep,
  Confirmation,
  DataTable,
  DetailList,
  DetailListItem,
  MotionControls,
  RadioGroup,
  SecretField,
  SettingsControl,
  SettingsField,
  SettingsTextField,
  SettingsPage,
  TextField,
  ThemeScope,
  type FieldFeedback,
} from '../index.ts';
import type { Accent, Scheme } from '../tokens/shipped.ts';

const sections = [
  'Sources',
  'AI',
  'Appearance',
  'Keyboard',
  'Topics',
  'Background Service',
];
const options = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
];

const sampleModels = Array.from({ length: 40 }, (_, index) => ({
  value: 'model-' + index,
  label: 'Model ' + (index + 1) + ' · Example subscription',
}));

const limitHelp = [
  'About 140 examples a day',
  'A check is one example question. An example takes about 7 on average.',
];

/** The pieces of Settings › AI: a warning, a long choice, and entries. */
function AiSpecimen() {
  const [model, setModel] = useState('');
  return (
    <>
      <Banner tone="warn" action={<Button>Try now</Button>}>
        Example isn’t answering. 93 checks are waiting.
      </Banner>
      <SettingsField label="Example model" feedback={null}>
        <SearchSelect
          label="Example model"
          placeholder="Choose a model"
          value={sampleModels.find(({ value }) => value === model)?.label ?? ''}
          options={sampleModels}
          first={{ value: '', label: 'Same as everything else' }}
          onSelect={setModel}
        />
      </SettingsField>
      <SettingsField label="Unavailable model" feedback={null}>
        <SearchSelect
          label="Unavailable model"
          placeholder="Connect a provider first"
          value=""
          options={[]}
          disabled
          onSelect={() => {}}
        />
      </SettingsField>
      <SettingsTextField
        label="Checks per day"
        inputMode="numeric"
        defaultValue="1,000"
        feedback={null}
        help={limitHelp}
      >
        <p>312 of 1,000 checks used today.</p>
        <p>Resets tomorrow at 12:00&nbsp;AM.</p>
      </SettingsTextField>
      <SettingsTextField
        label="Limit reached"
        inputMode="numeric"
        defaultValue="1,000"
        feedback={{ kind: 'failed' }}
        help={limitHelp}
      >
        <p>The example limit is reached. It continues tomorrow.</p>
      </SettingsTextField>
      <SettingsTextField
        label="Unavailable limit"
        value="1,000"
        disabled
        readOnly
        feedback={null}
        help={limitHelp}
      />
      <DetailList label="Example providers">
        <DetailEntry
          name="Example subscription"
          actions={
            <Menu
              label="Actions for Example subscription"
              trigger={
                <IconButton
                  variant="ghost"
                  icon={Ellipsis}
                  label="Actions for Example subscription"
                />
              }
              items={[
                {
                  kind: 'action',
                  id: 'disconnect',
                  label: 'Disconnect…',
                  onSelect: () => {},
                },
              ]}
            />
          }
        >
          <DetailLine problem="Not answering" action={<Button>Try now</Button>}>
            Subscription · sam@example.com
          </DetailLine>
          <DetailLine
            action={
              <IconButton variant="ghost" icon={Pencil} label="Edit models" />
            }
          >
            Models: example-small, example-large
          </DetailLine>
        </DetailEntry>
      </DetailList>
    </>
  );
}

export function SettingsSpecimen({
  scheme,
  accent,
  density,
}: {
  scheme: Scheme;
  accent: Accent;
  density: 'compact' | 'regular';
}) {
  const [section, select] = useState('Appearance');
  const [appIcon, setAppIcon] = useState('check');
  const [search, setSearch] = useState('');
  const [mode, setMode] = useState('system');
  const [alwaysShowTime, setAlwaysShowTime] = useState(false);
  const [feedback, setFeedback] = useState<FieldFeedback>();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(1);
  const [checked, setChecked] = useState(false);
  const [commandCopied, setCommandCopied] = useState(false);
  const exampleName = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  return (
    <details ref={details} className="ui-lab-settings" data-specimen="settings">
      <summary>Settings page specimen ({scheme})</summary>
      <ThemeScope
        mode={scheme}
        accent={accent}
        font="inter"
        density={density}
        reducedMotion={false}
      >
        <SettingsPage
          as="section"
          title={'Settings › ' + section}
          sections={sections}
          current={section}
          select={select}
          back={() => {
            if (details.current) details.current.open = false;
          }}
        >
          {section === 'Appearance' && (
            <>
              <SettingsHeading title="Theme and layout" />
              <ChoiceField
                label="Theme mode"
                options={options}
                value={mode}
                onValueChange={setMode}
                feedback={feedback ?? null}
                disabled={feedback?.kind === 'pending'}
              />
              <SettingsField label="App icon">
                <RadioGroup
                  label="App icon"
                  value={appIcon}
                  onValueChange={setAppIcon}
                  options={[
                    {
                      value: 'check',
                      label: 'Check',
                      picture: <AppIconPicture icon="check" accent="teal" />,
                    },
                    {
                      value: 'stack',
                      label: 'Stack',
                      picture: <AppIconPicture icon="stack" accent="teal" />,
                    },
                  ]}
                />
              </SettingsField>
              <Button onClick={() => setFeedback({ kind: 'pending' })}>
                Pending example
              </Button>
              <Button
                onClick={() => setFeedback({ kind: 'saved', at: Date.now() })}
              >
                Saved example
              </Button>
              <Button
                onClick={() =>
                  setFeedback({
                    kind: 'failed',
                    retry: () => setFeedback({ kind: 'pending' }),
                  })
                }
              >
                Failed example
              </Button>
              <MotionControls
                choice={{ style: 'slide', speed: 'normal' }}
                choose={() => {}}
                chooseSpeed={() => {}}
                settings={{}}
              />
              <AppearancePreview
                playback={{ style: 'slide', speed: 'normal' }}
                layout={density}
              />
              <SettingsHeading title="Conversations" />
              <ChoiceField
                label="Follow-up times"
                options={[
                  { value: 'hover-or-focus', label: 'Hover or keyboard focus' },
                  { value: 'always', label: 'Always' },
                ]}
                value={alwaysShowTime ? 'always' : 'hover-or-focus'}
                onValueChange={(value) => setAlwaysShowTime(value === 'always')}
              />
              <ConversationSample
                locale="en-US"
                timeZone="America/Los_Angeles"
                showAvatar={!alwaysShowTime}
                showRelativeDate
                showCalendarDate
                centerPlace={alwaysShowTime}
                alwaysShowFollowUpTime={alwaysShowTime}
              />
              <SettingsHeading title="People" />
              <SettingsField label="Manager">
                <Typeahead
                  label="Select manager"
                  placeholder="Search people"
                  value={search}
                  onChange={setSearch}
                  options={['Alex Example', 'Morgan Example']
                    .filter((name) =>
                      name.toLowerCase().includes(search.toLowerCase()),
                    )
                    .map((label) => ({ label, value: label }))}
                  onSelect={setSearch}
                />
              </SettingsField>
              <SettingsField label="Searching">
                <Typeahead
                  label="Searching"
                  placeholder="Search"
                  value="Al"
                  onChange={() => {}}
                  options={[]}
                  loading
                  onSelect={() => {}}
                />
              </SettingsField>
              <SettingsField label="Unavailable">
                <Typeahead
                  label="Unavailable"
                  placeholder="Search"
                  value="Al"
                  onChange={() => {}}
                  options={[]}
                  failed
                  onSelect={() => {}}
                />
              </SettingsField>
              <SettingsField label="Disabled">
                <Typeahead
                  label="Disabled"
                  placeholder="Search"
                  value=""
                  onChange={() => {}}
                  options={[]}
                  disabled
                  onSelect={() => {}}
                />
              </SettingsField>
            </>
          )}
          {section === 'Topics' && (
            <>
              <SettingsTextField label="Name" value="Example launch" readOnly />
              <SettingsTextField
                label="Description"
                multiline
                defaultValue="Rollout decisions"
                feedback={feedback ?? null}
                onBlur={() => setFeedback({ kind: 'saved', at: Date.now() })}
              />
              <SettingsField label="Relationship" feedback={null}>
                <CheckField
                  label="Owner"
                  checked={checked}
                  onCheckedChange={setChecked}
                />
              </SettingsField>
              <Button onClick={() => setFeedback({ kind: 'pending' })}>
                Pending example
              </Button>
              <Button
                onClick={() =>
                  setFeedback({
                    kind: 'failed',
                    retry: () => setFeedback(undefined),
                  })
                }
              >
                Failed example
              </Button>
            </>
          )}
          {section === 'Background Service' && (
            <>
              <SettingsField label="Status">
                Background service paused for app replacement
              </SettingsField>
              <SettingsField label="Start command">
                <p>
                  Finish replacing the example app, then run this in Terminal.
                </p>
                <CodeExcerpt>
                  /Applications/Example.app/Contents/MacOS/example
                  background-service start-after-replacement
                </CodeExcerpt>
                <Button onClick={() => setCommandCopied(true)}>
                  Copy example command
                </Button>
                <p role="status">
                  {commandCopied && 'Example command copied.'}
                </p>
              </SettingsField>
            </>
          )}
          {section === 'Sources' && (
            <>
              <Checklist>
                <ChecklistStep
                  title="Create the example app"
                  open={step === 1}
                  complete={step > 1}
                  current={step === 1}
                  toggle={() => setStep(1)}
                >
                  <CodeExcerpt>example: invented-manifest</CodeExcerpt>
                  <Button onClick={() => setStep(2)}>Mark done locally</Button>
                </ChecklistStep>
                <ChecklistStep
                  title="Enter the example keys"
                  open={step === 2}
                  complete={false}
                  current={step === 2}
                  toggle={() => setStep(2)}
                >
                  <SecretField label="Example access key" />
                  <SecretField label="Example app key" />
                </ChecklistStep>
              </Checklist>
              <dl>
                <dt>Live coverage</dt>
                <dd>Current</dd>
                <dt>History</dt>
                <dd>One of four channels loaded</dd>
              </dl>
              <SettingsActions>
                <Button ref={confirm} onClick={() => setOpen(true)}>
                  Disconnect sample
                </Button>
              </SettingsActions>
              <Confirmation
                open={open}
                onOpenChange={setOpen}
                title="Disconnect sample?"
                description="The example connection will be removed."
                confirmLabel="Confirm disconnect"
                confirm={() => setOpen(false)}
                restoreFocus={() => confirm.current?.focus()}
              />
            </>
          )}
          {section === 'AI' && (
            <>
              <AiSpecimen />
              <DetailList label="Example profiles">
                <DetailListItem
                  name="Fast example"
                  onActivate={() => exampleName.current?.focus()}
                >
                  <div>Example model · Revision 1</div>
                  <div>Target: Example provider</div>
                </DetailListItem>
              </DetailList>
              <TextField
                label="Observed at"
                type="datetime-local"
                defaultValue="2026-12-14T10:30"
                help="Enter the date and time in your local time zone."
              />
              <TextField
                ref={exampleName}
                label="Example name"
                defaultValue="Fast example"
                help="Local draft"
              />
              <CheckField
                label="Example checkbox"
                checked={checked}
                onCheckedChange={setChecked}
              />
              <DataTable label="Example routes" fields>
                <thead role="rowgroup">
                  <tr role="row">
                    <th scope="col" role="columnheader">
                      Task
                    </th>
                    <th scope="col" role="columnheader">
                      Profile
                    </th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  <tr role="row">
                    <th scope="row" role="rowheader">
                      Draft
                    </th>
                    <td role="cell">
                      <SettingsControl>
                        <Button>Example control</Button>
                      </SettingsControl>
                    </td>
                  </tr>
                </tbody>
              </DataTable>
              <DataTable label="Example usage">
                <thead>
                  <tr>
                    <th scope="col">Task</th>
                    <th scope="col">Calls</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Draft</th>
                    <td>2</td>
                  </tr>
                </tbody>
              </DataTable>
            </>
          )}
          {section === 'Keyboard' && (
            <p>Keyboard shortcuts are coming later.</p>
          )}
        </SettingsPage>
      </ThemeScope>
    </details>
  );
}
