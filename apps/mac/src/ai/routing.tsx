import { useRef, useState, type ReactNode } from 'react';
import type { RouteOutput } from '@accomplice/contract';
import {
  Button,
  Confirmation,
  DataTable,
  Select,
  SettingsActions,
  SettingsControl,
  SettingsField,
  type FieldFeedback,
} from '@accomplice/ui';
import {
  ModelStatus,
  OutputWarning,
  profileLabel,
  type Fix,
} from './connection-status.js';
import {
  checkRows,
  connectionOf,
  reasonLabels,
  stateLabels,
  type Connection,
  type Endpoint,
  type Profile,
  type Step,
} from './labels.js';

type Configuration = RouteOutput<'getAiConfiguration'>;
export type Choice = {
  /** The field that shows how the save went. */
  field: string;
  body: {
    mainProfileId?: string | null;
    enabled?: boolean;
    checks?: {
      check: Step['check'];
      step: Step['step'];
      profileId: string | null;
    }[];
  };
};
const followMain = 'main';

export function Routing({
  configuration,
  profiles,
  connections,
  endpoints,
  search,
  embeddingStatus,
  notes,
  disabled,
  primary,
  choose,
  fix,
}: {
  configuration: Configuration;
  profiles: Profile[];
  connections: Connection[];
  endpoints: Endpoint[];
  search: RouteOutput<'listAiReadiness'>['items'][number] | undefined;
  embeddingStatus: ReactNode;
  notes: Partial<Record<string, FieldFeedback>>;
  disabled: boolean;
  primary: boolean;
  choose: (choice: Choice) => void;
  fix: (target: Fix) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const power = useRef<HTMLButtonElement>(null);
  const { enabled, mainProfileId } = configuration;
  const main = profiles.find(({ id }) => id === mainProfileId);
  const options = profiles.map((profile) => ({
    value: profile.id,
    label: profileLabel(profile, connectionOf(profile.current, connections)),
  }));
  function status(profile: Profile, steps: Step[]) {
    const connection = connectionOf(profile.current, connections);
    return (
      <ModelStatus
        profile={profile}
        connection={connection}
        endpoint={endpoints.find(({ id }) => id === connection?.endpointId)}
        catchingUp={steps.some(({ catchingUp }) => catchingUp)}
        fix={fix}
      />
    );
  }
  const rows = checkRows.map(({ name, checks }) => {
    const steps = configuration.checks.filter(({ check }) =>
      checks.includes(check),
    );
    const chosen = new Set(
      steps.map((step) => (step.followsMain ? followMain : step.profileId)),
    );
    // The steps share one model, so only the largest need is worth saying.
    const warning = steps
      .flatMap(({ outputWarning }) => outputWarning ?? [])
      .sort((a, b) => b.needed - a.needed)[0];
    return {
      name,
      steps,
      warning,
      value: chosen.size === 1 ? [...chosen][0]! : '',
      own: profiles.filter((profile) =>
        steps.some((s) => !s.followsMain && s.profileId === profile.id),
      ),
    };
  });
  return (
    <>
      <p role="status">
        {enabled
          ? 'AI is on.'
          : main
            ? 'AI is off. Your model choices are saved.'
            : 'AI is off.'}
      </p>
      <SettingsField label="Main model" feedback={notes.main ?? null}>
        <Select
          label="Main model"
          placeholder="Choose a main model"
          value={mainProfileId ?? ''}
          options={options}
          disabled={disabled || !options.length}
          onValueChange={(id) => {
            if (id && id !== mainProfileId)
              choose({ field: 'main', body: { mainProfileId: id } });
          }}
        />
        {main &&
          status(
            main,
            configuration.checks.filter(({ followsMain }) => followsMain),
          )}
        <SettingsActions>
          <Button
            ref={power}
            variant={primary && !enabled ? 'primary' : 'secondary'}
            disabled={disabled || (!enabled && main?.check.status !== 'ready')}
            onClick={() =>
              enabled
                ? choose({ field: 'power', body: { enabled: false } })
                : setConfirming(true)
            }
          >
            {enabled ? 'Turn AI off' : 'Turn AI on'}
          </Button>
          {main && (
            <Button
              disabled={disabled}
              onClick={() =>
                choose({ field: 'main', body: { mainProfileId: null } })
              }
            >
              Clear main model
            </Button>
          )}
        </SettingsActions>
      </SettingsField>
      <DataTable label="Task routes" fields>
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">
              Check
            </th>
            <th scope="col" role="columnheader">
              Model
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map(({ name, steps, warning, value, own }) => (
            <tr key={name} role="row">
              <th role="rowheader" scope="row">
                {name}
              </th>
              <td role="cell">
                <SettingsControl feedback={notes[name] ?? null}>
                  <Select
                    label={name}
                    placeholder="Different models"
                    value={value}
                    disabled={disabled}
                    options={[
                      { value: followMain, label: 'Use main model' },
                      ...options,
                    ]}
                    onValueChange={(next) => {
                      if (!next || next === value) return;
                      choose({
                        field: name,
                        body: {
                          checks: steps.map(({ check, step }) => ({
                            check,
                            step,
                            profileId: next === followMain ? null : next,
                          })),
                        },
                      });
                    }}
                  />
                </SettingsControl>
                {own.map((profile) => (
                  <SettingsControl key={profile.id}>
                    {own.length > 1 && <p>{profile.current.name}</p>}
                    {status(
                      profile,
                      steps.filter((step) => step.profileId === profile.id),
                    )}
                  </SettingsControl>
                ))}
                {warning && (
                  <SettingsControl>
                    <OutputWarning name={name} warning={warning} />
                  </SettingsControl>
                )}
              </td>
            </tr>
          ))}
          <tr role="row">
            <th role="rowheader" scope="row">
              Embedding
            </th>
            <td role="cell">
              <SettingsControl>
                {search && (
                  <p>
                    {stateLabels[search.status]}
                    {search.reason ? ': ' + reasonLabels[search.reason] : ''}
                  </p>
                )}
                {embeddingStatus}
              </SettingsControl>
            </td>
          </tr>
        </tbody>
      </DataTable>
      <Confirmation
        open={confirming && !enabled}
        onOpenChange={setConfirming}
        title="Turn AI on"
        description="Send checks to the providers you chose?"
        confirmLabel="Turn AI on"
        disabled={disabled}
        confirm={() => {
          setConfirming(false);
          choose({ field: 'power', body: { enabled: true } });
        }}
        restoreFocus={() => power.current?.focus()}
      />
    </>
  );
}
