import { useQuery, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { AiTask, RouteInput, RouteOutput } from '@accomplice/contract';
import type { RestClient } from '@accomplice/sdk';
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
      <label>
        From (UTC){' '}
        <input
          type="date"
          value={from}
          onChange={(event) => setFrom(event.target.value)}
        />
      </label>
      <label>
        Until (UTC, exclusive){' '}
        <input
          type="date"
          value={to}
          onChange={(event) => setTo(event.target.value)}
        />
      </label>
      <label>
        Group by{' '}
        <select
          value={groupBy}
          onChange={(event) => setGroup(event.target.value as typeof groupBy)}
        >
          <option value="task">Task</option>
          <option value="profileRevision">Profile revision</option>
        </select>
      </label>
      {!valid && <p role="status">Choose an end date after the start date.</p>}
      {valid && query.isPending && <p role="status">Loading usage…</p>}
      {query.isError && (
        <p role="status">
          Usage is unavailable.{' '}
          <button onClick={() => void query.refetch()}>Retry usage</button>
        </p>
      )}
      {valid &&
        !query.isError &&
        query.data &&
        (query.data.items.length === 0 ? (
          <p role="status">No calls in this period.</p>
        ) : (
          <table aria-label="AI usage">
            <thead>
              <tr>
                {[
                  'Group',
                  'Calls',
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
          </table>
        ))}
    </>
  );
}
