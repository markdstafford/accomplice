import {
  Button,
  Checkbox,
  ChoiceField,
  DetailList,
  DetailListItem,
  Dialog,
  FieldNote,
  SettingsField,
  SettingsTextField,
  Select,
  Skeleton,
  RowPlaceLabel,
  StatePane,
  type FieldFeedback,
} from '@accomplice/ui';
import { ApiError } from '@accomplice/sdk';
import {
  topicLabel,
  topicStatus,
  topicWeight,
  type ProfileSuggestions,
  type RouteInput,
  type RouteOutput,
  type TopicDetail,
  type TopicLabel,
} from '@accomplice/contract';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { ReportGate } from '../profile/editors.js';
import { metadata, useInvalidations, useRead, type Client } from './data.js';

type Patch = Omit<RouteInput<'updateTopic', 'body'>, 'revision'>;
type Summary = RouteOutput<'listTopics'>['topics'][number];
type Page = Pick<TopicDetail, 'assignments' | 'nextCursor'>;
const titleCase = (value: string) => value[0]!.toUpperCase() + value.slice(1);
const choices = (values: readonly string[]) =>
  values.map((value) => ({ value, label: titleCase(value) }));
const computed = 'computed';
const topicOptions = [
  { value: computed, label: 'Use computed weight' },
  ...choices(topicWeight.options),
];
const messageFor = (error: unknown) =>
  error instanceof ApiError && error.code === 'topic_conflict'
    ? 'Topic changed. Reload and review before trying again.'
    : 'Could not save';
const isConflict = (error: unknown) =>
  error instanceof ApiError && error.code === 'topic_conflict';
const identity = () => globalThis.crypto.randomUUID();

export function TopicsSettings({
  client,
  starters = [],
  setup = false,
  report,
}: {
  client: Client;
  starters?: ProfileSuggestions['topicStarters'] | undefined;
  setup?: boolean;
  report?: ReportGate | undefined;
}) {
  const live = useInvalidations(client);
  const [selection, setSelection] = useState<string | undefined>();
  const [saved, setSaved] = useState<ReturnType<typeof metadata>>();
  const focus = useRef(false);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const [pages, setPages] = useState(1);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const loaded = useCallback(
    async (signal: AbortSignal) => {
      // Fill the current list, staying bounded per request, so paging keeps the
      // preceding items available as possible merge destinations.
      let after: string | undefined;
      const topics: Summary[] = [];
      for (let i = 0; i < pages; i++) {
        const page = await client.listTopics({
          query: after ? { after } : {},
          signal,
        });
        topics.push(...page.topics);
        if (!page.nextCursor || i + 1 === pages)
          return { topics, nextCursor: page.nextCursor };
        after = page.nextCursor;
      }
      return { topics, nextCursor: null };
    },
    [client, pages],
  );
  const { value: list, retry } = useRead(
    live.epoch + ':' + pages,
    live.live,
    loaded,
  );
  useEffect(() => {
    if (list.phase === 'ready') setSummaries(list.data.topics);
  }, [list]);
  const selected = selection && selection !== 'new' ? selection : undefined;
  const select = (id?: string) => {
    report?.(id === 'new' ? 'draft' : undefined);
    focus.current = true;
    setSaved(undefined);
    setSelection(id);
  };
  const accept = (detail: TopicDetail) => {
    report?.(undefined);
    focus.current = true;
    setSaved(metadata(detail));
    setSelection(detail.id);
  };
  useEffect(() => {
    if (!selection && focus.current) {
      listHeading.current?.focus();
      focus.current = false;
    }
  }, [selection]);
  if (live.failed)
    return (
      <StatePane
        kind="error"
        title="Topics unavailable"
        detail="Connect to the local service to read topics."
        action={{ label: 'Retry', onClick: live.reconnect }}
      />
    );
  return (
    <>
      {selection === 'new' ? (
        <NewTopic
          client={client}
          ready={live.live}
          epoch={live.epoch}
          starters={starters}
          setup={setup}
          report={report}
          back={() => select()}
          accept={accept}
        />
      ) : selected ? (
        <TopicEditor
          key={selected}
          client={client}
          id={selected}
          initial={saved?.id === selected ? saved : undefined}
          summaries={summaries}
          epoch={live.epoch}
          wording={live.wording}
          live={live.live}
          report={report}
          back={() => select()}
          accept={accept}
        />
      ) : (
        <>
          <h2 tabIndex={-1} ref={listHeading}>
            {setup ? 'What do you own?' : 'Topics'}
          </h2>
          {setup && (
            <p>
              Add topics you’re responsible for and where people discuss them.
            </p>
          )}
          {list.phase === 'loading' ? (
            <Skeleton kind="row" label="Loading topics" />
          ) : list.phase === 'failed' ? (
            <StatePane
              kind="error"
              title="Could not load topics"
              detail="Try requesting the list again."
              action={{ label: 'Retry', onClick: retry }}
            />
          ) : (
            <>
              {list.data.topics.length ? (
                <DetailList label="Personal topics">
                  {list.data.topics.map((topic) => (
                    <DetailListItem
                      key={topic.id}
                      name={topic.name}
                      onActivate={() => select(topic.id)}
                    >
                      <p>{titleCase(topic.status)}</p>
                    </DetailListItem>
                  ))}
                </DetailList>
              ) : (
                <p>No personal topics yet.</p>
              )}
              <Button onClick={() => select('new')}>New topic</Button>
              {list.data.nextCursor && (
                <Button onClick={() => setPages((p) => p + 1)}>
                  More topics
                </Button>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}

function usePeople(client: Client, epoch: number, live: boolean) {
  const read = useCallback(
    async (signal: AbortSignal) => {
      const all: RouteOutput<'listParticipants'>['participants'] = [];
      let after: string | null = null;
      do {
        const page: RouteOutput<'listParticipants'> =
          await client.listParticipants({
            query: after ? { after } : {},
            signal,
          });
        all.push(...page.participants);
        after = page.nextCursor;
      } while (after);
      return all;
    },
    [client],
  );
  return useRead(String(epoch), live, read);
}

function PeoplePicker({
  people,
  selected,
  onChange,
  disabled,
  feedback,
}: {
  people: readonly { id: string; name: string }[];
  selected: readonly { id: string; name: string }[];
  onChange: (ids: string[]) => void;
  disabled: boolean;
  feedback?: FieldFeedback | null;
}) {
  const available = people.filter(
    (person) => !selected.some(({ id }) => id === person.id),
  );
  return (
    <SettingsField label="People" feedback={feedback}>
      {selected.map((person) => (
        <Checkbox
          key={person.id}
          label={person.name}
          checked
          disabled={disabled}
          onCheckedChange={() =>
            onChange(
              selected.filter(({ id }) => id !== person.id).map(({ id }) => id),
            )
          }
        />
      ))}
      <Select
        label="Add people"
        value=""
        placeholder="Choose a participant"
        options={available.map(({ id, name }) => ({ value: id, label: name }))}
        disabled={disabled || !available.length}
        onValueChange={(id) => onChange([...selected.map((p) => p.id), id])}
      />
    </SettingsField>
  );
}

function NewTopic({
  client,
  ready,
  epoch,
  starters,
  setup,
  report,
  back,
  accept,
}: {
  client: Client;
  ready: boolean;
  epoch: number;
  starters: ProfileSuggestions['topicStarters'];
  setup: boolean;
  report?: ReportGate | undefined;
  back: () => void;
  accept: (topic: TopicDetail) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [draft, set] = useState<RouteInput<'createTopic', 'body'>>({
    name: '',
    description: '',
    status: 'active',
    relationship: setup ? ['owner'] : [],
    peopleIds: [],
  });
  const [feedback, say] = useState<FieldFeedback | null>(null);
  const [starter, setStarter] = useState<string>();
  const [created, markCreated] = useState<TopicDetail>();
  const mappingIntent = useRef<
    { id: string; body: RouteInput<'addTopicMapping', 'body'> } | undefined
  >(undefined);
  const saving = useRef(false);
  const action = useRef<{ payload: string; id: string } | undefined>(undefined);
  const people = usePeople(client, epoch, ready);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const save = async (savedTopic = created) => {
    if (saving.current || !ready || !draft.name.trim()) return;
    const visible = people.value.phase === 'ready' ? people.value.data : [];
    const body = {
      ...draft,
      peopleIds:
        draft.peopleIds?.filter((id) => visible.some((p) => p.id === id)) ?? [],
    };
    const payload = JSON.stringify(body);
    if (action.current?.payload !== payload)
      action.current = { payload, id: identity() };
    saving.current = true;
    say({ kind: 'pending' });
    report?.('pending');
    let topic = savedTopic;
    try {
      if (!topic) {
        topic = await client.createTopic({ body, identity: action.current.id });
        markCreated(topic);
      }
      const place = starters.find(({ placeId }) => placeId === starter);
      if (starter) {
        if (!place) throw new Error('Selected channel is no longer available');
        if (!mappingIntent.current) {
          const latest = await client.getTopic({
            params: { topicId: topic.id },
            query: {},
          });
          mappingIntent.current = {
            id: identity(),
            body: {
              revision: latest.revision,
              target: {
                kind: 'place',
                id: place.placeId,
                sourceId: place.sourceId,
              },
            },
          };
        }
        const mapping = await client.addTopicMapping({
          params: { topicId: topic.id },
          identity: mappingIntent.current.id,
          body: mappingIntent.current.body,
        });
        topic = { ...topic, revision: mapping.revision };
      }
      accept(topic);
    } catch (error) {
      if (isConflict(error)) mappingIntent.current = undefined;
      report?.('failed');
      say({
        kind: 'failed',
        detail: topic
          ? 'Topic saved. Could not save the channel mapping.'
          : 'Could not save',
        retry: () => void save(topic),
      });
    } finally {
      saving.current = false;
    }
  };
  const pending = feedback?.kind === 'pending';
  const participants = people.value.phase === 'ready' ? people.value.data : [];
  const locked = pending || !!created;
  const change = (patch: Partial<typeof draft>) => {
    report?.('draft');
    say(null);
    set((old) => ({ ...old, ...patch }));
  };
  return (
    <>
      <h2 ref={heading} tabIndex={-1}>
        New topic
      </h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <SettingsTextField
          label="Name"
          value={draft.name}
          required
          disabled={locked}
          maxLength={128}
          onChange={(event) => change({ name: event.currentTarget.value })}
        />
        <SettingsTextField
          label="Description"
          value={draft.description ?? ''}
          multiline
          disabled={locked}
          maxLength={4000}
          onChange={(event) =>
            change({ description: event.currentTarget.value })
          }
        />
        <ChoiceField
          label="Status"
          value={draft.status}
          options={choices(topicStatus.options)}
          disabled={locked}
          onValueChange={(status) =>
            change({ status: topicStatus.parse(status) })
          }
        />
        <PeoplePicker
          people={participants}
          selected={participants.filter(({ id }) =>
            draft.peopleIds?.includes(id),
          )}
          disabled={locked}
          onChange={(peopleIds) => change({ peopleIds })}
        />
        {setup ? (
          <ChoiceField
            label="Relationship"
            options={choices(topicLabel.options)}
            value={draft.relationship?.[0]}
            disabled={pending || !!created}
            onValueChange={(value) =>
              change({ relationship: [topicLabel.parse(value)] })
            }
          />
        ) : (
          <Relationship
            value={draft.relationship ?? []}
            disabled={pending || !!created}
            onChange={(relationship) => change({ relationship })}
          />
        )}
        <ChoiceField
          label="Suggested channel mapping"
          options={[
            { value: 'none', label: 'No mapping' },
            ...starters.map(({ placeId: value, name: label }) => ({
              value,
              label,
            })),
          ]}
          value={starter ?? 'none'}
          disabled={pending}
          onValueChange={(id) => {
            mappingIntent.current = undefined;
            setStarter(id === 'none' ? undefined : id);
          }}
        />
        <ChoiceField
          label="Weight"
          options={topicOptions}
          value={draft.weightOverride ?? computed}
          disabled={locked}
          onValueChange={(value) =>
            change({
              weightOverride:
                value === computed ? null : topicWeight.parse(value),
            })
          }
        />
        <Button
          type="submit"
          variant={setup ? 'secondary' : 'primary'}
          disabled={pending || !ready || !draft.name.trim()}
        >
          {created ? 'Save channel mapping' : 'Create topic'}
        </Button>
        <Button onClick={back} disabled={pending} variant="ghost">
          {created ? 'Keep topic without mapping' : 'Discard draft'}
        </Button>
        <FieldNote feedback={feedback} />
      </form>
    </>
  );
}

function Relationship({
  value,
  disabled,
  onChange,
  feedback,
}: {
  value: TopicLabel[];
  disabled: boolean;
  onChange: (labels: TopicLabel[]) => void;
  feedback?: FieldFeedback | null;
}) {
  return (
    <SettingsField label="Relationship" feedback={feedback}>
      {topicLabel.options.map((label) => (
        <Checkbox
          key={label}
          label={titleCase(label)}
          checked={value.includes(label)}
          disabled={disabled}
          onCheckedChange={(checked) =>
            onChange(
              checked
                ? [...value, label]
                : value.filter((item) => item !== label),
            )
          }
        />
      ))}
    </SettingsField>
  );
}

type Action = {
  kind: 'archive' | 'merge' | 'delete';
  invoker: HTMLElement | null;
  revision: number;
};
type Write = { field: string; run: () => Promise<void> };
function TopicEditor({
  client,
  id,
  initial,
  summaries,
  epoch,
  wording,
  live,
  report,
  back,
  accept,
}: {
  client: Client;
  id: string;
  initial: ReturnType<typeof metadata> | undefined;
  summaries: readonly Summary[];
  epoch: number;
  wording: number;
  live: boolean;
  report?: ReportGate | undefined;
  back: () => void;
  accept: (detail: TopicDetail) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const archiveFocus = useRef<HTMLButtonElement>(null);
  const restore = useRef<HTMLElement | null>(null);
  const [summary, setSummary] = useState(initial);
  const [draft, setDraft] = useState<Patch>({});
  const [action, setAction] = useState<Action>();
  const [destination, setDestination] = useState<Summary>();
  const [pending, setPending] = useState<string>();
  const [feedback, setFeedback] = useState<{
    field: string;
    note: FieldFeedback;
  }>();
  const [confirmationError, setConfirmationError] = useState<string>();
  const [confirmationIntent, setConfirmationIntent] = useState<Write>();
  const running = useRef(false);
  const [refresh, refreshNow] = useState(0);
  const requested = useRef({ epoch, id, size: 0 });
  if (requested.current.epoch !== epoch || requested.current.id !== id)
    requested.current = { epoch, id, size: 0 };
  const previousPage = useRef<
    { epoch: number; id: string; page: Page } | undefined
  >(undefined);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const size = requested.current.size;
      const first = await client.getTopic({
        params: { topicId: id },
        query: {},
        signal,
      });
      const assignments = [...first.assignments];
      let nextCursor = first.nextCursor;
      while (nextCursor && assignments.length < size && !signal.aborted) {
        const next = await client.getTopic({
          params: { topicId: id },
          query: { after: nextCursor },
          signal,
        });
        if (next.nextCursor === nextCursor) break;
        assignments.push(...next.assignments);
        nextCursor = next.nextCursor;
      }
      const before = previousPage.current;
      const previous =
        before?.epoch === epoch && before.id === id
          ? new Map(before.page.assignments.map((row) => [row.address, row]))
          : undefined;
      return {
        ...first,
        nextCursor,
        assignments: assignments.map((row) => {
          const prior = previous?.get(row.address);
          return prior && JSON.stringify(prior) === JSON.stringify(row)
            ? prior
            : row;
        }),
      };
    },
    // A wording change refetches behind the same safety key. Access loss,
    // unlike cosmetic refresh, uses a new epoch and hides the old page.
    [client, id, epoch, wording],
  );
  const topicState = useRead('topic:' + epoch + ':' + refresh, live, load);
  const authoritative =
    topicState.value.phase === 'ready' ? topicState.value.data : undefined;
  const current =
    authoritative && (!summary || authoritative.revision >= summary.revision)
      ? authoritative
      : summary;
  useEffect(() => {
    if (authoritative)
      setSummary((old) =>
        !old || authoritative.revision >= old.revision
          ? metadata(authoritative)
          : old,
      );
  }, [authoritative]);
  const canEdit = live && !!current && !pending;
  const note = (field: string) =>
    feedback?.field === field ? feedback.note : null;
  const people = usePeople(client, epoch, live);
  const [extras, setExtras] = useState<{
    epoch: number;
    key: string;
    base: TopicDetail | undefined;
    page: Page;
  }>();
  const [paging, setPaging] = useState(false);
  const page =
    extras?.epoch === epoch &&
    extras.key === id &&
    extras.base === authoritative
      ? extras.page
      : authoritative;
  useLayoutEffect(() => {
    previousPage.current = page ? { epoch, id, page } : undefined;
  }, [epoch, id, page]);
  const life = useRef({ epoch, id, live, wording });
  life.current = { epoch, id, live, wording };
  useEffect(() => {
    if (current) heading.current?.focus();
  }, [id, !!current]);
  const run = async (write: Write, confirmation = false) => {
    if (running.current || !live) return;
    running.current = true;
    setPending(write.field);
    report?.('pending');
    if (confirmation) setConfirmationError(undefined);
    else setFeedback({ field: write.field, note: { kind: 'pending' } });
    try {
      await write.run();
      report?.(undefined);
      if (!confirmation)
        setFeedback({
          field: write.field,
          note: { kind: 'saved', at: Date.now() },
        });
    } catch (error) {
      report?.('failed');
      if (confirmation) {
        setConfirmationError(messageFor(error));
        setConfirmationIntent(isConflict(error) ? undefined : write);
      } else
        setFeedback({
          field: write.field,
          note: {
            kind: 'failed',
            detail: messageFor(error),
            ...(!isConflict(error) && { retry: () => void run(write) }),
          },
        });
    } finally {
      running.current = false;
      setPending(undefined);
    }
  };
  const reconcile = (detail: TopicDetail) => {
    setSummary(metadata(detail));
    refreshNow((n) => n + 1);
  };
  const patch = (
    field: keyof Patch,
    value: Patch[keyof Patch],
    old: unknown,
  ) => {
    if (!current || JSON.stringify(value) === JSON.stringify(old) || !canEdit)
      return;
    const body = { revision: current.revision, [field]: value };
    const key = identity();
    setDraft((draft) => ({ ...draft, [field]: value }));
    void run({
      field,
      run: async () => {
        reconcile(
          await client.updateTopic({
            params: { topicId: id },
            body,
            identity: key,
          }),
        );
        setDraft((draft) => {
          const remaining = { ...draft };
          if (remaining[field] === value) delete remaining[field];
          return remaining;
        });
      },
    });
  };
  const start = (kind: Action['kind'], invoker: HTMLElement | null) => {
    if (!current || !canEdit) return;
    setAction({ kind, invoker, revision: current.revision });
    setConfirmationIntent(undefined);
    setConfirmationError(undefined);
    setDestination(undefined);
  };
  const close = () => {
    if (running.current) return;
    restore.current = action?.invoker ?? null;
    setAction(undefined);
  };
  const confirm = () => {
    if (!action || !current || (action.kind === 'merge' && !destination))
      return;
    if (confirmationIntent) {
      void run(confirmationIntent, true);
      return;
    }
    const key = identity();
    const body = { revision: action.revision };
    const params = { topicId: id };
    const write: Write = {
      field: 'confirmation',
      run: async () => {
        if (action.kind === 'archive') {
          const detail = await client.archiveTopic({
            params,
            body,
            identity: key,
          });
          reconcile(detail);
          restore.current = heading.current;
          setAction(undefined);
        } else if (action.kind === 'delete') {
          await client.deleteTopic({ params, body, identity: key });
          setAction(undefined);
          back();
        } else {
          const detail = await client.mergeTopic({
            params: { topicId: destination!.id },
            body: {
              revision: destination!.revision,
              sourceTopicId: id,
              sourceRevision: body.revision,
            },
            identity: key,
          });
          setAction(undefined);
          accept(detail);
        }
      },
    };
    setConfirmationIntent(write);
    void run(write, true);
  };
  const more = async () => {
    if (!page?.nextCursor || paging || !live) return;
    setPaging(true);
    try {
      const next = await client.getTopic({
        params: { topicId: id },
        query: { after: page.nextCursor },
      });
      if (
        life.current.epoch === epoch &&
        life.current.id === id &&
        life.current.wording === wording &&
        life.current.live
      ) {
        requested.current.size =
          page.assignments.length + next.assignments.length;
        setExtras({
          epoch,
          key: id,
          base: authoritative,
          page: {
            assignments: [...page.assignments, ...next.assignments],
            nextCursor: next.nextCursor,
          },
        });
      }
    } catch {
      topicState.retry();
    } finally {
      setPaging(false);
    }
  };
  if (!current)
    return topicState.value.phase === 'failed' ? (
      <StatePane
        kind="error"
        title="Could not load topic"
        detail="The topic may no longer be available."
        action={{ label: 'Retry', onClick: topicState.retry }}
      />
    ) : (
      <Skeleton kind="row" label="Loading topic" />
    );
  const statuses = choices(topicStatus.options);
  return (
    <>
      <Button onClick={back} variant="ghost" disabled={!!pending}>
        Back to topics
      </Button>
      <h2 tabIndex={-1} ref={heading}>
        {current.name}
      </h2>
      {!live && (
        <p role="status">Waiting for the local service to reconnect.</p>
      )}
      {topicState.value.phase === 'failed' && (
        <Button onClick={topicState.retry}>Retry loading details</Button>
      )}
      {feedback?.note.kind === 'failed' && !feedback.note.retry && (
        <Button
          onClick={() => {
            refreshNow((n) => n + 1);
            setFeedback(undefined);
          }}
        >
          Reload topic
        </Button>
      )}
      <SettingsTextField
        label="Name"
        value={draft.name ?? current.name}
        disabled={!canEdit}
        maxLength={128}
        feedback={note('name')}
        onChange={(event) =>
          setDraft({ ...draft, name: event.currentTarget.value })
        }
        onBlur={() => {
          if (draft.name?.trim())
            patch('name', draft.name.trim(), current.name);
        }}
      />
      <SettingsTextField
        label="Description"
        value={draft.description ?? current.description}
        disabled={!canEdit}
        multiline
        maxLength={4000}
        feedback={note('description')}
        onChange={(event) =>
          setDraft({ ...draft, description: event.currentTarget.value })
        }
        onBlur={() => {
          if (draft.description !== undefined)
            patch(
              'description',
              draft.description.trim() ? draft.description : '',
              current.description,
            );
        }}
      />
      <ChoiceField
        label="Status"
        options={statuses}
        value={draft.status ?? current.status}
        disabled={!canEdit}
        feedback={note('status')}
        ref={archiveFocus}
        onValueChange={(status) => {
          if (status === 'archived') start('archive', archiveFocus.current);
          else patch('status', topicStatus.parse(status), current.status);
        }}
      />
      <PeoplePicker
        people={people.value.phase === 'ready' ? people.value.data : []}
        selected={authoritative?.people ?? []}
        disabled={!canEdit || !authoritative}
        feedback={note('peopleIds')}
        onChange={(ids) =>
          patch(
            'peopleIds',
            ids,
            authoritative?.people.map(({ id }) => id),
          )
        }
      />
      {people.value.phase === 'failed' && (
        <Button onClick={people.retry}>Retry loading people</Button>
      )}
      <Relationship
        value={draft.relationship ?? current.relationship}
        disabled={!canEdit}
        feedback={note('relationship')}
        onChange={(next) => patch('relationship', next, current.relationship)}
      />
      <SettingsField label="Topic weights">
        <p>Computed: {titleCase(current.computedWeight)}</p>
        <p>
          Effective: {titleCase(current.effectiveWeight)} ·{' '}
          {current.weightOverride === null
            ? 'Using computed weight'
            : 'Explicit weight'}
        </p>
      </SettingsField>
      <ChoiceField
        label="Weight"
        options={topicOptions}
        value={
          (draft.weightOverride === undefined
            ? current.weightOverride
            : draft.weightOverride) ?? computed
        }
        disabled={!canEdit}
        feedback={note('weightOverride')}
        onValueChange={(value) =>
          patch(
            'weightOverride',
            value === computed ? null : topicWeight.parse(value),
            current.weightOverride,
          )
        }
      />
      <Mappings
        client={client}
        topic={current}
        epoch={epoch + refresh}
        live={live}
        canEdit={canEdit}
        run={(write) => void run(write)}
        feedback={note('mappings')}
        refreshed={() => refreshNow((n) => n + 1)}
      />
      <h3>Assigned conversations</h3>
      {!page ? (
        <Skeleton kind="row" label="Loading assignments" />
      ) : page.assignments.length ? (
        <ul>
          {page.assignments.map(({ address, label, placeLabel, decision }) => (
            <li key={address}>
              <p>
                <bdi>{label ?? 'Conversation'}</bdi>
                {placeLabel && (
                  <>
                    {' '}
                    <RowPlaceLabel>{placeLabel}</RowPlaceLabel>
                  </>
                )}
              </p>
              {[decision.winningBasis, ...decision.otherBases].flatMap(
                (basis, index) =>
                  basis
                    ? [
                        <p key={index}>
                          {basis.kind === 'model' ? 'Model judgment · ' : ''}
                          {basis.reason}
                          {basis.stale ? ' (refresh pending)' : ''}
                        </p>,
                      ]
                    : [],
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No assigned conversations.</p>
      )}
      {page?.nextCursor && (
        <Button onClick={() => void more()} disabled={paging}>
          More assignments
        </Button>
      )}
      <h3>Topic actions</h3>
      <Button
        disabled={!canEdit || current.status === 'archived'}
        onClick={(e) => start('archive', e.currentTarget)}
      >
        Archive
      </Button>
      <Button
        disabled={!canEdit || !summaries.some((item) => item.id !== id)}
        onClick={(e) => start('merge', e.currentTarget)}
      >
        Merge
      </Button>
      <Button
        disabled={!canEdit}
        variant="danger"
        onClick={(e) => start('delete', e.currentTarget)}
      >
        Delete
      </Button>
      <Dialog
        open={!!action}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={
          action?.kind === 'merge'
            ? destination
              ? 'Merge ' + current.name + ' into ' + destination.name
              : 'Choose the surviving topic'
            : action?.kind === 'archive'
              ? 'Archive ' + current.name + '?'
              : 'Delete ' + current.name + '?'
        }
        description={
          action?.kind === 'archive'
            ? 'Assignments and any explicit weight stay.'
            : action?.kind === 'delete'
              ? 'The topic and its assignments are removed. Conversations stay.'
              : destination
                ? destination.name +
                  ' keeps its name, description, status, and people. Choices and mappings carry over.'
                : undefined
        }
        closeLabel="Cancel"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restore.current?.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (running.current) event.preventDefault();
        }}
      >
        {action?.kind === 'merge' && (
          <ChoiceField
            label="Surviving topic"
            options={summaries
              .filter((item) => item.id !== id)
              .map(({ id, name }) => ({ value: id, label: name }))}
            value={destination?.id ?? ''}
            disabled={pending === 'confirmation'}
            onValueChange={(id) => {
              setDestination(summaries.find((item) => item.id === id));
              setConfirmationIntent(undefined);
            }}
          />
        )}
        {confirmationError && <p role="alert">{confirmationError}</p>}
        {confirmationError && !confirmationIntent && (
          <Button
            onClick={() => {
              close();
              refreshNow((n) => n + 1);
            }}
          >
            Reload topic
          </Button>
        )}
        <Button
          onClick={confirm}
          disabled={
            !live ||
            !!pending ||
            (action?.kind === 'merge' && !destination) ||
            (!!confirmationError && !confirmationIntent)
          }
        >
          {pending === 'confirmation'
            ? 'Saving…'
            : 'Confirm ' + (action?.kind ?? '')}
        </Button>
      </Dialog>
    </>
  );
}

function Mappings({
  client,
  topic,
  epoch,
  live,
  canEdit,
  run,
  feedback,
  refreshed,
}: {
  client: Client;
  topic: Pick<TopicDetail, 'id' | 'revision'>;
  epoch: number;
  live: boolean;
  canEdit: boolean;
  run: (write: Write) => void;
  feedback: FieldFeedback | null;
  refreshed: () => void;
}) {
  const id = topic.id;
  const [selected, select] = useState('');
  const load = useCallback(
    async (signal: AbortSignal) => {
      const mappings: RouteOutput<'listTopicMappings'>['mappings'] = [];
      const options: RouteOutput<'listTopicMappingOptions'>['options'] = [];
      let after: string | null = null;
      do {
        const page: RouteOutput<'listTopicMappings'> =
          await client.listTopicMappings({
            params: { topicId: id },
            query: after ? { after } : {},
            signal,
          });
        mappings.push(...page.mappings);
        after = page.nextCursor;
      } while (after);
      do {
        const page: RouteOutput<'listTopicMappingOptions'> =
          await client.listTopicMappingOptions({
            query: { kind: 'slack-channel', ...(after && { after }) },
            signal,
          });
        options.push(...page.options);
        after = page.nextCursor;
      } while (after);
      return { mappings, options };
    },
    [client, id],
  );
  const read = useRead(String(epoch), live, load);
  const data = read.value.phase === 'ready' ? read.value.data : undefined;
  const options =
    data?.options.filter(
      ({ target }) =>
        !data.mappings.some((m) => m.available && m.target.id === target.id),
    ) ?? [];
  const candidate = options.find(({ target }) => target.id === selected);
  const add = () => {
    if (!candidate || !canEdit) return;
    const key = identity();
    const body = { revision: topic.revision, target: candidate.target };
    run({
      field: 'mappings',
      run: async () => {
        await client.addTopicMapping({
          params: { topicId: id },
          body,
          identity: key,
        });
        select('');
        refreshed();
      },
    });
  };
  const remove = (mappingId: string) => {
    const key = identity();
    const body = { revision: topic.revision };
    run({
      field: 'mappings',
      run: async () => {
        await client.deleteTopicMapping({
          params: { topicId: id, mappingId },
          body,
          identity: key,
        });
        refreshed();
      },
    });
  };
  return (
    <>
      <h3>Mappings</h3>
      {read.value.phase === 'loading' ? (
        <Skeleton kind="row" label="Loading mappings" />
      ) : read.value.phase === 'failed' ? (
        <StatePane
          kind="error"
          title="Could not load mappings"
          detail="Try requesting current mappings again."
          action={{ label: 'Retry', onClick: read.retry }}
        />
      ) : (
        <>
          {!data?.mappings.length && <p>No mappings.</p>}
          {data?.mappings.map((mapping) => (
            <SettingsField
              key={mapping.id}
              label={mapping.available ? mapping.label : 'Unavailable mapping'}
            >
              <Button
                variant="secondary"
                onClick={() => remove(mapping.id)}
                disabled={!canEdit}
                aria-label={
                  mapping.available
                    ? 'Remove ' + mapping.label
                    : 'Remove unavailable mapping'
                }
              >
                Remove
              </Button>
            </SettingsField>
          ))}
          <ChoiceField
            label="Slack channel"
            value={candidate ? selected : ''}
            placeholder="Choose a visible channel"
            options={options.map(({ target, label }) => ({
              value: target.id,
              label,
            }))}
            disabled={!canEdit || !options.length}
            onValueChange={select}
          />
          <Button onClick={add} disabled={!canEdit || !candidate}>
            Add mapping
          </Button>
        </>
      )}
      <FieldNote feedback={feedback} />
    </>
  );
}
