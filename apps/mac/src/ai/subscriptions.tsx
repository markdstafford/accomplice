import { useId, useRef, useState } from 'react';
import type { RouteInput } from '@accomplice/contract';
import type { RestClient } from '@accomplice/sdk';
import {
  Button,
  Checkbox,
  Confirmation,
  SettingsActions,
} from '@accomplice/ui';
import { focusAvailable } from '../shell/focus.js';
import {
  AccountStatus,
  accountReasons,
  checkOrSignIn,
} from './connection-status.js';
import type { Change } from './editors.js';
import { subscriptionKind, type Connection } from './labels.js';

type ActionBody = RouteInput<'changeAiConnection', 'body'>;
type Action = ActionBody extends infer A
  ? A extends ActionBody
    ? Omit<A, 'expectedVersion'>
    : never
  : never;
const instructions =
  'Sign in using your browser. Accomplice does not ask for your password.';

/** Where a sign-in stands. The service keeps it, so reopening shows the same. */
function signInText({ signIn }: Connection) {
  switch (signIn?.state) {
    case 'waiting':
      return 'Waiting for sign-in… You need a paid Claude plan.';
    case 'confirm':
      return `Use ${signIn.account} instead? Accomplice will send messages to this account.`;
    case 'timed-out':
      return 'Sign-in timed out. Try signing in again.';
    case 'already-connected':
      return 'This account is already connected.';
    case 'failed':
      return signIn.reason === 'version-unsupported' ||
        signIn.reason === 'account-unverified'
        ? accountReasons[signIn.reason][0]
        : 'Could not sign in. Try signing in again.';
    default:
      return undefined;
  }
}

function Subscription({
  connection,
  client,
  change,
  disabled,
  primary,
  lost,
}: {
  connection: Connection;
  client: RestClient;
  change: (run: Change) => Promise<void>;
  disabled: boolean;
  primary: boolean;
  /** Focus has nowhere to go once this connection is gone. */
  lost: () => void;
}) {
  const heading = useId();
  const [checking, setChecking] = useState(false);
  const [reviewed, setReviewed] = useState<string>();
  const [asking, setAsking] = useState<{
    action: Extract<Action, { action: 'disconnect' | 'review-hold' }>;
    expectedVersion: number;
  }>();
  const trigger = useRef<HTMLElement | null>(null);
  const { id, account, state, signIn, review, version } = connection;
  const run = (action: Action, expectedVersion = version) =>
    change(() =>
      client.changeAiConnection({
        params: { id },
        body: { ...action, expectedVersion } as ActionBody,
      }),
    );
  function ask(action: NonNullable<typeof asking>['action']) {
    const active = document.activeElement;
    trigger.current = active instanceof HTMLElement ? active : null;
    setAsking({ action, expectedVersion: version });
  }
  const text = signInText(connection);
  const undecided = signIn?.state === 'waiting' || signIn?.state === 'confirm';
  const setup = state === 'setup';
  const reviewing = asking?.action.action === 'review-hold';
  return (
    <section aria-labelledby={heading}>
      <h3 id={heading}>{account ?? subscriptionKind}</h3>
      <AccountStatus connection={connection} />
      {setup && !undecided && <p>{instructions}</p>}
      {text && <p role="status">{text}</p>}
      {review && !review.ready && <p>{checkOrSignIn}</p>}
      {checking && <p role="status">Checking…</p>}
      {review && (
        <Checkbox
          label="I reviewed the account and billing settings."
          checked={reviewed === review.call}
          onCheckedChange={(value) =>
            setReviewed(value ? review.call : undefined)
          }
          disabled={disabled}
        />
      )}
      <SettingsActions>
        {signIn?.state === 'waiting' && (
          <Button
            disabled={disabled}
            onClick={() =>
              void run({ action: 'cancel-sign-in', attempt: signIn.attempt })
            }
          >
            Cancel sign-in
          </Button>
        )}
        {signIn?.state === 'confirm' && (
          <>
            <Button
              disabled={disabled}
              onClick={() =>
                void run({ action: 'confirm-account', attempt: signIn.attempt })
              }
            >
              Confirm account
            </Button>
            <Button
              disabled={disabled}
              onClick={() =>
                void run({ action: 'cancel-sign-in', attempt: signIn.attempt })
              }
            >
              Cancel
            </Button>
          </>
        )}
        {!undecided && setup && (
          <>
            <Button
              variant={primary ? 'primary' : 'secondary'}
              disabled={disabled}
              onClick={() => void run({ action: 'start-sign-in' })}
            >
              Sign in
            </Button>
            <Button
              disabled={disabled}
              onClick={() => void run({ action: 'disconnect' }).then(lost)}
            >
              Cancel
            </Button>
          </>
        )}
        {!setup && (
          <>
            {review && (
              <Button
                disabled={disabled || !review.ready || reviewed !== review.call}
                onClick={() =>
                  ask({
                    action: 'review-hold',
                    call: review.call,
                    acknowledge: true,
                  })
                }
              >
                Acknowledge and resume
              </Button>
            )}
            <Button
              disabled={disabled}
              onClick={() => {
                setChecking(true);
                void run({ action: 'recheck' }).finally(() =>
                  setChecking(false),
                );
              }}
            >
              Check connection
            </Button>
            {!undecided && (
              <Button
                disabled={disabled}
                onClick={() => void run({ action: 'sign-in-again' })}
              >
                Sign in again
              </Button>
            )}
            <Button
              disabled={disabled}
              onClick={() => ask({ action: 'disconnect' })}
            >
              Disconnect
            </Button>
          </>
        )}
      </SettingsActions>
      <Confirmation
        open={!!asking}
        onOpenChange={(open) => {
          if (!open) setAsking(undefined);
        }}
        title={
          !asking
            ? 'Confirm connection change'
            : reviewing
              ? 'Review held request'
              : 'Disconnect provider'
        }
        description={
          asking && asking.expectedVersion !== version
            ? 'Settings changed. Close this confirmation and review the current values.'
            : reviewing
              ? 'The request may have been sent. A retry may use your allowance again.'
              : 'Checks that use this provider will follow the main model. If it supplies the main model, AI will turn off. Your usual sign-in is not affected.'
        }
        confirmLabel={
          reviewing ? 'Acknowledge and resume' : 'Disconnect provider'
        }
        disabled={disabled || asking?.expectedVersion !== version}
        confirm={() => {
          if (!asking) return;
          setAsking(undefined);
          const sent = run(asking.action, asking.expectedVersion);
          if (!reviewing) void sent.then(lost);
        }}
        restoreFocus={() => {
          if (!focusAvailable(trigger.current)) lost();
        }}
      >
        <p>{account}</p>
      </Confirmation>
    </section>
  );
}

export function Subscriptions({
  connections,
  client,
  change,
  disabled,
  primary,
}: {
  connections: Connection[];
  client: RestClient;
  change: (run: Change) => Promise<void>;
  disabled: boolean;
  primary: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const add = () =>
    change(async () => {
      const created = await client.createAiConnection({
        body: { kind: 'claude-subscription' },
      });
      // Its own row takes over from here, whatever becomes of the sign-in.
      setAdding(false);
      await client.changeAiConnection({
        params: { id: created.id },
        body: { action: 'start-sign-in', expectedVersion: created.version },
      });
    });
  const waiting = connections.some(({ state }) => state === 'setup');
  return (
    <>
      <h2 ref={heading} tabIndex={-1}>
        Subscriptions
      </h2>
      {connections.some(({ state }) => state === 'active') && (
        <p>
          Checks use your subscription’s allowance. If your provider charges for
          use beyond it, checks can cost money after the allowance runs out.
        </p>
      )}
      {connections.map((connection) => (
        <Subscription
          key={connection.id}
          connection={connection}
          client={client}
          change={change}
          disabled={disabled}
          primary={primary}
          lost={() => {
            if (document.activeElement === document.body)
              focusAvailable(heading.current);
          }}
        />
      ))}
      {adding ? (
        <section aria-label="Subscription connection">
          <h3>{subscriptionKind}</h3>
          <p>{instructions}</p>
          <SettingsActions>
            <Button
              variant={primary ? 'primary' : 'secondary'}
              disabled={disabled}
              onClick={() => void add()}
            >
              Sign in
            </Button>
            <Button disabled={disabled} onClick={() => setAdding(false)}>
              Cancel
            </Button>
          </SettingsActions>
        </section>
      ) : (
        !waiting && (
          <SettingsActions>
            <Button
              variant={primary && !connections.length ? 'primary' : 'secondary'}
              disabled={disabled}
              onClick={() => setAdding(true)}
            >
              Add subscription
            </Button>
          </SettingsActions>
        )
      )}
    </>
  );
}
