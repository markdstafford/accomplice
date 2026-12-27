import {
  Button,
  SearchSelect,
  SettingsActions,
  SettingsField,
  type FieldFeedback,
} from '@accomplice/ui';
import type { Connection, Profile, Step } from './labels.js';
import {
  modelLabel,
  modelName,
  profileConnection,
  type Catalog,
  type ProviderNames,
} from './providers.js';

/** One model of one provider. */
export type ModelChoice = { connectionId: string; model: string };
export const choiceOf = (
  profile: Profile | undefined,
): ModelChoice | undefined => {
  const connectionId = profileConnection(profile);
  return connectionId
    ? { connectionId, model: profile!.current.model }
    : undefined;
};
const keyOf = ({ connectionId, model }: ModelChoice) =>
  connectionId + '/' + model;
export const sameChoice = (a: ModelChoice | undefined, b: ModelChoice) =>
  !!a && keyOf(a) === keyOf(b);
const everything = { value: 'main', label: 'Same as everything else' };

const reasons: Record<NonNullable<Step['reason']>, string> = {
  'choose-model': 'Choose a model.',
  unchecked: 'Check the connection before using this model.',
  'missing-credential': 'Add an API key for this provider.',
  'credential-unavailable':
    'Could not check the key in Keychain. Unlock Keychain and try again.',
  unauthorized: 'The provider rejected the API key or its permissions.',
  unreachable: 'Could not reach the provider. Check the address and try again.',
  'model-unavailable': "This model is no longer in the provider's list.",
  'operation-unsupported': "This model can't run this check.",
  'invalid-settings': 'The model does not support these settings.',
  'runtime-unavailable': 'This model is not available in this build.',
  'model-file-missing': 'The local model needs to be downloaded.',
};
/** Why a saved model can't be used, when its provider is not to blame. */
function problemOf(
  profile: Profile,
  connection: Connection,
  names: ProviderNames,
  catalog: Catalog | undefined,
) {
  const { reason } = profile.check;
  if (!reason || connection.reason) return undefined;
  const { model } = profile.current;
  if (reason === 'model-unavailable') {
    const listed = catalog?.models.some(
      (item) => item.connectionId === connection.id && item.id === model,
    );
    // It is on the list, so the provider itself turned it down.
    return listed
      ? `${names.get(connection.id)?.short} rejected ${modelName(model)}. Choose a different model or check the connection.`
      : reasons[reason];
  }
  return reasons[reason];
}

function OutputWarning({
  name,
  warning,
}: {
  name: string;
  warning: NonNullable<Step['outputWarning']>;
}) {
  const format = new Intl.NumberFormat('en-US');
  return (
    <p>
      {name}: Output limit {format.format(warning.limit)} is below the{' '}
      {format.format(warning.needed)} this task needs. Answers may be cut off.
      {warning.reasoningCounts && ' Reasoning counts against the limit.'}
      {warning.truncatedCalls > 0 &&
        ' Truncated calls since these settings were saved: ' +
          format.format(warning.truncatedCalls) +
          '.'}
    </p>
  );
}

/** Search every provider's models by model, provider or account. */
export function ModelField({
  label,
  profile,
  placeholder,
  exception = false,
  steps,
  connections,
  names,
  catalog,
  feedback,
  message,
  disabled,
  onChoose,
  onLeave,
  check,
}: {
  label: string;
  profile: Profile | undefined;
  placeholder: string;
  /** It can go back to the model that is used for everything. */
  exception?: boolean;
  steps: readonly Step[];
  /** Only connected providers offer their models. */
  connections: readonly Connection[];
  names: ProviderNames;
  catalog: { data: Catalog | undefined; failed: boolean };
  feedback: FieldFeedback | undefined;
  message: string | undefined;
  disabled: boolean;
  onChoose: (choice: ModelChoice | 'main') => void;
  onLeave?: () => void;
  check: (connection: Connection) => { busy: boolean; run: () => void };
}) {
  const choices = new Map(
    (catalog.data?.models ?? [])
      .filter(({ connectionId }) =>
        connections.some(({ id }) => id === connectionId),
      )
      .map(({ connectionId, id }) => {
        const choice = { connectionId, model: id };
        return [keyOf(choice), choice] as const;
      }),
  );
  const saved = choiceOf(profile);
  const connection = connections.find(({ id }) => id === saved?.connectionId);
  const problem =
    profile &&
    connection &&
    problemOf(profile, connection, names, catalog.data);
  const warning = steps
    .flatMap(({ outputWarning }) => outputWarning ?? [])
    .sort((a, b) => b.needed - a.needed)[0];
  const checking = problem && connection ? check(connection) : undefined;
  return (
    <SettingsField label={label} feedback={feedback ?? null}>
      <SearchSelect
        label={label}
        value={
          saved ? modelLabel(saved.model, names.get(saved.connectionId)) : ''
        }
        placeholder={placeholder}
        disabled={disabled}
        first={exception ? everything : undefined}
        options={[...choices].map(([value, { connectionId, model }]) => ({
          value,
          label: modelLabel(model, names.get(connectionId)),
          keywords: model,
        }))}
        notice={
          choices.size
            ? undefined
            : catalog.failed
              ? 'Models are unavailable.'
              : catalog.data
                ? 'No models yet.'
                : 'Loading models…'
        }
        onSelect={(value) => {
          const choice = value === 'main' ? 'main' : choices.get(value);
          if (choice) onChoose(choice);
        }}
        onLeave={onLeave}
      />
      {message && <p role="status">{message}</p>}
      {problem && <p role="status">{problem}</p>}
      {checking && (
        <SettingsActions>
          <Button disabled={checking.busy} onClick={checking.run}>
            {checking.busy ? 'Checking…' : 'Check connection'}
          </Button>
        </SettingsActions>
      )}
      {warning && <OutputWarning name={label} warning={warning} />}
    </SettingsField>
  );
}
