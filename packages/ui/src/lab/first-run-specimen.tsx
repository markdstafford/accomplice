import { useLayoutEffect, useRef, useState } from 'react';
import {
  Button,
  SettingsActions,
  Checkbox,
  ChoiceField,
  Typeahead,
  Checklist,
  ChecklistStep,
  DetailEntry,
  DetailLine,
  DetailList,
  SearchSelect,
  RadioGroup,
  SecretField,
  SettingsField,
  SettingsPage,
  SettingsTextField,
  Tag,
  ThemeScope,
  type FieldFeedback,
  type SetupSectionState,
} from '../index.ts';
import type { Accent, Scheme } from '../tokens/shipped.ts';

const base = [
  'Welcome',
  'Choose a source',
  'Set up AI',
  'Manager',
  'VIPs',
  'Topics you own',
];
const selected = [
  'Welcome',
  'Choose a source',
  'Connect Slack',
  'Important channels',
  ...base.slice(2),
];
const sample = [{ value: 'casey', label: 'Casey Example' }];

export function FirstRunSpecimen({
  scheme,
  accent,
  density,
  reducedMotion,
}: {
  scheme: Scheme;
  accent: Accent;
  density: 'compact' | 'regular';
  reducedMotion: boolean;
}) {
  const [search, setSearch] = useState('');
  const [channel, setChannel] = useState('');
  const [step, select] = useState('Welcome');
  const [slack, setSlack] = useState(false);
  const [connected, connect] = useState(false);
  const [model, setModel] = useState('');
  const [feedback, setFeedback] = useState<FieldFeedback | null>(null);
  const [sectionMode, showProfile] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const visible = slack ? selected : base;
  const navigate = (name: string) => {
    select(name);
  };
  const states: Record<string, SetupSectionState> = Object.fromEntries(
    visible.map((name) => [
      name,
      {
        status:
          (name === 'Welcome' && slack) || (name === 'Choose a source' && slack)
            ? 'completed'
            : name === 'VIPs' && slack
              ? 'skipped'
              : 'pending',
        ...(name === 'Connect Slack' || name === 'Important channels'
          ? { source: 'Slack' }
          : {}),
      },
    ]),
  );
  const next = () =>
    navigate(visible[visible.indexOf(step) + 1] ?? 'Topics you own');
  useLayoutEffect(() => {
    if (heading.current?.closest('details')?.open) heading.current.focus();
  }, [step, sectionMode]);
  return (
    <details className="ui-lab-settings" data-specimen="first-run">
      <summary>First run and Profile ({scheme})</summary>
      <ThemeScope
        mode={scheme}
        accent={accent}
        density={density}
        font="inter"
        reducedMotion={reducedMotion}
      >
        <SettingsPage
          as="section"
          heading={heading}
          title={sectionMode ? 'Settings › Profile' : 'Get started › ' + step}
          current={sectionMode ? 'Profile' : step}
          sections={
            sectionMode
              ? ['Profile', 'Sources', 'AI', 'Keyboard', 'Appearance']
              : visible
          }
          select={navigate}
          setup={sectionMode ? undefined : states}
          back={sectionMode ? () => showProfile(false) : undefined}
        >
          {!sectionMode && (
            <>
              {step === 'Welcome' && (
                <p>
                  Accomplice shows conversations that may need your attention.
                </p>
              )}
              {step === 'Choose a source' && (
                <>
                  <RadioGroup
                    label="Source"
                    options={[{ value: 'slack', label: 'Slack' }]}
                    value={slack ? 'slack' : ''}
                    onValueChange={() => setSlack(true)}
                  />
                  <p>Other sources: Coming later</p>
                </>
              )}
              {step === 'Connect Slack' && (
                <>
                  <Checklist>
                    <ChecklistStep
                      title="Create your Slack app"
                      complete
                      current={false}
                      open={false}
                      toggle={() => {}}
                    >
                      <p>App created</p>
                    </ChecklistStep>
                    <ChecklistStep
                      title="Install it and copy your user token"
                      complete={false}
                      current={false}
                      open={false}
                      toggle={() => {}}
                    >
                      <p>Install the app.</p>
                    </ChecklistStep>
                    <ChecklistStep
                      title="Enter both tokens"
                      complete={false}
                      current
                      open
                      toggle={() => {}}
                    >
                      <SecretField label="User OAuth Token" />
                      <SecretField label="App-level token" />
                    </ChecklistStep>
                  </Checklist>
                  <p>New activity is behind. Older history is still loading.</p>
                </>
              )}
              {step === 'Important channels' && (
                <>
                  <SettingsField label="Important channels">
                    <Typeahead
                      label="Add important channel"
                      placeholder="Search Slack channels"
                      value={channel}
                      onChange={setChannel}
                      options={[]}
                      onSelect={() => {}}
                    />
                  </SettingsField>
                  <p role="status">Suggestions will appear as history loads.</p>
                </>
              )}
              {step === 'Set up AI' && (
                <>
                  <p>
                    AI groups conversations, finds requests and writes
                    summaries. Without it, you still get Slack and your views.
                  </p>
                  {connected ? (
                    <>
                      <DetailList label="Providers">
                        <DetailEntry name="Example subscription">
                          <DetailLine>
                            Subscription · sam@example.com
                          </DetailLine>
                        </DetailEntry>
                      </DetailList>
                      <SettingsField label="Use for everything" feedback={null}>
                        <SearchSelect
                          label="Use for everything"
                          placeholder="Choose a model"
                          value={model}
                          options={[{ value: 'Swift 2', label: 'Swift 2' }]}
                          onSelect={setModel}
                        />
                      </SettingsField>
                      <p role="status">Nothing is sent until you turn on AI.</p>
                      <h3>Daily limit</h3>
                      <SettingsTextField
                        label="Checks per day"
                        inputMode="numeric"
                        defaultValue="1,000"
                        feedback={null}
                        help={['About 140 conversations a day']}
                      />
                    </>
                  ) : (
                    <SettingsActions>
                      <Button variant="primary" onClick={() => connect(true)}>
                        Connect a provider…
                      </Button>
                    </SettingsActions>
                  )}
                </>
              )}
            </>
          )}
          {(sectionMode || step === 'Manager') && (
            <>
              <SettingsField label="Manager" feedback={feedback}>
                <p>
                  Casey Example <Tag>User</Tag>
                </p>
                <Typeahead
                  label="Select manager"
                  placeholder="Search Slack people"
                  value={search}
                  onChange={setSearch}
                  options={sample.filter((item) =>
                    item.label.toLowerCase().includes(search.toLowerCase()),
                  )}
                  onSelect={() =>
                    setFeedback({ kind: 'saved', at: Date.now() })
                  }
                />
              </SettingsField>
            </>
          )}
          {(sectionMode || step === 'VIPs') && (
            <SettingsField label="VIPs" feedback={feedback}>
              <Checkbox
                label="Morgan Example"
                checked
                onCheckedChange={() => setFeedback({ kind: 'pending' })}
              />{' '}
              <Tag>Source</Tag>
              <p>
                Riley Example: Removed by you <Tag>User</Tag>
              </p>
            </SettingsField>
          )}
          {(sectionMode || step === 'Topics you own') && (
            <>
              <SettingsTextField
                label="Name"
                defaultValue="Launch"
                feedback={feedback}
              />
              <SettingsTextField
                label="Description"
                multiline
                defaultValue="Decisions for the next launch"
              />
              <ChoiceField
                label="Relationship"
                value="owner"
                options={[{ value: 'owner', label: 'Owner' }]}
                onValueChange={() => {}}
              />
              <Button
                variant="secondary"
                onClick={() => setFeedback({ kind: 'saved', at: Date.now() })}
              >
                Create topic
              </Button>
              <Button
                variant="ghost"
                onClick={() =>
                  setFeedback({
                    kind: 'failed',
                    retry: () => setFeedback({ kind: 'saved', at: Date.now() }),
                  })
                }
              >
                Failed save example
              </Button>
            </>
          )}
          {!sectionMode && (
            <>
              <SettingsActions pinned>
                {(step !== 'Set up AI' || connected) && (
                  <Button
                    variant="primary"
                    disabled={step === 'Set up AI' && !model}
                    onClick={
                      step === 'Topics you own' ? () => showProfile(true) : next
                    }
                  >
                    {step === 'Welcome'
                      ? 'Get started'
                      : step === 'Topics you own'
                        ? 'Finish'
                        : step === 'Set up AI'
                          ? 'Turn on AI'
                          : 'Continue'}
                  </Button>
                )}
                <Button variant="ghost" onClick={next}>
                  Skip
                </Button>
              </SettingsActions>
            </>
          )}
        </SettingsPage>
      </ThemeScope>
    </details>
  );
}
