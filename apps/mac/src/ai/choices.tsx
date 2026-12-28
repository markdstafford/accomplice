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
import {
  couldNotSave,
  failureText,
  type AiData,
  type Refresh,
} from './use-ai.js';

type ConfigurationBody = Omit<
  RouteInput<'updateAiConfiguration', 'body'>,
  'expectedVersion'
>;
export const power = 'power';
export const limitField = 'daily-limit';
const main = 'main';
const limitNotSaved =
  "AI wasn't turned on because the daily limit wasn't saved. Try again.";

/** Saves choices one at a time, and says beside each how it went. */
export function useChoices(
  client: RestClient,
  { configuration, profiles }: AiData,
  refresh: Refresh,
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
  /** The limit could not be saved, and other saves still wait behind it. */
  const limitLost = useRef(false);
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
   * second save waits, and runs whatever became of the first. Only AI is not
   * turned on then, since it would start under a limit nobody chose.
   */
  async function save(
    field: string,
    body: () => ConfigurationBody | Promise<ConfigurationBody>,
    {
      turnsOn = false,
      fallback,
    }: { turnsOn?: boolean; fallback?: string } = {},
  ) {
    const before = running.current;
    setNotes((last) => ({ ...last, [field]: { kind: 'pending' } }));
    setMessages((last) => ({ ...last, [field]: undefined }));
    const others = field !== limitField;
    // The limit's field looks after itself, so nothing else waits for it.
    if (others) setSaving(true);
    const saved = (async () => {
      await before;
      if (turnsOn && limitLost.current) {
        setMessages((last) => ({ ...last, [field]: limitNotSaved }));
        setNotes((last) => ({ ...last, [field]: { kind: 'failed' } }));
        return false;
      }
      const done = await saveNow(field, body, fallback);
      if (field === limitField) limitLost.current = !done;
      if (field === limitField && done)
        setMessages((last) =>
          last[power] === limitNotSaved
            ? { ...last, [power]: undefined }
            : last,
        );
      return done;
    })();
    running.current = saved;
    try {
      return await saved;
    } finally {
      if (running.current === saved) {
        running.current = undefined;
        limitLost.current = false;
      }
      if (others) setSaving(false);
    }
  }
  async function saveNow(
    field: string,
    body: () => ConfigurationBody | Promise<ConfigurationBody>,
    /** For a failure without its own words. A model field says it beside itself. */
    fallback?: string,
  ) {
    const expectedVersion = version.current;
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
        [field]: text === couldNotSave ? fallback : text,
      }));
      setNotes((last) => ({ ...last, [field]: { kind: 'failed' } }));
      // The next save may start before React has shown what this read.
      const now = await refresh();
      version.current = Math.max(
        version.current,
        now?.configuration.version ?? 0,
      );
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
    setEnabled: (enabled: boolean) =>
      save(power, () => ({ enabled }), {
        turnsOn: enabled,
        fallback: enabled
          ? 'Could not turn on AI. Check the model and its provider.'
          : 'Could not turn off AI. Try again.',
      }),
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
