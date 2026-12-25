import { CatchingUpNotice } from './incomplete-checks.js';
import { useRef, useState, type FormEvent } from 'react';
import {
  Button,
  CheckField,
  ChoiceField,
  Confirmation,
  SettingsField,
  TextField,
} from '@accomplice/ui';
import type {
  AiSubscriptionAction,
  AiSubscriptionState,
} from '@accomplice/contract';
import type { RestClient } from '@accomplice/sdk';
import type { Change } from './editors.js';
import { focusAvailable } from '../shell/focus.js';
import { taskLabels } from './labels.js';

type Action = AiSubscriptionAction extends infer A
  ? A extends AiSubscriptionAction
    ? Omit<A, 'expectedVersion'>
    : never
  : never;
const states = {
  'not-connected': 'Not connected',
  'dispatch-off': 'Connected — dispatch off',
  'ready-to-enable': 'Ready to enable',
  enabled: 'Enabled',
  paused: 'Paused',
};
const billingText = {
  included: 'Included allowance',
  charged: 'Charged credits',
  unknown: 'Unknown',
};
const pauseText = {
  permission:
    'Record restored workspace permission, check the same binding, then resume.',
  runtime:
    'Sign in again if needed, and check the same account, model, and runtime before resuming.',
  quota: 'Record quota recovery, check the connection, then resume.',
  billing:
    'Check the connection and review billing evidence and authorization before resuming.',
  'pre-send': 'No request was sent. Check the same connection, then resume.',
  ambiguous:
    'A prior request may have been sent. Accomplice is keeping this check for your review, even if you change its route.',
  restart:
    'Dispatch waits for a new check of the same account, model, and runtime.',
};
const readiness = {
  binding: 'This profile does not match the checked seat, model, and runtime.',
  isolation:
    'The runtime does not yet verify isolation and the checked account through submission.',
  controls:
    'Required input and completion controls are not verified for this recipe and limit.',
  settings:
    'The runtime cannot preserve the explicit effort or thinking settings.',
};
const recipeLabels: Record<string, string> = {
  'grouping-pair': 'pair judgment',
  'grouping-split': 'split scan',
  'grouping-cut-recheck': 'cut recheck',
  properties: 'generated properties',
  summary: 'summary',
  'outcome-evidence': 'outcome evidence',
  'topic-assignment': 'topic assignment',
  'ask-generation': 'ask generation',
  'ask-reply': 'ask reply check',
  'unstructured-rules': 'unstructured rules',
};

export function SubscriptionNotice({
  state,
  route,
}: {
  state: AiSubscriptionState;
  route?: AiSubscriptionState['routes'][number] | undefined;
}) {
  return (
    <div role="status">
      {state.availability ? (
        <>
          <p>
            {state.availability.reason === 'storage'
              ? "Accomplice paused AI checks because it couldn't save an answer. It will keep trying to save."
              : state.availability.reason === 'session'
                ? "Accomplice couldn't connect to the Claude Team session."
                : 'Your AI account reached its usage or spending limit.'}
          </p>
          {state.availability.reason !== 'storage' && (
            <p>Accomplice will try again when the AI provider is available.</p>
          )}
        </>
      ) : (
        <>
          <p>{states[state.status]}</p>
          {state.catchingUp && <CatchingUpNotice />}
          {state.pause && <p>{pauseText[state.pause.reason]}</p>}
          {state.binding && state.policyStatus !== 'current' && (
            <p>
              {state.policyStatus === 'expired'
                ? 'Workspace evidence expired. Record current evidence for this binding.'
                : state.policyStatus === 'denied'
                  ? 'Workspace permission was not granted. Dispatch remains off.'
                  : 'Record current workspace evidence for this checked binding.'}
            </p>
          )}
          {state.pause?.independentReview && (
            <p>
              Review the account or billing path independently. Signing in again
              cannot clear this pause.
            </p>
          )}
          {route?.reason && <p>{readiness[route.reason]}</p>}
          {!!route?.unavailable.length && (
            <p>
              {route.compatible.length ? 'Partially compatible. ' : ''}Waiting:{' '}
              {route.unavailable.map((r) => recipeLabels[r] ?? r).join(', ')}.
            </p>
          )}
          {!!route?.compatible.length &&
            !state.enabled.some((s) => s.task === route.task) && (
              <p>This task is not enabled.</p>
            )}
        </>
      )}
    </div>
  );
}

export function ClaudeTeamSettings({
  state,
  client,
  change,
  disabled,
}: {
  state: AiSubscriptionState;
  client: RestClient;
  change: (run: Change) => Promise<void>;
  disabled: boolean;
}) {
  const [connecting, setConnecting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [model, setModel] = useState('');
  const [tasks, setTasks] = useState<string[]>([]);
  const [approval, setApproval] = useState<{
    title: string;
    body: AiSubscriptionAction;
  }>();
  const [review, setReview] = useState(false);
  const [quota, setQuota] = useState(false);
  const [acceptedReset, acceptReset] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const { binding, evidence } = state;
  const choices = state.routes.filter((r) => r.compatible.length);
  const chosen = choices.filter((r) =>
    tasks.includes(r.task + ':' + r.routeVersion + ':' + r.revisionId),
  );
  const selections = chosen.map(({ task, revisionId, routeVersion }) => ({
    task,
    revisionId,
    routeVersion,
  }));
  const candidate = state.candidate;
  const exact = candidate?.models.includes(model)
    ? model
    : (candidate?.models[0] ?? '');
  const canConfirm =
    !!binding && !!selections.length && state.policyStatus === 'current';
  const authorized =
    state.billing === 'included' ||
    (!!state.authorized &&
      state.authorized.expiresAt > Date.now() &&
      selections.every((s) =>
        state.authorized?.selections.some(
          (a) =>
            a.task === s.task &&
            a.revisionId === s.revisionId &&
            a.routeVersion === s.routeVersion,
        ),
      ));
  const run = async (body: AiSubscriptionAction) => {
    setChecking(body.action === 'check');
    try {
      await change(() => client.updateAiSubscription({ body }));
    } finally {
      setChecking(false);
    }
  };
  const send = (action: Action) =>
    void run({ ...action, expectedVersion: state.version });
  function confirm(title: string, action: Action) {
    const active = document.activeElement;
    trigger.current = active instanceof HTMLElement ? active : null;
    setApproval({ title, body: { ...action, expectedVersion: state.version } });
  }
  function attest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    if (!binding) return;
    const observedAt = Date.parse(String(data.get('billing-time')));
    const permissionObservedAt = Date.parse(
      String(data.get('permission-time')),
    );
    if (!Number.isFinite(observedAt) || !Number.isFinite(permissionObservedAt))
      return;
    send({
      action: 'attest',
      binding: binding.revision,
      policy: {
        source:
          data.get('billing-source') === 'quota-settings'
            ? 'quota-settings'
            : 'workspace-admin',
        observedAt,
        permissionSource:
          data.get('permission-source') === 'workspace-policy'
            ? 'workspace-policy'
            : 'workspace-admin',
        permissionObservedAt,
        permission: data.get('permission') === 'granted',
        allowance:
          data.get('allowance') === 'available'
            ? 'available'
            : data.get('allowance') === 'unavailable'
              ? 'unavailable'
              : 'unknown',
        extraUsage:
          data.get('extra') === 'disabled'
            ? 'disabled'
            : data.get('extra') === 'enabled'
              ? 'enabled'
              : 'unknown',
        usesCredits:
          data.get('credits') === 'yes'
            ? true
            : data.get('credits') === 'no'
              ? false
              : null,
      },
    });
  }
  return (
    <section aria-label="Claude Team connection">
      <h2 ref={heading} tabIndex={-1}>
        Claude Team
      </h2>
      <SubscriptionNotice state={state} />
      {connecting || state.checkedAt !== null || binding ? (
        <>
          <p>
            Sign in to Claude Code with the intended Team account. Accomplice
            does not ask for your credentials.
          </p>
          <Button disabled={disabled} onClick={() => send({ action: 'check' })}>
            Check connection
          </Button>
          {checking && <p role="status">Checking…</p>}
        </>
      ) : (
        <Button disabled={disabled} onClick={() => setConnecting(true)}>
          Connect Claude Team
        </Button>
      )}
      {state.checkedAt !== null && (
        <p>
          Runtime observation · {new Date(state.checkedAt).toLocaleString()} ·{' '}
          {candidate
            ? candidate.label +
              ' · Claude Code ' +
              candidate.code +
              ' · Agent SDK ' +
              candidate.sdk
            : 'The pinned runtime did not verify a Team account and model list.'}
        </p>
      )}
      {candidate && (
        <SettingsField label="Checked model">
          <ChoiceField
            label="Exact model"
            value={exact}
            disabled={disabled}
            options={candidate.models.map((value) => ({ value, label: value }))}
            onValueChange={setModel}
          />
          <Button
            disabled={disabled || !exact || state.enabled.length > 0}
            onClick={() =>
              confirm('Select checked model', {
                action: 'select',
                model: exact,
              })
            }
          >
            Select model
          </Button>
        </SettingsField>
      )}
      {binding && (
        <>
          <p>
            Selected: Claude Team · {binding.label} · {binding.model}
          </p>
          <p>
            Billing:{' '}
            {state.policyStatus === 'current' || state.policyStatus === 'denied'
              ? billingText[state.billing]
              : 'No current evidence'}
            .
            {state.policyStatus === 'current' &&
              state.billing === 'unknown' &&
              state.policy?.extraUsage === 'enabled' &&
              ' Credits may be charged after the allowance runs out.'}
          </p>
          <p>
            One Accomplice submission may make multiple provider requests.
            Actual debit may be unknown.
          </p>
          <p>
            {state.policy
              ? `Owner-recorded evidence · Permission: ${state.policy.permissionSource === 'workspace-admin' ? 'Workspace admin' : 'Workspace policy'}, ${new Date(state.policy.permissionObservedAt).toLocaleString()} · Billing: ${state.policy.source === 'workspace-admin' ? 'Workspace admin' : 'Quota settings'}, ${new Date(state.policy.observedAt).toLocaleString()} · Expires ${new Date(state.policy.expiresAt).toLocaleString()}.`
              : 'No workspace policy attestation recorded.'}{' '}
            This is not SDK-verified permission or a record of a charge.
          </p>
          <form onSubmit={attest}>
            <fieldset disabled={disabled}>
              <legend>Workspace permission and billing policy</legend>
              <ChoiceField
                label="Permission evidence source"
                name="permission-source"
                defaultValue="workspace-admin"
                options={[
                  { value: 'workspace-admin', label: 'Workspace admin' },
                  { value: 'workspace-policy', label: 'Workspace policy' },
                ]}
              />
              <TextField
                label="Permission observed at"
                name="permission-time"
                type="datetime-local"
                required
              />
              <ChoiceField
                label="Billing evidence source"
                name="billing-source"
                defaultValue="quota-settings"
                options={[
                  { value: 'quota-settings', label: 'Quota settings' },
                  { value: 'workspace-admin', label: 'Workspace admin' },
                ]}
              />
              <TextField
                label="Billing observed at"
                name="billing-time"
                type="datetime-local"
                required
              />
              <ChoiceField
                label="Permission for this workload"
                name="permission"
                defaultValue="not-granted"
                options={[
                  {
                    value: 'not-granted',
                    label: 'Not granted or not confirmed',
                  },
                  { value: 'granted', label: 'Granted' },
                ]}
              />
              <ChoiceField
                label="Seat allowance"
                name="allowance"
                defaultValue="unknown"
                options={[
                  { value: 'unknown', label: 'Unknown' },
                  { value: 'available', label: 'Available' },
                  { value: 'unavailable', label: 'Unavailable' },
                ]}
              />
              <ChoiceField
                label="Extra usage"
                name="extra"
                defaultValue="unknown"
                options={[
                  { value: 'unknown', label: 'Unknown' },
                  { value: 'disabled', label: 'Disabled for this seat' },
                  { value: 'enabled', label: 'Enabled' },
                ]}
              />
              <ChoiceField
                label="Policy uses charged credits"
                name="credits"
                defaultValue="unknown"
                options={[
                  { value: 'unknown', label: 'Unknown' },
                  { value: 'no', label: 'No' },
                  { value: 'yes', label: 'Yes' },
                ]}
              />
              <Button type="submit">Record workspace policy</Button>
            </fieldset>
          </form>
          <fieldset disabled={disabled}>
            <legend>Tasks to enable or resume</legend>
            {!choices.length && <p>No compatible tasks selected in Routing.</p>}
            {choices.map((r) => {
              const key = r.task + ':' + r.routeVersion + ':' + r.revisionId;
              return (
                <CheckField
                  key={key}
                  label={taskLabels[r.task] + ' — ' + r.profileName}
                  checked={tasks.includes(key)}
                  onCheckedChange={(value) =>
                    setTasks((prior) =>
                      value ? [...prior, key] : prior.filter((k) => k !== key),
                    )
                  }
                />
              );
            })}
          </fieldset>
          {state.enabled.length > 0 && (
            <p>
              Enabled tasks:{' '}
              {state.enabled.map((r) => taskLabels[r.task]).join(', ')}.
            </p>
          )}
          {state.authorized && (
            <p>
              Billing exposure authorized until{' '}
              {new Date(state.authorized.expiresAt).toLocaleString()} for{' '}
              {state.authorized.selections
                .map((r) => taskLabels[r.task])
                .join(', ')}
              .
            </p>
          )}
          {state.billing !== 'included' && (
            <Button
              disabled={disabled || !canConfirm}
              onClick={() =>
                confirm('Authorize billing exposure', {
                  action: 'authorize',
                  binding: binding.revision,
                  evidence,
                  selections,
                  category: state.billing === 'charged' ? 'charged' : 'unknown',
                  expiresAt: Math.min(
                    Date.now() + 60 * 60 * 1000,
                    state.policy!.expiresAt,
                  ),
                })
              }
            >
              Authorize billing exposure
            </Button>
          )}
          {state.pause?.reason === 'quota' && (
            <>
              <ChoiceField
                label="Quota evidence source"
                value={quota ? 'quota-settings' : 'workspace-admin'}
                options={[
                  { value: 'workspace-admin', label: 'Workspace admin' },
                  { value: 'quota-settings', label: 'Quota settings' },
                ]}
                onValueChange={(value) => setQuota(value === 'quota-settings')}
              />
              <CheckField
                label="Allowance is available without a billing change"
                checked={acceptedReset}
                onCheckedChange={acceptReset}
              />
              <Button
                disabled={disabled || !acceptedReset}
                onClick={() =>
                  send({
                    action: 'record-quota-recovery',
                    binding: binding.revision,
                    pauseGeneration: state.pause!.generation,
                    source: quota ? 'quota-settings' : 'workspace-admin',
                    observedAt: Date.now(),
                    observation: 'available',
                    noBillingChange: true,
                  })
                }
              >
                Record quota recovery
              </Button>
            </>
          )}
          {state.pause?.reason === 'ambiguous' && (
            <CheckField
              label="I reviewed the account and billing settings."
              checked={review}
              onCheckedChange={setReview}
            />
          )}
          <Button
            disabled={
              disabled ||
              !canConfirm ||
              !authorized ||
              (state.pause?.reason === 'ambiguous' && !review)
            }
            onClick={() =>
              state.pause
                ? confirm('Resume Claude Team tasks', {
                    action: 'resume',
                    binding: binding.revision,
                    evidence,
                    selections,
                    pauseGeneration: state.pause.generation,
                    acknowledgeHold: review,
                  })
                : confirm('Enable Claude Team tasks', {
                    action: 'enable',
                    binding: binding.revision,
                    evidence,
                    selections,
                  })
            }
          >
            {state.pause ? 'Resume' : 'Enable'}
          </Button>
          <Button
            disabled={disabled}
            onClick={() => send({ action: 'disable' })}
          >
            Disable
          </Button>
          <Button
            disabled={disabled}
            onClick={() =>
              confirm('Disconnect Claude Team', { action: 'disconnect' })
            }
          >
            Disconnect
          </Button>
        </>
      )}
      <Confirmation
        open={!!approval}
        title={approval?.title ?? 'Confirm Claude Team change'}
        confirmLabel={approval?.title ?? 'Confirm'}
        onOpenChange={(open) => {
          if (!open) setApproval(undefined);
        }}
        description={
          approval && approval.body.expectedVersion !== state.version
            ? 'Settings changed. Close this confirmation and review the current values.'
            : 'Review this change before confirming.'
        }
        disabled={disabled || approval?.body.expectedVersion !== state.version}
        confirm={() => {
          const body = approval?.body;
          setApproval(undefined);
          if (body) void run(body);
        }}
        restoreFocus={() => {
          if (!focusAvailable(trigger.current)) focusAvailable(heading.current);
        }}
      >
        {approval?.body.action === 'disconnect' ? (
          'Unfinished work will wait. You will stay signed in to Claude Code.'
        ) : approval?.body.action === 'select' ? (
          'Claude Team · ' +
          candidate?.label +
          ' · ' +
          approval.body.model +
          '. Dispatch stays off.'
        ) : approval && 'selections' in approval.body ? (
          <>
            <p>
              Claude Team · {binding?.label} · {binding?.model}
            </p>
            <p>
              {approval.body.selections
                .map(
                  (s) =>
                    taskLabels[s.task] +
                    ' — ' +
                    (chosen.find((r) => r.revisionId === s.revisionId)
                      ?.profileName ?? s.revisionId),
                )
                .join(', ')}
            </p>
            <p>
              Billing: {billingText[state.billing]}.{' '}
              {approval.body.action === 'authorize'
                ? 'Authorize potential charges for one hour. This does not enable work or impose a dollar cap.'
                : 'Background work can begin on these tasks.'}
            </p>
          </>
        ) : null}
      </Confirmation>
    </section>
  );
}
