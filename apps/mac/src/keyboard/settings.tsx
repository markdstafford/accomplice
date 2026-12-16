import {
  editableBinding,
  isEditableShortcut,
  normalizeShortcutEvent,
  shortcutAction,
  shortcutBindingIssue,
  type EditableShortcutId,
  type ShortcutBinding,
  type ShortcutStroke,
} from '@accomplice/contract';
import {
  Button,
  Dialog,
  FieldNote,
  Keys,
  SettingsHeading,
  ShortcutControls,
  ShortcutRow,
  spokenKeys,
  type FieldFeedback,
} from '@accomplice/ui';
import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { focusAvailable } from '../shell/focus.js';
import { bindingHint } from './hints.js';
import type { ShortcutPreference } from './preference.js';
import { propose, reset, type Proposal } from './proposal.js';
import { Binding, bindingDetail, ShortcutGroups } from './shortcut-list.js';

type Snapshot = ReturnType<ShortcutPreference['state']['get']>['snapshot'];
type Pending = {
  snapshot: Snapshot;
  proposal: Proposal;
  origin: HTMLElement | null;
};
type Draft = (ShortcutStroke | null)[][];

export function KeyboardSettings({
  preference,
  connected,
  heading,
}: {
  preference: ShortcutPreference;
  connected: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const { snapshot, available, saved, intent, superseded } =
    useSyncExternalStore(preference.state.subscribe, preference.state.get);
  const { value } = snapshot;
  const editing = available && (!intent || intent.stage === 'failed');
  const [recording, setRecording] = useState<{
    id: EditableShortcutId;
    origin: HTMLElement;
  }>();
  const [pending, setPending] = useState<Pending>();
  const [reviewNote, setReviewNote] = useState(false);
  function restore(origin: HTMLElement | null) {
    if (!focusAvailable(origin)) focusAvailable(heading.current);
  }
  function confirm(edit: Proposal['edit'], origin: HTMLElement) {
    const proposal = propose(value, edit);
    if (typeof proposal === 'string') return;
    if (proposal.conflicts.length || edit.id === 'all')
      setPending({ snapshot, proposal, origin });
    else {
      preference.save(snapshot, proposal);
      if (origin === document.activeElement) focusAvailable(heading.current);
    }
  }
  function retry() {
    const proposal = preference.retry();
    if (proposal)
      setPending({
        snapshot,
        proposal,
        origin: document.activeElement as HTMLElement | null,
      });
  }
  function feedback(id: Proposal['edit']['id']): FieldFeedback | null {
    if (saved?.id === id) return { kind: 'saved', at: saved.at };
    if (!available || intent?.proposal.edit.id !== id) return null;
    if (intent.stage === 'writing' || intent.stage === 'checking')
      return { kind: 'pending' };
    return {
      kind: 'failed',
      retry,
      detail:
        intent.stage === 'failed'
          ? 'Could not save. The confirmed shortcuts are still in use.'
          : 'Save not confirmed. The last confirmed shortcuts are still in use.',
    };
  }
  return (
    <>
      {!available && (
        <div role="status">
          <p>
            Shortcut editing is unavailable.{' '}
            {snapshot.revision > 0
              ? 'The last confirmed shortcuts are still in use.'
              : 'The default shortcuts are still in use.'}
          </p>
          <ShortcutControls>
            <Button disabled={!connected} onClick={preference.reload}>
              Reload shortcuts
            </Button>
            {intent?.stage === 'uncertain' && (
              <Button disabled={!connected} onClick={retry}>
                Retry save
              </Button>
            )}
          </ShortcutControls>
        </div>
      )}
      {(superseded || reviewNote) && (
        <p role="status">
          Shortcuts changed. Review the current bindings before saving.
        </p>
      )}
      <SettingsHeading title="Shortcuts">
        <ShortcutControls>
          <Button
            disabled={!editing || Object.keys(value).length === 0}
            onClick={(event) => confirm({ id: 'all' }, event.currentTarget)}
          >
            Reset all
          </Button>
          <FieldNote feedback={feedback('all')} />
        </ShortcutControls>
      </SettingsHeading>
      <ShortcutGroups
        heading="h3"
        render={(id) => {
          const changed = isEditableShortcut(id) && value[id] !== undefined;
          const action = shortcutAction(id);
          const descriptionId = 'keyboard-binding-' + id;
          return (
            <ShortcutRow
              label={action.label}
              changed={changed}
              detail={bindingDetail(id, changed)}
              key={id}
              editor
              reset={
                changed && (
                  <Button
                    variant="ghost"
                    disabled={!editing}
                    aria-label={'Reset ' + action.label}
                    onClick={(event) => confirm(reset(id), event.currentTarget)}
                  >
                    Reset
                  </Button>
                )
              }
              feedback={
                isEditableShortcut(id) && <FieldNote feedback={feedback(id)} />
              }
            >
              {isEditableShortcut(id) ? (
                <Button
                  variant="secondary"
                  disabled={!editing}
                  aria-label={'Edit ' + action.label}
                  aria-describedby={descriptionId}
                  onClick={(event) => {
                    setReviewNote(false);
                    setRecording({ id, origin: event.currentTarget });
                  }}
                >
                  <Binding
                    value={value}
                    id={id}
                    descriptionId={descriptionId}
                  />
                </Button>
              ) : (
                <Binding value={value} id={id} />
              )}
            </ShortcutRow>
          );
        }}
      />
      {recording && (
        <Recorder
          id={recording.id}
          preference={preference}
          snapshot={snapshot}
          editing={editing}
          close={() => setRecording(undefined)}
          restore={() => restore(recording.origin)}
        />
      )}
      {pending && (
        <Dialog
          open
          title={
            pending.proposal.edit.id === 'all'
              ? 'Reset all shortcuts?'
              : pending.proposal.conflicts.length
                ? 'Shortcut conflict'
                : 'Review shortcut change'
          }
          closeLabel="Cancel"
          onOpenChange={(open) => {
            if (!open) setPending(undefined);
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restore(pending.origin);
          }}
        >
          {pending.snapshot !== snapshot ? (
            <p role="status">
              Shortcuts changed. Cancel and review the current bindings.
            </p>
          ) : pending.proposal.edit.id === 'all' ? (
            <p>Restore all shipped shortcut bindings.</p>
          ) : pending.proposal.conflicts.length ? (
            <ConflictList proposal={pending.proposal} />
          ) : (
            <p>No other actions use this binding now.</p>
          )}
          <Button
            disabled={!editing || pending.snapshot !== snapshot}
            onClick={() => {
              if (preference.save(pending.snapshot, pending.proposal))
                setPending(undefined);
              else setReviewNote(true);
            }}
          >
            {pending.proposal.edit.id === 'all'
              ? 'Reset all'
              : pending.proposal.conflicts.length
                ? 'Use here'
                : 'Save'}
          </Button>
        </Dialog>
      )}
    </>
  );
}

function ConflictList({ proposal }: { proposal: Proposal }) {
  return (
    <>
      <p>Using this binding here removes the following alternatives:</p>
      <ul>
        {proposal.conflicts.map(({ id, lost }) => (
          <li key={id}>
            {shortcutAction(id).label}: <Keys hint={bindingHint(lost)} />
          </li>
        ))}
      </ul>
    </>
  );
}

function Recorder({
  id,
  preference,
  snapshot,
  editing,
  close,
  restore,
}: {
  id: EditableShortcutId;
  preference: ShortcutPreference;
  snapshot: Snapshot;
  editing: boolean;
  close: () => void;
  restore: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(() =>
    editableBinding(snapshot.value, id),
  );
  const [base, setBase] = useState(snapshot);
  const [conflict, setConflict] = useState<Proposal>();
  const [error, setError] = useState<string>();
  const removeButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const add = useRef<HTMLButtonElement>(null);
  const focusAfterRemoval = useRef<number | undefined>(undefined);
  const save = useRef<HTMLButtonElement>(null);
  const returnToSave = useRef(false);
  const useHere = useRef<HTMLButtonElement>(null);
  const stale = snapshot !== base;
  const action = shortcutAction(id);
  const complete = draft.every((branch) =>
    branch.every((stroke) => stroke !== null),
  );

  useLayoutEffect(() => {
    const index = focusAfterRemoval.current;
    if (index === undefined) return;
    focusAfterRemoval.current = undefined;
    focusAvailable(draft.length ? removeButtons.current[index] : add.current);
  }, [draft]);
  useLayoutEffect(() => {
    if (conflict && !stale) focusAvailable(useHere.current);
    else if (returnToSave.current) {
      returnToSave.current = false;
      focusAvailable(save.current);
    }
  }, [conflict, stale]);

  function record(
    event: KeyboardEvent<HTMLButtonElement>,
    alternative: number,
    step: number,
  ) {
    if (['Tab', 'Escape', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    const stroke = normalizeShortcutEvent(event.nativeEvent);
    const issue =
      typeof stroke === 'string'
        ? stroke
        : shortcutBindingIssue(id, [[stroke]]);
    if (issue || typeof stroke === 'string') {
      setError(issue);
      return;
    }
    setError(undefined);
    setDraft(
      draft.map((branch, index) =>
        index === alternative
          ? branch.map((current, index) => (index === step ? stroke : current))
          : branch,
      ),
    );
  }

  function submit() {
    if (!complete || stale) return;
    const proposal = propose(snapshot.value, {
      id,
      binding: draft as ShortcutBinding,
    });
    if (typeof proposal === 'string') setError(proposal);
    else if (proposal.conflicts.length) setConflict(proposal);
    else if (preference.save(base, proposal)) close();
  }

  function cancelConflict() {
    setConflict(undefined);
    returnToSave.current = true;
  }

  return (
    <Dialog
      open
      title={'Edit ' + action.label}
      closeLabel="Cancel"
      onOpenChange={(open) => {
        if (!open) {
          if (conflict && !stale) cancelConflict();
          else close();
        }
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        restore();
      }}
      onEscapeKeyDown={(event) => {
        if (conflict && !stale) {
          event.preventDefault();
          cancelConflict();
        }
      }}
    >
      {conflict && !stale ? (
        <>
          <ConflictList proposal={conflict} />
          <ShortcutControls>
            <Button
              ref={useHere}
              disabled={!editing}
              onClick={() => {
                if (preference.save(base, conflict)) close();
              }}
            >
              Use here
            </Button>
          </ShortcutControls>
        </>
      ) : (
        <>
          <p>
            Focus a recording control and press the new key. Tab moves focus;
            Escape cancels.
          </p>
          {stale && (
            <div>
              <p role="status">
                Shortcuts changed. Review the current binding before saving.
              </p>
              <Binding id={id} value={snapshot.value} />
              <Button
                onClick={() => {
                  setBase(snapshot);
                  setConflict(undefined);
                  setError(undefined);
                }}
              >
                Review draft
              </Button>
            </div>
          )}
          {!draft.length && <p>Not assigned</p>}
          {draft.map((branch, alternative) => {
            const recorded = branch.filter((stroke) => stroke !== null);
            const name = recorded.length
              ? spokenKeys(bindingHint([recorded]))
              : 'unrecorded';
            return (
              <ShortcutControls key={alternative}>
                {branch.map((stroke, step) => (
                  <Button
                    key={step}
                    variant="secondary"
                    disabled={!editing}
                    aria-label={`Record step ${step + 1} of alternative ${alternative + 1}${stroke ? ': ' + spokenKeys(bindingHint([[stroke]])) : ''}`}
                    onKeyDown={(event) => record(event, alternative, step)}
                  >
                    {stroke ? (
                      <Keys hint={bindingHint([[stroke]])} />
                    ) : (
                      'Press a key'
                    )}
                  </Button>
                ))}
                {action.sequences &&
                  branch.length === 1 &&
                  branch[0] !== null && (
                    <Button
                      variant="ghost"
                      disabled={!editing}
                      onClick={() =>
                        setDraft(
                          draft.map((item, index) =>
                            index === alternative ? [...item, null] : item,
                          ),
                        )
                      }
                    >
                      Add second step
                    </Button>
                  )}
                <Button
                  variant="ghost"
                  disabled={!editing}
                  aria-label={`Remove alternative ${alternative + 1}: ${name}`}
                  ref={(node) => {
                    removeButtons.current[alternative] = node;
                  }}
                  onClick={() => {
                    focusAfterRemoval.current = Math.max(
                      0,
                      Math.min(alternative, draft.length - 2),
                    );
                    setError(undefined);
                    setDraft(draft.filter((_, index) => index !== alternative));
                  }}
                >
                  Remove
                </Button>
              </ShortcutControls>
            );
          })}
          <ShortcutControls>
            <Button
              ref={add}
              disabled={!editing || draft.length === 3}
              onClick={() => {
                setError(undefined);
                setDraft([...draft, [null]]);
              }}
            >
              Add alternative
            </Button>
            <Button
              disabled={!editing || !draft.length}
              onClick={() => {
                focusAfterRemoval.current = 0;
                setError(undefined);
                setDraft([]);
              }}
            >
              Disable shortcut
            </Button>
          </ShortcutControls>
          {error && <p role="status">{error}</p>}
          <Button
            ref={save}
            disabled={!editing || !complete || stale}
            onClick={submit}
          >
            Save
          </Button>
        </>
      )}
    </Dialog>
  );
}
