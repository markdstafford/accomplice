import type { RestClient } from '@accomplice/sdk';
import {
  Button,
  Checkbox,
  Confirmation,
  DetailEntry,
  DetailLine,
  DetailList,
  IconButton,
  Menu,
  SecretField,
  SettingsActions,
  SettingsTextField,
  viewIcons,
} from '@accomplice/ui';
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { focusAvailable } from '../shell/focus.js';
import {
  companies,
  ConnectForm,
  SignInWait,
  signInResult,
  type Company,
} from './connect-form.js';
import type { Connection } from './labels.js';
import {
  activeConnections,
  billingLine,
  disconnectEffect,
  heldRequest,
  isSubscription,
  providerNames,
  providerStop,
  type Catalog,
  type Choices,
  type Endpoints,
  type ProviderNames,
  type Repair,
} from './providers.js';
import {
  changeConnection,
  failureText,
  isConflict,
  settingsChanged,
  type ConnectionAction,
} from './use-ai.js';

type Editing = { id: string; what: 'models' | 'key' | 'review' };

/** What is under way for each provider, shared by its entry and its warning. */
export function useProviders({
  client,
  connections,
  refresh,
}: {
  client: RestClient;
  connections: readonly Connection[];
  refresh: () => Promise<unknown>;
}) {
  const [editing, setEditing] = useState<Editing>();
  const [company, setCompany] = useState<Company>();
  const [busy, setBusy] = useState<readonly string[]>([]);
  const [failures, setFailures] = useState<Partial<Record<string, string>>>({});
  const list = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const note = (id: string, failure?: string) =>
    setFailures((last) => ({ ...last, [id]: failure }));
  /** The updated connection, or nothing when it could not be changed. */
  async function run(connection: Connection, action: ConnectionAction) {
    const { id } = connection;
    setBusy((last) => [...last, id]);
    note(id);
    try {
      const changed = await changeConnection(client, connection, action);
      await refresh();
      return changed;
    } catch (error) {
      note(id, failureText(error));
      await refresh();
      return isConflict(error) ? ('conflict' as const) : undefined;
    } finally {
      setBusy((last) => last.filter((item) => item !== id));
    }
  }
  const focusEditor = () =>
    editor.current?.querySelector<HTMLElement>('input, button')?.focus();
  const focusEntry = (id: string) =>
    focusAvailable(
      [
        ...(list.current?.querySelectorAll<HTMLElement>('[data-provider]') ??
          []),
      ].find((node) => node.dataset.provider === id),
    );
  function edit(next?: Editing) {
    if (next) setCompany(undefined);
    setEditing(next);
    if (next && next.id === editing?.id && next.what === editing.what)
      focusEditor();
  }
  function repair(connection: Connection, action: Repair) {
    const { id } = connection;
    switch (action) {
      case 'replace-key':
        return edit({ id, what: 'key' });
      case 'review':
        return edit({ id, what: 'review' });
      case 'sign-in':
      case 'check':
      case 'retry':
        void run(connection, {
          action: action === 'sign-in' ? 'sign-in-again' : 'recheck',
        }).then(() => {
          // The button that was used is gone or was turned off meanwhile.
          if (document.activeElement === document.body) focusEntry(id);
        });
    }
  }
  return {
    client,
    refresh,
    connections,
    editing,
    edit,
    company,
    setCompany(next?: Company) {
      setEditing(undefined);
      setCompany(next);
    },
    busy,
    failures,
    note,
    run,
    repair,
    list,
    editor,
    focusEditor,
    focusEntry,
  };
}
export type Providers = ReturnType<typeof useProviders>;

const repairLabels = {
  'sign-in': ['Sign in again…', 'Waiting…'],
  'replace-key': ['Replace key…', 'Saving…'],
  check: ['Check connection', 'Checking…'],
  review: ['Review…', 'Saving…'],
  retry: ['Try now', 'Trying…'],
} as const;

/** The same button in a provider's entry and in its warning. */
export function RepairButton({
  providers,
  connection,
  repair,
}: {
  providers: Providers;
  connection: Connection;
  repair: Repair;
}) {
  if (!repair) return null;
  const busy =
    providers.busy.includes(connection.id) ||
    (repair === 'sign-in'
      ? connection.signIn?.state === 'waiting' ||
        connection.signIn?.state === 'confirm'
      : !!connection.health?.checking);
  return (
    <Button
      disabled={busy}
      onClick={() => providers.repair(connection, repair)}
    >
      {repairLabels[repair][busy ? 1 : 0]}
    </Button>
  );
}

/** An editor inside an entry. Opening it moves the keyboard into it. */
function Inline({
  editor,
  children,
}: {
  editor: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  useEffect(() => {
    editor.current?.querySelector<HTMLElement>('input, button')?.focus();
  }, [editor]);
  return <div ref={editor}>{children}</div>;
}

function EditorActions({
  busy,
  label = 'Save',
  disabled = false,
  cancel,
}: {
  busy: boolean;
  label?: string;
  disabled?: boolean;
  cancel: () => void;
}) {
  return (
    <SettingsActions>
      <Button type="submit" variant="primary" disabled={busy || disabled}>
        {busy ? 'Saving…' : label}
      </Button>
      <Button onClick={cancel}>Cancel</Button>
    </SettingsActions>
  );
}

function ModelNames({
  names,
  busy,
  save,
  cancel,
}: {
  names: readonly string[];
  busy: boolean;
  save: (names: string[]) => void;
  cancel: () => void;
}) {
  const [text, setText] = useState(() => names.join(', '));
  return (
    <form
      aria-label="Edit models"
      onSubmit={(event) => {
        event.preventDefault();
        save([
          ...new Set(
            text
              .split(',')
              .map((name) => name.trim())
              .filter(Boolean),
          ),
        ]);
      }}
    >
      <p>Enter model names separated by commas.</p>
      <SettingsTextField
        label="Models"
        value={text}
        disabled={busy}
        onChange={(event) => setText(event.target.value)}
      />
      <EditorActions busy={busy} cancel={cancel} />
    </form>
  );
}

function NewKey({
  busy,
  error,
  save,
  cancel,
}: {
  busy: boolean;
  error: string | undefined;
  save: (secret: string) => void;
  cancel: () => void;
}) {
  return (
    <form
      aria-label="Replace key"
      onSubmit={(event) => {
        event.preventDefault();
        save(String(new FormData(event.currentTarget).get('key')));
      }}
    >
      <SecretField
        label="New API key"
        name="key"
        required
        disabled={busy}
        error={error}
      />
      <EditorActions busy={busy} cancel={cancel} />
    </form>
  );
}

function Review({
  busy,
  save,
  cancel,
}: {
  busy: boolean;
  save: () => void;
  cancel: () => void;
}) {
  const [reviewed, setReviewed] = useState(false);
  return (
    <form
      aria-label="Review held request"
      onSubmit={(event) => {
        event.preventDefault();
        if (reviewed) save();
      }}
    >
      <p>{heldRequest}</p>
      <p>
        Review the account and billing settings before continuing. Signing in
        again does not clear this hold. A retry may use your allowance again.
      </p>
      <Checkbox
        label="I reviewed the account and billing settings."
        checked={reviewed}
        disabled={busy}
        onCheckedChange={setReviewed}
      />
      <EditorActions
        busy={busy}
        label="Acknowledge and resume"
        disabled={!reviewed}
        cancel={cancel}
      />
    </form>
  );
}

const login = (account: string) => account.split(' · ')[0]!;
/** Signing in again found someone else. Nothing changes until this is said. */
function OtherAccount({
  providers,
  connection,
}: {
  providers: Providers;
  connection: Connection;
}) {
  const { signIn, account } = connection;
  const [answered, setAnswered] = useState<string>();
  if (signIn?.state !== 'confirm' || !signIn.account) return null;
  // Two organizations can share a sign-in. Then only the full names differ.
  const same = account !== null && login(account) === login(signIn.account);
  const found = same ? signIn.account : login(signIn.account);
  const current = account && (same ? account : login(account));
  function answer(action: 'confirm-account' | 'cancel-sign-in') {
    const { attempt } = signIn!;
    setAnswered(attempt);
    void providers.run(connection, { action, attempt }).then((changed) => {
      if (!changed || changed === 'conflict') setAnswered(undefined);
    });
  }
  return (
    <Confirmation
      open={answered !== signIn.attempt}
      onOpenChange={(open) => {
        if (!open) answer('cancel-sign-in');
      }}
      title={`Use ${found} instead?`}
      description={[
        `You signed in as ${found}.`,
        ...(current ? [`This provider uses ${current}.`] : []),
        'If you switch, your messages go to the new account.',
      ].join(' ')}
      confirmLabel="Use this account"
      confirm={() => answer('confirm-account')}
      restoreFocus={() => providers.focusEntry(connection.id)}
    />
  );
}

function Entry({
  providers,
  connection,
  names,
  choices,
  configurationVersion,
  endpoints,
  catalog,
  now,
  gone,
}: ListProps & {
  connection: Connection;
  names: ProviderNames;
  now: number;
  /** Focus has nowhere to go once this entry is gone. */
  gone: () => void;
}) {
  const { id, signIn, capabilities, version } = connection;
  const { name, title, short } = names.get(id)!;
  const { editing, editor, edit, run, note } = providers;
  const what = editing?.id === id ? editing.what : undefined;
  const busy = providers.busy.includes(id);
  const [refusedKey, setRefusedKey] = useState<string>();
  const [asking, setAsking] = useState<{ stamp: string; changed: boolean }>();
  const stop = providerStop(connection, names, now);
  const subscription = isSubscription(connection);
  const endpoint = endpoints.find((item) => item.id === connection.endpointId);
  const typed = !capabilities.listsModels && connection.state === 'active';
  const models = catalog.data?.models
    .filter(({ connectionId }) => connectionId === id)
    .map((model) => model.id);
  const unread =
    capabilities.listsModels &&
    connection.state === 'active' &&
    !stop &&
    (catalog.failed || (!!catalog.data && !catalog.data.read.has(id)));
  // The answer to Disconnect holds only for what the question described.
  const stamp = version + ':' + configurationVersion;
  function close() {
    edit(undefined);
    setRefusedKey(undefined);
    providers.focusEntry(id);
  }
  const open = (next: Editing['what']) => edit({ id, what: next });
  async function saveKey(secret: string) {
    setRefusedKey(undefined);
    const changed = await run(connection, { action: 'replace-key', secret });
    if (!changed || changed === 'conflict') return;
    if (changed.reason === 'key-rejected')
      setRefusedKey(`${short} didn't accept this key.`);
    else close();
  }
  async function save(action: ConnectionAction) {
    const changed = await run(connection, action);
    if (changed && changed !== 'conflict') close();
  }
  async function disconnect() {
    if (asking!.stamp !== stamp) return setAsking({ stamp, changed: true });
    const changed = await run(connection, { action: 'disconnect' });
    if (changed === 'conflict') {
      note(id);
      return setAsking((last) => last && { ...last, changed: true });
    }
    setAsking(undefined);
    if (changed) gone();
  }
  const renewable = subscription || !endpoint?.allowInsecureLoopback;
  const result = signInResult(connection);
  const waiting = signIn?.state === 'waiting';
  return (
    <DetailEntry
      name={name}
      actions={
        <Menu
          label={`Actions for ${title}`}
          trigger={
            <IconButton
              variant="ghost"
              icon={viewIcons.more}
              label={`Actions for ${title}`}
              data-provider={id}
            />
          }
          onCloseAutoFocus={(event) => {
            if (!editor.current && !asking) return;
            event.preventDefault();
            if (!asking) providers.focusEditor();
          }}
          items={[
            ...(renewable
              ? [
                  {
                    kind: 'action' as const,
                    id: 'renew',
                    label: subscription ? 'Sign in again…' : 'Replace key…',
                    disabled: busy || waiting,
                    onSelect: () =>
                      providers.repair(
                        connection,
                        subscription ? 'sign-in' : 'replace-key',
                      ),
                  },
                ]
              : []),
            ...(typed
              ? [
                  {
                    kind: 'action' as const,
                    id: 'models',
                    label: 'Edit models',
                    onSelect: () => open('models'),
                  },
                ]
              : []),
            ...(renewable || typed
              ? [{ kind: 'separator' as const, id: 'line' }]
              : []),
            {
              kind: 'action',
              id: 'leave',
              label: 'Disconnect…',
              onSelect: () => setAsking({ stamp, changed: false }),
            },
          ]}
        />
      }
    >
      <DetailLine
        problem={stop?.status}
        action={
          <RepairButton
            providers={providers}
            connection={connection}
            repair={stop?.repair}
          />
        }
      >
        {billingLine(connection, endpoints)}
      </DetailLine>
      {waiting && (
        <>
          <SignInWait />
          <SettingsActions>
            <Button
              disabled={busy}
              onClick={() =>
                void run(connection, {
                  action: 'cancel-sign-in',
                  attempt: signIn.attempt,
                }).then(() => providers.focusEntry(id))
              }
            >
              Cancel
            </Button>
          </SettingsActions>
        </>
      )}
      {result && <p role="status">{result}</p>}
      {providers.failures[id] && <p role="status">{providers.failures[id]}</p>}
      {what && (
        <Inline key={what} editor={editor}>
          {what === 'models' ? (
            <ModelNames
              names={models ?? []}
              busy={busy}
              save={(models) =>
                void save({ action: 'edit-typed-models', models })
              }
              cancel={close}
            />
          ) : what === 'key' ? (
            <NewKey
              busy={busy}
              error={refusedKey}
              save={(secret) => void saveKey(secret)}
              cancel={close}
            />
          ) : (
            <Review
              busy={busy}
              save={() => {
                const call = connection.review?.call;
                if (call)
                  void save({ action: 'review-hold', call, acknowledge: true });
              }}
              cancel={close}
            />
          )}
        </Inline>
      )}
      {typed && what !== 'models' && (
        <DetailLine
          action={
            <IconButton
              variant="ghost"
              icon={viewIcons.edit}
              label="Edit models"
              onClick={() => open('models')}
            />
          }
        >
          {!models
            ? catalog.failed
              ? 'Models are unavailable.'
              : 'Loading models…'
            : models.length
              ? 'Models: ' + models.join(', ')
              : "No models yet, so checks can't use it."}
        </DetailLine>
      )}
      {unread && (
        <DetailLine
          action={
            <Button
              disabled={busy}
              onClick={() => providers.repair(connection, 'retry')}
            >
              {busy ? 'Trying…' : 'Retry'}
            </Button>
          }
        >
          Models are unavailable.
        </DetailLine>
      )}
      <OtherAccount providers={providers} connection={connection} />
      <Confirmation
        open={!!asking}
        onOpenChange={(next) => {
          if (!next) setAsking(undefined);
        }}
        title={`Disconnect ${title}?`}
        description={disconnectEffect(id, choices, names)}
        confirmLabel="Disconnect"
        disabled={busy}
        confirm={() => void disconnect()}
        restoreFocus={() => {
          if (!providers.focusEntry(id)) gone();
        }}
      >
        {asking?.changed && <p role="status">{settingsChanged}</p>}
      </Confirmation>
    </DetailEntry>
  );
}

type ListProps = {
  providers: Providers;
  choices: Choices;
  configurationVersion: number;
  endpoints: Endpoints;
  catalog: { data: Catalog | undefined; failed: boolean };
};

/** The connected providers, and the way to add one. */
export function ProviderList({ now, ...props }: ListProps & { now: number }) {
  const { providers } = props;
  const { connections, company, setCompany, client, refresh } = providers;
  const add = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const candidate = connections.find(
    (item) => item.state === 'setup' && isSubscription(item),
  );
  const listed = connections.filter((item) => item !== candidate);
  const names = providerNames(listed);
  const adding = company ?? (candidate && !providers.editing && 'Anthropic');
  const connected = activeConnections(connections).length > 0;
  function closed(created?: Connection) {
    setCompany(undefined);
    // It joins the list at once. If it can't list its models, ask for them.
    if (created && !created.capabilities.listsModels)
      providers.edit({ id: created.id, what: 'models' });
    else setOpened(true);
  }
  // The button returns only once the form is gone.
  useEffect(() => {
    if (!opened || adding) return;
    setOpened(false);
    if (document.activeElement === document.body) focusAvailable(add.current);
  }, [opened, adding]);
  return (
    <div ref={providers.list}>
      {listed.length || adding ? (
        <DetailList label="Providers">
          {listed.map((connection) => (
            <Entry
              key={connection.id}
              {...props}
              connection={connection}
              names={names}
              now={now}
              gone={() => setOpened(true)}
            />
          ))}
          {adding && (
            <DetailEntry key={'connect ' + adding} name={adding}>
              <Inline editor={form}>
                <ConnectForm
                  company={adding}
                  candidate={adding === 'Anthropic' ? candidate : undefined}
                  client={client}
                  refresh={refresh}
                  stay={() => setCompany(adding)}
                  done={closed}
                  cancel={() => closed()}
                />
              </Inline>
            </DetailEntry>
          )}
        </DetailList>
      ) : (
        <p>Connect a subscription or an API key to use AI in Accomplice.</p>
      )}
      {!adding && !providers.editing && (
        <SettingsActions>
          <Menu
            label="Connect a provider"
            trigger={
              <Button ref={add} variant={connected ? 'secondary' : 'primary'}>
                Connect a provider…
              </Button>
            }
            onCloseAutoFocus={(event) => {
              if (!form.current) return;
              event.preventDefault();
              form.current.querySelector<HTMLElement>('input, button')?.focus();
            }}
            items={companies.map((name) => ({
              kind: 'action' as const,
              id: name,
              label: name,
              onSelect: () => setCompany(name),
            }))}
          />
        </SettingsActions>
      )}
    </div>
  );
}
