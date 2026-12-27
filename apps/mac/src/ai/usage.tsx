import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { AiTask, RouteInput, RouteOutput } from '@accomplice/contract';
import type { RestClient } from '@accomplice/sdk';
import { Button, ChoiceField, DataTable, TextField } from '@accomplice/ui';
import { taskLabels } from './labels.js';
export function Usage({
  cache,
  client,
  sessionId,
}: {
  cache: QueryClient;
  client: RestClient;
  sessionId: number;
}) {
  const [from, setFrom] = useState(() =>
    new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10),
  );
  const [to, setTo] = useState(() =>
    new Date(Date.now() + 86400000).toISOString().slice(0, 10),
  );
  const [groupBy, setGroup] =
    useState<RouteInput<'getAiUsage', 'query'>['groupBy']>('task');
  const valid = !!from && !!to && from < to;
  const query = useQuery(
    {
      queryKey: ['ai', sessionId, 'usage', from, to, groupBy],
      enabled: valid,
      retry: false,
      refetchInterval: 5000,
      queryFn: ({ signal }) =>
        client.getAiUsage({
          query: { from: from + 'T00:00:00Z', to: to + 'T00:00:00Z', groupBy },
          signal,
        }),
    },
    cache,
  );
  const costLabel = (rows: { currency: string; amount: number }[]) =>
    rows
      .map((row) => row.currency + ' ' + (row.amount / 1e6).toFixed(6))
      .join(', ') || '—';
  const tokens = (
    row: RouteOutput<'getAiUsage'>['items'][number],
    key: 'input' | 'output' | 'cacheRead' | 'cacheWrite',
  ) =>
    row.missing[key] === row.calls
      ? 'Not reported'
      : row.tokens[key] +
        (row.missing[key] ? ' (' + row.missing[key] + ' missing)' : '');
  return (
    <>
      <TextField
        label="From (UTC)"
        type="date"
        value={from}
        onChange={(event) => setFrom(event.target.value)}
      />
      <TextField
        label="Until (UTC, exclusive)"
        type="date"
        value={to}
        onChange={(event) => setTo(event.target.value)}
      />
      <ChoiceField
        label="Group by"
        value={groupBy}
        onValueChange={(value) => setGroup(value as typeof groupBy)}
        options={[
          { value: 'task', label: 'Task' },
          { value: 'profileRevision', label: 'Profile revision' },
        ]}
      />
      {!valid && <p role="status">Choose an end date after the start date.</p>}
      {valid && query.isPending && <p role="status">Loading usage…</p>}
      {query.isError && (
        <p role="status">
          Usage is unavailable.{' '}
          <Button onClick={() => void query.refetch()}>Retry usage</Button>
        </p>
      )}
      {valid &&
        !query.isError &&
        query.data &&
        (query.data.items.length === 0 ? (
          <p role="status">No calls in this period.</p>
        ) : (
          <DataTable label="AI usage">
            <thead>
              <tr>
                {[
                  'Group',
                  'Calls',
                  'Subscription submissions',
                  'Input tokens',
                  'Output tokens',
                  'Cache read',
                  'Cache write',
                  'Reported charge',
                  'Estimate',
                  'Unknown cost',
                  'Local calls',
                ].map((name) => (
                  <th scope="col" key={name}>
                    {name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {query.data.items.map((row) => (
                <tr key={row.id}>
                  <th scope="row">
                    {groupBy === 'task'
                      ? (taskLabels[row.id as AiTask] ?? row.id)
                      : row.profileRevision
                        ? row.profileRevision.name +
                          ' · ' +
                          row.profileRevision.model +
                          ' · Revision ' +
                          row.profileRevision.revisionNumber
                        : row.id}
                  </th>
                  <td>{row.calls}</td>
                  <td>
                    {row.subscription ? (
                      <>
                        <p>
                          {row.subscription.submissions} confirmed ·{' '}
                          {row.subscription.reservations} reservations
                        </p>
                        {!!row.subscription.indeterminate && (
                          <p>
                            {row.subscription.indeterminate} handoffs unknown
                          </p>
                        )}
                        <p>
                          Continuation observed: {row.subscription.continued}
                          {row.subscription.unknownContinuation
                            ? ` · ${row.subscription.unknownContinuation} unknown`
                            : ''}
                        </p>
                        <p>
                          List-price estimate for reported usage:{' '}
                          {row.subscription.listPrice.length
                            ? costLabel(row.subscription.listPrice)
                            : 'Unknown'}
                          {!!row.subscription.listPrice.length &&
                            !!row.subscription.missingEstimate &&
                            ` (${row.subscription.missingEstimate} unknown)`}
                        </p>
                        <p>Actual subscription charge: Unknown</p>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>{tokens(row, 'input')}</td>
                  <td>{tokens(row, 'output')}</td>
                  <td>{tokens(row, 'cacheRead')}</td>
                  <td>{tokens(row, 'cacheWrite')}</td>
                  <td>{costLabel(row.reported)}</td>
                  <td>{costLabel(row.estimated)}</td>
                  <td>{row.unknownCost}</td>
                  <td>
                    {row.localZero
                      ? row.localZero + ' — No per-call charge'
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ))}
    </>
  );
}
