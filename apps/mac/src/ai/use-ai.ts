import type { AiModel, RouteInput } from '@accomplice/contract';
import {
  ApiError,
  InvalidReplyError,
  TransportError,
  type RestClient,
} from '@accomplice/sdk';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { retryContentRead } from '../connection/async.js';
import { connectionHealthKey, type AiHealth } from '../shell/problems.js';
import type { Session } from '../live/use-live-view.js';
import type { Connection } from './labels.js';
import type { Catalog } from './providers.js';

async function readSettings(
  client: RestClient,
  counts: boolean,
  signal: AbortSignal,
) {
  const [configuration, connections, profiles, endpoints] = await Promise.all([
    client.getAiConfiguration({ signal }),
    client.listAiConnections({
      ...(counts && { query: { detail: 'settings' as const } }),
      signal,
    }),
    client.listAiProfiles({ signal }),
    client.listAiEndpoints({ signal }),
  ]);
  return {
    configuration,
    connections: connections.items,
    dailyLimit: connections.dailyLimit,
    waitingConversations: connections.waitingConversations,
    waitingForGrouping: connections.waitingForGrouping,
    profiles: profiles.items,
    endpoints: endpoints.items,
  };
}
export type AiData = Awaited<ReturnType<typeof readSettings>>;
export type Refresh = () => Promise<AiData | undefined>;

/** Every model of every provider, read a page at a time. */
async function readCatalog(
  client: RestClient,
  signal: AbortSignal,
): Promise<Catalog> {
  const models: AiModel[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await client.listAiModels({
      query: { limit: '100', ...(after && { after }) },
      signal,
    });
    models.push(...page.items.filter(({ type }) => type === 'language'));
    if (page.next === null)
      return {
        models,
        read: new Set(
          page.lists
            .filter(({ checkedAtMs }) => checkedAtMs !== null)
            .map(({ connectionId }) => connectionId),
        ),
      };
    after = page.next;
  }
}

/** Something started here or in a browser has yet to finish. */
const outstanding = ({ signIn, health }: Connection) =>
  signIn?.state === 'waiting' || !!health?.checking;

/** What the AI pages show, and a way to read it again after a change. */
export function useAi({
  session,
  healthy,
  cache,
  counts = true,
}: {
  session: Session | undefined;
  healthy: boolean;
  cache: QueryClient;
  /** Also count the work that waits. */
  counts?: boolean;
}) {
  const client = session?.client;
  const enabled = healthy && !!client;
  const page = ['ai', session?.id, 'page', counts];
  const settings = useQuery(
    {
      queryKey: page,
      enabled,
      queryFn: async ({ signal }) => {
        const data = await retryContentRead(
          signal,
          (signal) => readSettings(client!, counts, signal),
          2,
        );
        // The toolbar and the banner know at once what changed here.
        // Its own read may have started before, so that one is dropped.
        const health = connectionHealthKey(session?.id);
        await cache.cancelQueries({ queryKey: health });
        const { connections, dailyLimit } = data;
        cache.setQueryData<AiHealth>(health, { connections, dailyLimit });
        return data;
      },
      refetchInterval: ({ state }) =>
        state.data?.connections.some(outstanding) ? 1000 : 5000,
      refetchOnWindowFocus: 'always',
      retry: false,
    },
    cache,
  );
  // A provider's list belongs to its current key, account and address.
  const listed = settings.data?.connections
    .filter(({ state }) => state === 'active')
    .map(({ id, version }) => id + ':' + version);
  const catalog = useQuery(
    {
      queryKey: ['ai', session?.id, 'catalog', listed],
      enabled: enabled && !!listed,
      queryFn: ({ signal }) =>
        retryContentRead(signal, (signal) => readCatalog(client!, signal), 2),
      refetchInterval: ({ state }) =>
        settings.data?.connections.some(
          ({ id, state: status, reason }) =>
            status === 'active' && !reason && !state.data?.read.has(id),
        )
          ? 5000
          : false,
      retry: false,
      placeholderData: (last) => last,
    },
    cache,
  );
  return {
    settings,
    catalog,
    /** Reads again. The answer is there before React has shown it. */
    refresh: async () => {
      await cache.invalidateQueries({ queryKey: ['ai', session?.id] });
      return cache.getQueryData<AiData>(page);
    },
  };
}

type ActionBody = RouteInput<'changeAiConnection', 'body'>;
export type ConnectionAction = ActionBody extends infer A
  ? A extends ActionBody
    ? Omit<A, 'expectedVersion'>
    : never
  : never;
/** Applies to the version the owner saw, so newer values are never replaced. */
export const changeConnection = (
  client: RestClient,
  { id, version }: Pick<Connection, 'id' | 'version'>,
  action: ConnectionAction,
) =>
  client.changeAiConnection({
    params: { id },
    body: { ...action, expectedVersion: version } as ActionBody,
  });

export const isConflict = (error: unknown) =>
  error instanceof ApiError && error.code === 'ai_edit_conflict';
export const settingsChanged =
  'Settings changed. Review the current values before trying again.';
export const couldNotSave = 'Could not save. Try again.';
export const isKeyRejected = (error: unknown) =>
  error instanceof ApiError && error.code === 'ai_key_rejected';
export function failureText(
  error: unknown,
  /** Whose key it was, and what to look at when they don't answer. */
  { who = 'This provider', where = 'your connection' } = {},
) {
  if (isConflict(error)) return settingsChanged;
  if (isKeyRejected(error)) return `${who} didn't accept this key.`;
  if (error instanceof ApiError && error.code === 'ai_provider_unanswered')
    return `${who} isn't answering. Check ${where}, then try again.`;
  if (error instanceof ApiError && error.code === 'ai_account_connected')
    return 'This account is already connected.';
  return error instanceof TransportError || error instanceof InvalidReplyError
    ? 'Could not confirm the change. Review the current values before trying again.'
    : couldNotSave;
}
