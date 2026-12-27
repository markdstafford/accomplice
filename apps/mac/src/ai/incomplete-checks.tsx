import { useEffect, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, DataTable, Dialog, SettingsActions } from '@accomplice/ui';
import type {
  AiCheckKind,
  AiIncompleteCheck,
  RouteOutput,
} from '@accomplice/contract';
import { ApiError } from '@accomplice/sdk';
import type { Session } from '../live/use-live-view.js';
import {
  LiveConversationTimeline,
  type TimelineEnvironment,
} from '../live/conversation-timeline.js';

const checkLabel: Record<AiCheckKind, string> = {
  'new-requests': 'New requests',
  'answered-requests': 'Answered requests',
  attention: 'Attention',
  grouping: 'Grouping',
  search: 'Search',
  topics: 'Topics',
  details: 'Details',
  summary: 'Summary',
  outcome: 'Outcome',
};
const ownerlessLabel = {
  grouping: 'Grouping conversations',
  search: 'Updating search',
  topics: 'Assigning topics',
};
type Status = Omit<AiIncompleteCheck, 'id' | 'conversation' | 'check'>;
const reasonText: Record<Status['reason'], string> = {
  connection: "The AI provider didn't answer.",
  session: "Accomplice couldn't connect to this account.",
  timeout: 'The AI provider took too long to answer.',
  'rate-limited': 'The AI provider is limiting requests.',
  quota: 'Your AI account reached its usage or spending limit.',
  key: 'The AI provider rejected the API key or its permissions.',
  settings: "The AI provider rejected this profile's model or settings.",
  rejected: 'The AI provider rejected this check.',
  refusal: 'The AI provider declined to answer.',
  unreadable: "Accomplice couldn't read the AI provider's answer.",
  'input-too-long': 'This conversation is too long for the current AI profile.',
  truncated: 'The answer is longer than this AI profile allows.',
  interrupted: 'This check stopped before the answer arrived.',
  'service-stopped': 'Accomplice stopped before the answer arrived.',
  'needs-setup': 'This check was waiting for AI setup.',
  'send-unknown': 'The request may have been sent.',
  storage: "Accomplice couldn't save the answer.",
  'attempts-used-up': "Accomplice couldn't finish this check.",
};
const reasonFor = ({ reason, condition }: Status) =>
  condition === 'review'
    ? 'The account or billing settings need review.'
    : reason === 'send-unknown'
      ? reasonText[reason]
      : condition === 'off'
        ? 'AI is off.'
        : condition === 'setup'
          ? 'This check is waiting for AI setup.'
          : reasonText[reason];
function nextStep(row: Status, ownerless: boolean, fixedLimit: boolean) {
  switch (row.condition) {
    case 'off':
      // The reason says it already, unless there is more to say.
      return row.reason === 'send-unknown' ? 'AI is off.' : undefined;
    case 'setup':
      return 'Connect a provider, choose a model, and turn on AI in AI Settings.';
    case 'review':
      return 'Review the connection in AI Settings to continue this check.';
  }
  if (row.reason === 'key')
    return 'Check the key in Endpoints and credentials.';
  if (row.reason === 'settings')
    return 'Check the model and settings in Profiles.';
  switch (row.condition) {
    case 'provider':
      return 'Accomplice will try again when the AI provider is available.';
    case 'diagnostic':
      return 'Accomplice will try again after it tests the connection.';
    case 'storage':
      return 'Accomplice will continue when it can save again.';
    case 'soon':
      return 'Accomplice will try again soon.';
    case 'dated': {
      const at = new Date(row.retryAtMs!);
      const date = at.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
      const time = at.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
      });
      return 'Accomplice will try again on ' + date + ' at ' + time + '.';
    }
    case 'stopped':
      if (row.reason === 'input-too-long')
        return ownerless
          ? 'To check it, choose a profile that accepts longer content.'
          : 'To check it, choose a profile that accepts longer conversations.';
      if (row.reason === 'truncated')
        return fixedLimit
          ? 'To check it, choose a profile that allows longer answers.'
          : 'To check it, raise the output limit in Profiles.';
      return ownerless
        ? 'Accomplice will try again when the content or the AI profile changes.'
        : 'Accomplice will try again when this conversation or the AI profile changes.';
  }
}

function CheckStatus({
  row,
  ownerless = false,
  fixedLimit,
}: {
  row: Status;
  ownerless?: boolean;
  fixedLimit: boolean;
}) {
  const reason = reasonFor(row);
  const next = nextStep(row, ownerless, fixedLimit);
  return (
    <>
      <p>
        {ownerless
          ? reason.replace('This conversation', 'This content')
          : reason}
      </p>
      {next && <p>{next}</p>}
    </>
  );
}

export function CatchingUpNotice() {
  return (
    <p role="status">
      The AI provider is available again. Accomplice is catching up on waiting
      checks.
    </p>
  );
}

export function IncompleteChecks({
  session,
  accessEpoch,
  timeline,
  refreshVersion,
  fixedLimit,
}: {
  session: Session;
  accessEpoch: number;
  timeline?: TimelineEnvironment | undefined;
  refreshVersion: number;
  /** The model this check uses has no output limit the owner can raise. */
  fixedLimit: (check: AiCheckKind) => boolean;
}) {
  const [pages, setPages] = useState<string[]>([]);
  const after = pages.at(-1);
  const visit = useId();
  const previewAbort = useRef<AbortController | undefined>(undefined);
  const [reader, setReader] = useState<RouteOutput<'getItemPreview'>>();
  const checks = useQuery({
    queryKey: [
      'ai',
      session.id,
      'incomplete-checks',
      visit,
      accessEpoch,
      refreshVersion,
      after,
    ],
    queryFn: ({ signal }) =>
      session.client.listAiIncompleteChecks({
        query: after ? { after } : {},
        signal,
      }),
    refetchInterval: 1000,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
  useEffect(() => () => previewAbort.current?.abort(), []);
  useEffect(() => {
    if (
      after &&
      (checks.data?.items.length === 0 ||
        (checks.error instanceof ApiError && checks.error.status === 400))
    )
      setPages([]);
  }, [after, checks.data, checks.error]);
  function open(item: AiIncompleteCheck) {
    previewAbort.current?.abort();
    const abort = new AbortController();
    previewAbort.current = abort;
    void session.client
      .getItemPreview({
        params: { id: item.conversation.id },
        query: { view: 'local-all' },
        signal: abort.signal,
      })
      .then((result) => {
        if (!abort.signal.aborted && result.itemRef.id === item.conversation.id)
          setReader(result);
      })
      .catch(() => {
        if (!abort.signal.aborted) void checks.refetch();
      });
  }
  const data = checks.isError ? undefined : checks.data;
  return (
    <section aria-labelledby={visit}>
      <h3 id={visit}>Incomplete checks</h3>
      {checks.isError ? (
        <>
          <p role="status">Accomplice couldn't load incomplete checks.</p>
          <Button onClick={() => void checks.refetch()}>Try again</Button>
        </>
      ) : !data ? (
        <p role="status">Loading incomplete checks…</p>
      ) : !data.items.length && !data.other.length ? (
        <p role="status">No incomplete checks.</p>
      ) : (
        <>
          {!!data.items.length && (
            <DataTable label="Incomplete checks" fields>
              <thead>
                <tr>
                  <th scope="col">Conversation</th>
                  <th scope="col">Check</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item, index) => {
                  const labelId = visit + '-' + index;
                  return (
                    <tr key={item.id}>
                      <td>
                        <p id={labelId}>{item.conversation.label}</p>
                        <Button
                          aria-describedby={labelId}
                          disabled={!timeline}
                          onClick={() => open(item)}
                        >
                          Open conversation
                        </Button>
                      </td>
                      <td>{checkLabel[item.check]}</td>
                      <td>
                        <CheckStatus
                          row={item}
                          fixedLimit={fixedLimit(item.check)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </DataTable>
          )}
          {(after || data.next) && (
            <SettingsActions>
              <Button
                disabled={!after}
                onClick={() => setPages((p) => p.slice(0, -1))}
              >
                Previous
              </Button>
              <Button
                disabled={!data.next}
                onClick={() => data.next && setPages((p) => [...p, data.next!])}
              >
                Next
              </Button>
            </SettingsActions>
          )}
          {!!data.other.length && (
            <>
              <h4>Other incomplete checks</h4>
              {data.other.map((item) => (
                <div key={JSON.stringify(item)}>
                  <p>{ownerlessLabel[item.check]}</p>
                  <CheckStatus
                    row={item}
                    ownerless
                    fixedLimit={fixedLimit(item.check)}
                  />
                </div>
              ))}
            </>
          )}
        </>
      )}
      {timeline && reader && (
        <Dialog
          open
          title={reader.title}
          closeLabel="Close"
          onOpenChange={(open) => {
            if (!open) setReader(undefined);
          }}
        >
          <LiveConversationTimeline
            preview={reader}
            timeline={timeline}
            session={session}
            conversationKey={'conversation:' + reader.itemRef.id}
            withdrawnAt={undefined}
            admittedProfileEpoch={undefined}
            interactive={false}
            isCurrent={() => !previewAbort.current?.signal.aborted}
            failed={() => setReader(undefined)}
          />
        </Dialog>
      )}
    </section>
  );
}
