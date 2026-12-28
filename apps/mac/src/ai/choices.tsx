import type { RouteInput } from '@accomplice/contract';
import { InvalidReplyError, type RestClient } from '@accomplice/sdk';
import type { FieldFeedback } from '@accomplice/ui';
import { useRef, useState } from 'react';
import type { Connection, Profile } from './labels.js';
import {
  choiceOf,
  ModelField,
  sameChoice,
  type ModelChoice,
} from './model-field.js';
import type { Providers } from './provider-list.js';
import {
  activeConnections,
  isCandidate,
  profileConnection,
  providerNames,
  type Area,
  type Catalog,
} from './providers.js';
import { couldNotSave, failureText, type AiData } from './use-ai.js';

type ConfigurationBody = Omit<
  RouteInput<'updateAiConfiguration', 'body'>,
  'expectedVersion'
>;
export const power = 'power';
export const limitField = 'daily-limit';
const main = 'main';

/** Saves choices one at a time, and says beside each how it went. */
export function useChoices(
  client: RestClient,
  { configuration, profiles }: AiData,
  refresh: () => Promise<unknown>,
) {
  const [notes, setNotes] = useState<Partial<Record<string, FieldFeedback>>>(
    {},
  );
  const [messages, setMessages] = useState<Partial<Record<string, string>>>({});
  const [saving, setSaving] = useState(false);
  /** Made for a choice that could not be saved, so a retry uses it again. */
  const made = useRef<Profile[]>([]);
  /** The version that the next save changes. Its own save comes before a read. */
  const version = useRef(0);
  version.current = Math.max(version.current, configuration.version);
  const running = useRef<Promise<boolean>>(undefined);
  async function profileFor({ connectionId, model }: ModelChoice) {
    const suitable = (profile: Profile) =>
      profile.kind === 'language' &&
      profile.current.model === model &&
      profileConnection(profile) === connectionId &&
      !Object.keys(profile.current.settings).length;
    const found = [...profiles, ...made.current].find(suitable);
    if (found) return found.id;
    const created = await client.createAiProfile({
      body: {
        kind: 'language',
        name: model,
        model,
        settings: {},
        target: { kind: 'remote', connectionId },
      },
    });
    made.current.push(created);
    return created.id;
  }
  /**
   * Leaving the limit's field saves it, often by pressing what saves next. The
   * second save waits, and is dropped if the first one did not work.
   */
  async function save(
    field: string,
    body: () => ConfigurationBody | Promise<ConfigurationBody>,
  ) {
    const before = running.current;
    const others = field !== limitField;
    // The limit's field looks after itself, so nothing else waits for it.
    if (others) setSaving(true);
    const saved = (async () =>
      (!before || (await before)) && saveNow(field, body))();
    running.current = saved;
    try {
      return await saved;
    } finally {
      if (running.current === saved) running.current = undefined;
      if (others) setSaving(false);
    }
  }
  async function saveNow(
    field: string,
    body: () => ConfigurationBody | Promise<ConfigurationBody>,
  ) {
    const expectedVersion = version.current;
    setNotes((last) => ({ ...last, [field]: { kind: 'pending' } }));
    setMessages((last) => ({ ...last, [field]: undefined }));
    try {
      const saved = await client.updateAiConfiguration({
        body: { ...(await body()), expectedVersion },
      });
      if (saved.version <= expectedVersion) throw new InvalidReplyError();
      version.current = saved.version;
      await refresh();
      setNotes((last) => ({
        ...last,
        [field]: { kind: 'saved', at: Date.now() },
      }));
      return true;
    } catch (error) {
      const text = failureText(error);
      setMessages((last) => ({
        ...last,
        [field]:
          text !== couldNotSave
            ? text
            : // A model field says this in the space beside it.
              field === power
              ? 'Could not turn on AI. Check the model and its provider.'
              : undefined,
      }));
      setNotes((last) => ({ ...last, [field]: { kind: 'failed' } }));
      await refresh();
      return false;
    }
  }
  return {
    notes,
    messages,
    saving,
    failed: (field: string) => notes[field]?.kind === 'failed',
    setDailyLimit: (dailyCheckLimit: number) =>
      save(limitField, () => ({ dailyCheckLimit })),
    setEnabled: (enabled: boolean) => save(power, () => ({ enabled })),
    chooseMain: (choice: ModelChoice) =>
      save(main, async () => ({ mainProfileId: await profileFor(choice) })),
    /** A whole area, so its checks never differ. */
    chooseArea: ({ name, steps }: Area, choice: ModelChoice | 'main') =>
      save(name, async () => {
        const profileId = choice === 'main' ? null : await profileFor(choice);
        return { checks: steps.map((step) => ({ ...step, profileId })) };
      }),
  };
}

export type Choices = ReturnType<typeof useChoices>;

/** What every model field needs to know about the providers. */
export function modelFields(
  { connections }: AiData,
  providers: Providers,
  catalog: { data: Catalog | undefined; failed: boolean },
) {
  return {
    connections: activeConnections(connections),
    names: providerNames(connections.filter((item) => !isCandidate(item))),
    catalog,
    check: (connection: Connection) => ({
      busy:
        providers.busy.includes(connection.id) || !!connection.health?.checking,
      run: () => providers.repair(connection, 'check'),
    }),
  };
}

export const mainProfileOf = ({ configuration, profiles }: AiData) =>
  profiles.find(({ id }) => id === configuration.mainProfileId);

/** The one model that every check uses unless it has its own. */
export function MainModel({
  data,
  fields,
  choices: { notes, messages, saving, chooseMain },
}: {
  data: AiData;
  fields: ReturnType<typeof modelFields>;
  choices: Choices;
}) {
  const profile = mainProfileOf(data);
  const connected = fields.connections.length > 0;
  return (
    <ModelField
      {...fields}
      label="Use for everything"
      profile={profile}
      placeholder={connected ? 'Choose a model' : 'Connect a provider first'}
      steps={data.configuration.checks.filter(({ followsMain }) => followsMain)}
      feedback={notes[main]}
      message={messages[main]}
      disabled={!connected || saving}
      onChoose={(choice) => {
        if (choice !== 'main' && !sameChoice(choiceOf(profile), choice))
          void chooseMain(choice);
      }}
    />
  );
}
