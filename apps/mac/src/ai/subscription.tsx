import { CatchingUpNotice } from './incomplete-checks.js';
import { useRef, useState } from 'react';
import {
  Button,
  CheckField,
  ChoiceField,
  Confirmation,
  SettingsField,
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
const pauseText = {
  runtime:
    'Sign in again if needed, and check the same account, model, and runtime before resuming.',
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
  const canConfirm = !!binding && !!selections.length;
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
            One Accomplice submission may make multiple provider requests.
            Actual debit may be unknown.
          </p>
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
          <p>
            Checks use your Claude plan’s allowance. If extra usage is on for
            your seat, checks can cost money after the allowance runs out.
          </p>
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
            <p>Background work can begin on these tasks.</p>
          </>
        ) : null}
      </Confirmation>
    </section>
  );
}
