import {
  Button,
  Checkbox,
  ChoiceField,
  SettingsField,
  SettingsTextField,
  Skeleton,
  StatePane,
  Tag,
  type FieldFeedback,
} from '@accomplice/ui';
import type { Profile, ProfileSuggestions, Source } from '@accomplice/contract';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import type { Session } from '../live/use-live-view.js';
import { TopicsSettings } from '../topics/settings.js';

export type EditorGate = 'pending' | 'failed' | 'draft' | undefined;
export type ReportGate = (gate: EditorGate) => void;
export type ProfileContext = {
  session: Session;
  accessEpoch: number;
  held?: boolean;
  accessRetry?: (() => void) | undefined;
  report?: ReportGate | undefined;
};

const originLabels = { source: 'Source', inference: 'Inference', user: 'User' };

function useProfile({ session, accessEpoch, held }: ProfileContext) {
  return useQuery({
    queryKey: ['profile', session.id, accessEpoch],
    queryFn: ({ signal }) => session.client.getProfile({ signal }),
    enabled: !held,
    retry: false,
    staleTime: 0,
  });
}

export function useProfileSuggestions(
  { session, accessEpoch, held }: ProfileContext,
  enabled = true,
) {
  return useQuery({
    queryKey: ['profile-suggestions', session.id, accessEpoch],
    queryFn: ({ signal }) => session.client.getProfileSuggestions({ signal }),
    enabled: enabled && !held,
    retry: false,
    refetchInterval: ({ state }) =>
      state.data?.history.status === 'complete' ||
      state.data?.history.status === 'limited'
        ? false
        : 5000,
  });
}

function useSave(refresh: () => Promise<unknown>, report?: ReportGate) {
  const running = useRef(false);
  const [feedback, setFeedback] = useState<FieldFeedback | null>(null);
  async function write(
    run: (identity: string) => Promise<void>,
    id = crypto.randomUUID(),
  ) {
    if (running.current) return;
    running.current = true;
    report?.('pending');
    setFeedback({ kind: 'pending' });
    try {
      await run(id);
      await refresh();
      setFeedback({ kind: 'saved', at: Date.now() });
      report?.(undefined);
    } catch {
      setFeedback({ kind: 'failed', retry: () => void write(run, id) });
      report?.('failed');
    } finally {
      running.current = false;
    }
  }
  function discard() {
    setFeedback(null);
    report?.(undefined);
    void refresh();
  }
  return { feedback, write, discard, pending: feedback?.kind === 'pending' };
}

type Option = { value: string; label: string };
function Picker({
  title,
  suggestions,
  searchLabel,
  search,
  setSearch,
  results,
  fetching,
  failed,
  disabled,
  onSelect,
}: {
  title: string;
  suggestions: Option[];
  searchLabel: string;
  search: string;
  setSearch(value: string): void;
  results: Option[];
  fetching: boolean;
  failed: boolean;
  disabled: boolean;
  onSelect(id: string): void;
}) {
  const options = search.trim() ? results : suggestions;
  return (
    <>
      <SettingsTextField
        label={searchLabel}
        value={search}
        maxLength={128}
        disabled={disabled}
        onChange={(event) => setSearch(event.currentTarget.value)}
      />
      <ChoiceField
        label={title}
        value=""
        options={options}
        disabled={disabled || !options.length || (fetching && !!search.trim())}
        onValueChange={onSelect}
      />
      <p role="status">
        {search.trim()
          ? failed
            ? 'Could not search. Change the search and try again.'
            : fetching
              ? 'Searching…'
              : options.length
                ? ''
                : 'No matches.'
          : ''}
      </p>
    </>
  );
}

type Person = Profile['vips'][number];
export function PeopleEditor({
  kind,
  ...context
}: ProfileContext & { kind: 'manager' | 'vip' }) {
  const { session, accessEpoch, report } = context;
  const client = session.client;
  const profile = useProfile(context);
  const suggestions = useProfileSuggestions(context);
  const [search, setSearch] = useState('');
  const [after, setAfter] = useState<string>();
  const matches = useQuery({
    queryKey: ['profile-people', session.id, accessEpoch, search, after],
    enabled: !context.held && !!search.trim(),
    queryFn: ({ signal }) =>
      client.listParticipants({
        query: { picker: 'profile', search, ...(after ? { after } : {}) },
        signal,
      }),
    retry: false,
  });
  const save = useSave(profile.refetch, report);
  const change = (participantId: string, present = true) =>
    void save.write(async (identity) => {
      if (kind === 'manager')
        await client.putProfileManager({ body: { participantId }, identity });
      else if (present)
        await client.addProfileVip({ params: { participantId }, identity });
      else
        await client.removeProfileVip({ params: { participantId }, identity });
    });
  if (context.accessRetry)
    return (
      <StatePane
        kind="error"
        title="Could not check profile access"
        detail="Slack choices are hidden until access is checked."
        action={{ label: 'Retry', onClick: context.accessRetry }}
      />
    );
  if (context.held)
    return <Skeleton kind="row" label="Checking Slack access" />;
  if (profile.isError)
    return (
      <StatePane
        kind="error"
        title="Could not load profile"
        detail="Try reading your saved profile again."
        action={{ label: 'Retry', onClick: () => void profile.refetch() }}
      />
    );
  if (!profile.data) return <Skeleton kind="row" label="Loading profile" />;

  const { manager, vips } = profile.data;
  const excluded = new Set(
    kind === 'manager'
      ? [manager?.participantId]
      : vips
          .filter(({ state }) => state === 'present')
          .map(({ participantId }) => participantId),
  );
  const options = (
    people: { participantId: string; name: string }[] | undefined,
  ): Option[] =>
    (people ?? [])
      .filter(({ participantId }) => !excluded.has(participantId))
      .map(({ participantId: value, name: label }) => ({ value, label }));
  const personTag = (person: Person) => (
    <Tag>{originLabels[person.origin]}</Tag>
  );
  const found = matches.isError
    ? []
    : matches.data?.participants
        .filter((p) => p.kind === 'person' && !p.self)
        .map(({ id, name }) => ({ participantId: id, name }));
  return (
    <>
      <SettingsField
        label={kind === 'manager' ? 'Manager' : 'VIPs'}
        feedback={save.feedback}
      >
        {kind === 'manager' ? (
          manager ? (
            <p>
              {manager.name} {personTag(manager)}
            </p>
          ) : (
            <p>No manager selected.</p>
          )
        ) : vips.length ? (
          vips.map((person) => (
            <div key={person.participantId}>
              <Checkbox
                label={person.name}
                checked={person.state === 'present'}
                disabled={save.pending}
                onCheckedChange={(checked) =>
                  change(person.participantId, checked === true)
                }
              />
              {person.state === 'removed' && <span>Removed by you </span>}
              {personTag(person)}
            </div>
          ))
        ) : (
          <p>No VIPs selected.</p>
        )}
        {save.feedback?.kind === 'failed' && (
          <Button variant="ghost" onClick={save.discard}>
            Discard attempted change
          </Button>
        )}
      </SettingsField>
      <Picker
        title={kind === 'manager' ? 'Select manager' : 'Add VIP'}
        searchLabel="Search Slack people"
        search={search}
        setSearch={(value) => {
          setSearch(value);
          setAfter(undefined);
        }}
        suggestions={options(
          suggestions.isError ? undefined : suggestions.data?.people,
        )}
        results={options(found)}
        fetching={matches.isFetching}
        failed={matches.isError}
        disabled={save.pending}
        onSelect={change}
      />
      {search.trim() && !matches.isError && matches.data?.nextCursor && (
        <Button onClick={() => setAfter(matches.data!.nextCursor!)}>
          More people
        </Button>
      )}
    </>
  );
}

export function ImportantChannels({
  source,
  openSlack,
  ...context
}: ProfileContext & { source?: Source | undefined; openSlack?: () => void }) {
  const { session, accessEpoch, report } = context;
  const client = session.client;
  const profile = useProfile(context);
  const connected = source?.status === 'connected';
  const available =
    connected &&
    !context.held &&
    !source.health.accessIssue &&
    !source.health.accessCheckPending;
  const suggestions = useProfileSuggestions(context, available);
  const [search, setSearch] = useState('');
  const [after, setAfter] = useState<string>();
  const matches = useQuery({
    queryKey: [
      'profile-channels',
      session.id,
      accessEpoch,
      source?.id,
      search,
      after,
    ],
    enabled: available && !!search.trim(),
    queryFn: ({ signal }) =>
      client.listTopicMappingOptions({
        query: { kind: 'slack-channel', search, ...(after ? { after } : {}) },
        signal,
      }),
    retry: false,
  });
  const save = useSave(profile.refetch, report);
  const important =
    profile.isError || !available
      ? []
      : (profile.data?.importantChannels.filter(
          ({ sourceId }) => sourceId === source?.id,
        ) ?? []);
  const selected = new Set(important.map(({ placeId }) => placeId));
  const found = matches.isError
    ? []
    : (matches.data?.options ?? []).map(({ target, label: name }) => ({
        placeId: target.id,
        name,
      }));
  const options = (places: { placeId: string; name: string }[] | undefined) =>
    (places ?? [])
      .filter(({ placeId }) => !selected.has(placeId))
      .map(({ placeId: value, name: label }) => ({ value, label }));
  const history: ProfileSuggestions['history']['status'] | undefined =
    suggestions.data?.history.status ?? source?.health.history.status;
  const change = (placeId: string, present = true) =>
    void save.write(async (identity) => {
      if (present)
        await client.addImportantPlace({ params: { placeId }, identity });
      else await client.removeImportantPlace({ params: { placeId }, identity });
    });
  if (!connected)
    return (
      <>
        <p>Channel search needs a Slack connection.</p>
        {openSlack && (
          <Button variant="ghost" onClick={openSlack}>
            Go to Connect Slack
          </Button>
        )}
      </>
    );
  if (context.accessRetry)
    return (
      <StatePane
        kind="error"
        title="Could not check channel access"
        detail="Saved choices are unchanged."
        action={{ label: 'Retry', onClick: context.accessRetry }}
      />
    );
  if (!available)
    return (
      <p role="status">
        Channel choices are hidden while Slack access is checked.
      </p>
    );
  return (
    <>
      <SettingsField label="Important channels" feedback={save.feedback}>
        {important.map(({ placeId, name, origin }) => (
          <div key={placeId}>
            <Checkbox
              label={name}
              checked
              disabled={save.pending}
              onCheckedChange={() => change(placeId, false)}
            />
            <Tag>{originLabels[origin]}</Tag>
          </div>
        ))}
        {profile.isError && (
          <Button onClick={() => void profile.refetch()}>
            Retry saved channels
          </Button>
        )}
        {save.feedback?.kind === 'failed' && (
          <Button variant="ghost" onClick={save.discard}>
            Discard attempted change
          </Button>
        )}
      </SettingsField>
      <Picker
        title="Add important channel"
        searchLabel="Search Slack channels"
        search={search}
        setSearch={(value) => {
          setSearch(value);
          setAfter(undefined);
        }}
        suggestions={options(
          suggestions.isError ? undefined : suggestions.data?.channels,
        )}
        results={options(found)}
        fetching={matches.isFetching}
        failed={matches.isError}
        disabled={save.pending}
        onSelect={change}
      />
      {search.trim() && !matches.isError && matches.data?.nextCursor && (
        <Button onClick={() => setAfter(matches.data!.nextCursor!)}>
          More channels
        </Button>
      )}
      {suggestions.isError ? (
        <Button onClick={() => void suggestions.refetch()}>
          Retry suggestions
        </Button>
      ) : (
        !suggestions.data?.channels.length && (
          <p role="status">
            {history === 'loading' || history === 'not-started'
              ? 'Suggestions will appear as history loads.'
              : suggestions.isFetching
                ? 'Loading suggestions…'
                : 'No channel suggestions yet.'}
          </p>
        )
      )}
    </>
  );
}

export function ProfileSettings({
  getStarted,
  ...context
}: ProfileContext & { getStarted(): void }) {
  const suggestions = useProfileSuggestions(context);
  const gates = useRef<
    Partial<Record<'manager' | 'vip' | 'topics', EditorGate>>
  >({});
  const report =
    (section: 'manager' | 'vip' | 'topics'): ReportGate =>
    (gate) => {
      gates.current[section] = gate;
      const states = Object.values(gates.current);
      context.report?.(
        states.includes('pending')
          ? 'pending'
          : states.includes('failed')
            ? 'failed'
            : states.includes('draft')
              ? 'draft'
              : undefined,
      );
    };
  return (
    <>
      <Button variant="ghost" onClick={getStarted}>
        Get started
      </Button>
      <PeopleEditor {...context} report={report('manager')} kind="manager" />
      <PeopleEditor {...context} report={report('vip')} kind="vip" />
      <TopicsSettings
        client={context.session.client}
        starters={suggestions.isError ? [] : suggestions.data?.topicStarters}
        report={report('topics')}
      />
    </>
  );
}
