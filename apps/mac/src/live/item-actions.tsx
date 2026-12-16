import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  shortcutAction,
  type ItemPreview,
  type ItemRef,
  type ShortcutOverrides,
  type ViewRow,
  type ViewPreset,
} from '@accomplice/contract';
import { ApiError, itemReadIsCurrent, TransportError } from '@accomplice/sdk';
import {
  ActionFailure,
  Badge,
  firstFeedbackSlot,
  IconButton,
  Menu,
  PreviewHeader,
  PreviewMessage,
  PreviewProperties,
  SelectValue,
  Tag,
  Toast,
  UndoMarker,
  viewIcons,
  type MenuItem,
} from '@accomplice/ui';
import { controlHint, hintFor } from '../keyboard/hints.js';
import type { Session, ViewPresentation } from './use-live-view.js';
import type { Occurrence } from './occurrences.js';
import { itemKey } from './reducer.js';

type Live = Extract<ViewPresentation, { status: 'live' }>;
type Via = 'keyboard' | 'preview' | 'row_menu';
type Choice = 'done' | 'mute';
type ChoiceEntry = {
  key: string;
  id: string;
  action: Choice;
  actionId: string;
  submitted: number;
  title: string;
  slot: number | null;
  barrier: number | undefined;
};
type Failure = {
  key: string;
  action: string;
  barrier: number | undefined;
  retry?: (() => void) | undefined;
};
type PreviewValue = {
  stamp: string;
  preview: ItemPreview;
  barrier: number | undefined;
};
type Intent = {
  identity: string;
  params: { id: string };
  body: { scopeVersion: string; via: Via };
};
const icons = viewIcons;
const text = (v: unknown): string => {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
    return String(v);
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(', ');
  return '';
};
const date = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v)
    ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(v)
    : undefined;
function propertyText(
  value: unknown,
  definition: ViewPreset['catalog'][number] | undefined,
) {
  if (definition?.kind === 'date') return date(value) ?? '';
  if (definition?.kind === 'reference')
    return Array.isArray(value) ? String(value.length) : value ? '1' : '';
  return text(value);
}

const shortDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
});

function rowDate(value: unknown) {
  if (typeof value !== 'number') return;
  const activity = new Date(value);
  if (!Number.isFinite(activity.getTime())) return;
  return activity.getFullYear() === new Date().getFullYear()
    ? shortDate.format(activity)
    : date(value);
}

export function rowDisplay(row: ViewRow, preset: ViewPreset | undefined) {
  const properties = row.properties ?? [];
  let time: string | undefined;
  const chips = properties.flatMap((p) => {
    if (p.state !== 'set' || p.property === 'title' || p.property === 'state')
      return [];
    if (p.property === 'waitedSince' || p.property === 'lastActivityAt') {
      time ??= rowDate(p.value);
      return [];
    }
    const def = preset?.catalog.find((c) => c.property === p.property);
    const formatted = propertyText(p.value, def);
    const label =
      formatted && def?.kind === 'reference'
        ? `${def.label}: ${formatted}`
        : formatted;
    if (!label) return [];
    if (p.property === 'attention')
      return [
        <Badge key={p.property} tone={label === 'input' ? 'accent' : 'plain'}>
          {label}
        </Badge>,
      ];
    if (def?.kind === 'choice')
      return [
        <SelectValue key={p.property} tone="accent">
          {label}
        </SelectValue>,
      ];
    if (def?.kind === 'labels' && Array.isArray(p.value))
      return p.value.map((v) => (
        <Tag key={p.property + ':' + text(v)}>{text(v)}</Tag>
      ));
    return [<Tag key={p.property}>{label}</Tag>];
  });
  return {
    title: text(row.fields.title),
    state: text(row.fields.state) || undefined,
    time,
    unread: row.unread ?? false,
    properties: chips.length ? chips : undefined,
  };
}

export function useItemActions({
  live,
  session,
  row,
  shown,
  shortcuts,
  openSource,
  advance,
  restore,
  refresh,
  visibleSlots,
  interaction,
  previousOrder,
  triage,
  superseded,
}: {
  live: Live | undefined;
  session: Session | undefined;
  row: ViewRow | undefined;
  shown: boolean;
  shortcuts: ShortcutOverrides | undefined;
  openSource: ((url: string) => Promise<void>) | undefined;
  advance: (origin: ViewRow, order: readonly Occurrence[]) => void;
  restore: (key: string) => void;
  interaction: { current: number };
  previousOrder: { current: readonly Occurrence[] };
  refresh: () => void;
  triage?: {
    confirmed: (ref: ItemRef, choice: Choice, advance: boolean) => void;
    unavailable: (ref: ItemRef) => void;
    supersede: (ref: ItemRef, submitted: number) => void;
  };
  superseded?: ReadonlyMap<string, number> | undefined;
  visibleSlots: () => readonly { key: string; index: number }[];
}) {
  const [preview, setPreview] = useState<PreviewValue>();
  const [previewFailed, setPreviewFailed] = useState<string>();
  const [reload, setReload] = useState(0);
  const [threshold, setThreshold] = useState<number>();
  const [isForeground, setForeground] = useState(!document.hidden);
  const [stack, setStack] = useState<ChoiceEntry[]>([]);
  const [markers, setMarkers] = useState<ChoiceEntry[]>([]);
  const [failure, setFailure] = useState<Failure>();
  const triageIntents = useRef(
    new Map<string, { kind: Choice; intent: Intent }>(),
  );
  const actionPending = useRef(new Map<string, symbol>());
  const timers = useRef(
    new Map<
      string,
      {
        key: string;
        barrier: number | undefined;
        timer: ReturnType<typeof setTimeout>;
      }
    >(),
  );
  const opened = useRef<string | undefined>(undefined);
  const binding =
    live && session && live.viewId !== 'scratch'
      ? `${session.id}:${live.viewId}:${live.generation}`
      : '';
  const key = row && itemKey(row.itemRef);
  const withdrawn =
    !triage &&
    !!(
      key &&
      live?.withdrawnAt.has(key) &&
      !live.projection.items.some((r) => itemKey(r.itemRef) === key)
    );
  const selection = key && binding && !withdrawn ? binding + ':' + key : '';
  const preset = live?.projection.directory?.views.find(
    (v) => v.definition.id === live.viewId,
  );
  const stamp =
    selection +
    ':' +
    (key ? (live?.projection.invalidations?.get(key) ?? '') : '') +
    ':' +
    (key ? (live?.withdrawnAt.get(key) ?? '') : '') +
    ':' +
    JSON.stringify(preset?.definition.pinnedPreviewProperties) +
    ':' +
    reload;
  const current =
    preview?.stamp === stamp && selection && shown
      ? preview.preview
      : undefined;
  const latest = useRef({ binding, key, stamp, live, shown });
  latest.current = { binding, key, stamp, live, shown };
  useLayoutEffect(() => {
    latest.current = { binding, key, stamp, live, shown };
    setMarkers([]);
    setStack([]);
    setFailure(undefined);
    setPreview(undefined);
    setPreviewFailed(undefined);
    opened.current = undefined;
    return () => {
      latest.current = {
        binding: '',
        key: undefined,
        stamp: '',
        live: undefined,
        shown: false,
      };
      for (const { timer } of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
      actionPending.current.clear();
    };
  }, [binding]);

  useLayoutEffect(() => {
    if (!superseded?.size) return;
    setStack((entries) =>
      entries.filter(
        ({ key, submitted }) => submitted > (superseded.get(key) ?? -1),
      ),
    );
    setMarkers((entries) =>
      entries.filter(
        ({ key, submitted }) => submitted > (superseded.get(key) ?? -1),
      ),
    );
  }, [superseded]);

  const withdrawals = live?.withdrawnAt;
  useLayoutEffect(() => {
    if (!withdrawals?.size) return;
    const currentBarrier = ({
      key,
      barrier,
    }: {
      key: string;
      barrier: number | undefined;
    }) => withdrawals.get(key) === barrier;
    const purge = (items: ChoiceEntry[]) =>
      items.every(currentBarrier) ? items : items.filter(currentBarrier);
    setMarkers(purge);
    setStack(purge);
    setFailure((item) => (item && currentBarrier(item) ? item : undefined));
    setPreview((item) =>
      item &&
      currentBarrier({
        key: itemKey(item.preview.itemRef),
        barrier: item.barrier,
      })
        ? item
        : undefined,
    );
    for (const [id, entry] of timers.current)
      if (!currentBarrier(entry)) {
        clearTimeout(entry.timer);
        timers.current.delete(id);
      }
  }, [withdrawals]);

  useEffect(() => {
    const visibility = () => setForeground(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);
  useEffect(() => {
    setThreshold(undefined);
    if (!session || !binding) return;
    const ctl = new AbortController();
    void session.client
      .getSettings({ signal: ctl.signal })
      .then((value) => {
        if (!ctl.signal.aborted) setThreshold(value.openDwellThresholdMs);
      })
      .catch(() => {});
    return () => ctl.abort();
  }, [session, binding]);

  useEffect(() => {
    if (!selection || !live || !session || !row || !shown) return;
    const controller = new AbortController();
    const { id } = row.itemRef;
    void session.client
      .getItemPreview({
        params: { id },
        query: { view: live.viewId },
        signal: controller.signal,
      })
      .then((detail) => {
        const view = latest.current.live;
        const invalidatedAt = key
          ? (view?.projection.invalidations?.get(key) ??
            view?.withdrawnAt.get(key))
          : undefined;
        if (
          !controller.signal.aborted &&
          latest.current.stamp === stamp &&
          latest.current.shown &&
          detail.itemRef.id === id &&
          detail.itemRef.kind === row.itemRef.kind &&
          view?.marker &&
          itemReadIsCurrent(detail.marker, view.marker, invalidatedAt)
        ) {
          setPreview({
            stamp,
            preview: detail,
            barrier: key ? view.withdrawnAt.get(key) : undefined,
          });
          setPreviewFailed(undefined);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && latest.current.stamp === stamp) {
          if (error instanceof ApiError && error.code === 'not_found') {
            setPreview(undefined);
            triage?.unavailable(row.itemRef);
          } else setPreviewFailed(stamp);
        }
      });
    return () => controller.abort();
  }, [stamp, session, selection, shown, live?.viewId, row?.itemRef.id]); // Inputs that identify the read, not unrelated list changes.

  useLayoutEffect(() => {
    opened.current = undefined;
  }, [selection]);
  function writeOpen(
    target: ViewRow,
    scopeVersion: string,
    reason: 'opened' | 'dwell',
    dwellMs = 0,
  ) {
    const k = itemKey(target.itemRef);
    const token = binding + ':' + k + ':' + scopeVersion;
    if (
      !binding ||
      !session ||
      (reason === 'dwell' &&
        (!latest.current.shown || latest.current.stamp !== stamp)) ||
      opened.current === token ||
      actionPending.current.has(k)
    )
      return;
    opened.current = token;
    void session.client
      .openItem({
        params: { id: target.itemRef.id },
        body:
          reason === 'dwell'
            ? { scopeVersion, reason, dwellMs }
            : { scopeVersion, reason },
      })
      .catch((error: unknown) => {
        if (
          error instanceof ApiError &&
          error.code === 'attention_scope_changed'
        )
          setReload((n) => n + 1);
      });
  }
  const action = current?.attention ?? row?.action;
  const scope = action?.scopeVersion;
  useEffect(() => {
    if (selection && key && scope && action?.checking) {
      // The admitted own reply already records an open in this scope.
      opened.current = binding + ':' + key + ':' + scope;
      return;
    }
    if (
      !selection ||
      !row ||
      !scope ||
      !shown ||
      !isForeground ||
      threshold === undefined ||
      !current ||
      action?.checking
    )
      return;
    const timer = setTimeout(
      () => writeOpen(row, scope, 'dwell', threshold),
      threshold,
    );
    return () => clearTimeout(timer);
  }, [
    selection,
    scope,
    shown,
    isForeground,
    threshold,
    !!current,
    action?.checking,
  ]);

  const safe = (target: string, prior = live?.withdrawnAt.get(target)) => {
    const latestView = latest.current.live;
    if (latest.current.binding !== binding || !latestView) return false;
    const barrier = latestView.withdrawnAt.get(target);
    return (
      barrier === prior &&
      (!!triage ||
        barrier === undefined ||
        latestView.projection.items.some(
          (row) => itemKey(row.itemRef) === target,
        ))
    );
  };
  // Even a later re-entry must not revive feedback from a withdrawn result.
  const feedbackIsSafe = ({ key, barrier }: ChoiceEntry | Failure) =>
    live?.withdrawnAt.get(key) === barrier && safe(key, barrier);
  function begin(key: string) {
    const token = Symbol();
    actionPending.current.set(key, token);
    return () => {
      if (actionPending.current.get(key) === token)
        actionPending.current.delete(key);
    };
  }
  function choose(target: ViewRow, kind: Choice, via: Via, retry?: Intent) {
    const k = itemKey(target.itemRef);
    const scopeVersion = k === key ? scope : target.action?.scopeVersion;
    if (
      !binding ||
      !session ||
      !safe(k) ||
      !scopeVersion ||
      actionPending.current.has(k)
    )
      return;
    const pendingIntent = triage ? triageIntents.current.get(k) : undefined;
    const original =
      pendingIntent?.kind === kind &&
      pendingIntent.intent.body.scopeVersion === scopeVersion
        ? pendingIntent.intent
        : undefined;
    const intent = retry ??
      original ?? {
        identity: crypto.randomUUID(),
        params: { id: target.itemRef.id },
        body: { scopeVersion, via },
      };
    if (intent.body.scopeVersion !== scopeVersion) return;
    if (triage) triageIntents.current.set(k, { kind, intent });
    const revision = interaction.current;
    const submitted = performance.now();
    const order = previousOrder.current;
    const surfaces = visibleSlots();
    const visible = firstFeedbackSlot(
      surfaces.map((s) => s.key),
      [k],
    );
    const slot = surfaces.find((s) => s.key === visible)?.index ?? null;
    const title = text(target.fields.title);
    const finish = begin(k);
    const barrier = live?.withdrawnAt.get(k);
    setFailure(undefined);
    const request =
      kind === 'done' ? session.client.markItemDone : session.client.muteItem;
    void request(intent)
      .then((result) => {
        if (triage) {
          triageIntents.current.delete(k);
          triage.supersede(target.itemRef, submitted);
          // The session owns the receipt even if the user navigated while saving.
          // A different cursor (including away and back) never advances.
          triage.confirmed(
            target.itemRef,
            kind,
            interaction.current === revision,
          );
          return;
        }
        if (!safe(k)) return;
        const entry = {
          key: k,
          id: target.itemRef.id,
          action: kind,
          actionId: result.actionId,
          submitted,
          title,
          slot,
          barrier,
        };
        if (latest.current.key === k)
          opened.current = binding + ':' + k + ':' + scopeVersion;
        if (
          result.items.some(
            (item) => item.activeChoice?.actionId === entry.actionId,
          )
        )
          setStack((items) => [entry, ...items.filter((x) => x.key !== k)]);
        setMarkers((items) => [entry, ...items.filter((x) => x.key !== k)]);
        if (interaction.current === revision) advance(target, order);
        const timer = setTimeout(() => {
          setMarkers((items) =>
            items.filter((x) => x.actionId !== entry.actionId),
          );
          timers.current.delete(entry.actionId);
        }, 5000);
        timers.current.set(entry.actionId, { key: k, barrier, timer });
      })
      .catch((error: unknown) => {
        const uncertain =
          error instanceof TransportError ||
          (error instanceof ApiError &&
            error.code === 'idempotency_in_progress');
        if (triage && !uncertain) triageIntents.current.delete(k);
        if (!safe(k) || (triage && latest.current.key !== k)) return;
        if (
          error instanceof ApiError &&
          (error.code === 'attention_scope_changed' ||
            error.code === 'not_found')
        ) {
          if (!triage) {
            refresh();
            return;
          }
          if (error.code === 'not_found') {
            triage.unavailable(target.itemRef);
            return;
          }
          setReload((n) => n + 1);
        }
        const stillVisible = latest.current.live?.projection.items.some(
          (r) => itemKey(r.itemRef) === k,
        );
        if (stillVisible || triage)
          setFailure({
            key: k,
            barrier,
            action: kind === 'done' ? 'mark done' : 'mute',
            retry:
              triage &&
              error instanceof ApiError &&
              error.code === 'attention_scope_changed'
                ? undefined
                : () =>
                    choose(target, kind, via, uncertain ? intent : undefined),
          });
      })
      .finally(finish);
  }
  const matchingFailure =
    failure && (!triage || (failure.key === key && shown))
      ? failure
      : undefined;
  const actionable = (entry: ChoiceEntry) =>
    feedbackIsSafe(entry) &&
    entry.submitted > (superseded?.get(entry.key) ?? -1);
  const allowedStack = stack.filter(actionable);
  function undo(entry: ChoiceEntry | undefined, via: Via) {
    if (
      !entry ||
      !session ||
      !safe(entry.key) ||
      actionPending.current.has(entry.key)
    )
      return;
    const finish = begin(entry.key);
    const revision = interaction.current;
    const retire = () => {
      setStack((items) => items.filter((x) => x.actionId !== entry.actionId));
      setMarkers((items) => items.filter((x) => x.actionId !== entry.actionId));
    };
    void session.client
      .getItemAttention({
        params: { id: entry.id },
        query: { includeChoiceState: 'true' },
      })
      .then((detail) => {
        if (
          !safe(entry.key) ||
          detail.activeChoice?.actionId !== entry.actionId
        )
          return;
        return session.client.undoAttentionChoice({
          params: { actionId: entry.actionId },
          body: { via },
          identity: crypto.randomUUID(),
        });
      })
      .then((result) => {
        if (!safe(entry.key)) return;
        retire();
        if (result && interaction.current === revision) restore(entry.key);
      })
      .catch((error: unknown) => {
        if (!safe(entry.key)) return;
        if (
          error instanceof ApiError &&
          (error.code === 'attention_undo_conflict' ||
            error.code === 'not_found')
        ) {
          retire();
          if (error.code === 'attention_undo_conflict') refresh();
        } else
          setFailure({
            key: entry.key,
            barrier: entry.barrier,
            action: 'undo',
          });
      })
      .finally(finish);
  }
  function openInSource(target: ViewRow) {
    if (
      !session ||
      !live ||
      !binding ||
      !openSource ||
      !safe(itemKey(target.itemRef))
    )
      return;
    const open = async () => {
      const detail =
        target.itemRef.id === current?.itemRef.id
          ? current
          : await session.client.getItemPreview({
              params: { id: target.itemRef.id },
              query: { view: live.viewId },
            });
      const link = detail.links[0];
      const view = latest.current.live;
      const k = itemKey(target.itemRef);
      if (
        !link ||
        !safe(k) ||
        !view?.marker ||
        !itemReadIsCurrent(
          detail.marker,
          view.marker,
          view.projection.invalidations?.get(k) ?? view.withdrawnAt.get(k),
        )
      )
        return;
      await openSource(link.url);
      if (
        detail.attention &&
        safe(itemKey(target.itemRef)) &&
        (!triage || latest.current.stamp === stamp)
      )
        writeOpen(target, detail.attention.scopeVersion, 'opened');
    };
    void open().catch(() => {
      const k = itemKey(target.itemRef);
      if (safe(k))
        setFailure({
          key: k,
          barrier: live.withdrawnAt.get(k),
          action: 'open in source',
        });
    });
  }
  const menu = (target: ViewRow, via: Via): MenuItem[] => [
    ...(['done', 'mute', 'openInSource'] as const).map((id) => ({
      kind: 'action' as const,
      id,
      label: shortcutAction(id).label,
      icon: icons[id],
      ...(shortcuts ? { hint: hintFor(shortcuts, id) } : {}),
      disabled:
        id === 'openInSource'
          ? !openSource
          : !target.action && !(key === itemKey(target.itemRef) && scope),
      onSelect: () =>
        id === 'openInSource' ? openInSource(target) : choose(target, id, via),
    })),
    {
      kind: 'action',
      id: 'undo',
      label: shortcutAction('undo').label,
      disabled: !allowedStack.length,
      ...(shortcuts ? { hint: hintFor(shortcuts, 'undo') } : {}),
      onSelect: () => undo(allowedStack[0], via),
    },
  ];
  const showMarkers = markers.filter(actionable);
  const canUndoEntry = ({ actionId }: ChoiceEntry) =>
    allowedStack.some((entry) => entry.actionId === actionId);
  const nextHint = ({ actionId }: ChoiceEntry) =>
    allowedStack[0]?.actionId === actionId && shortcuts
      ? hintFor(shortcuts, 'undo')
      : undefined;
  const markerNode = (entry: ChoiceEntry) => (
    <UndoMarker
      title={entry.title}
      action={entry.action === 'done' ? 'Done' : 'Muted'}
      onUndo={canUndoEntry(entry) ? () => undo(entry, 'row_menu') : undefined}
      nextHint={nextHint(entry)}
    />
  );
  const offscreen = showMarkers.find((entry) => entry.slot === null);
  const previewNode =
    current && row ? (
      <>
        {!triage && (
          <PreviewHeader
            actions={
              <>
                {(['done', 'mute', 'openInSource'] as const).map((id) => (
                  <IconButton
                    key={id}
                    variant="ghost"
                    icon={icons[id]}
                    label={shortcutAction(id).label}
                    {...(shortcuts ? controlHint(shortcuts, id) : {})}
                    disabled={
                      id === 'openInSource'
                        ? !openSource || !current.links.length
                        : !scope
                    }
                    onClick={() =>
                      id === 'openInSource'
                        ? openInSource(row)
                        : choose(row, id, 'preview')
                    }
                  />
                ))}
                <Menu
                  label="More actions"
                  items={menu(row, 'preview')}
                  trigger={
                    <IconButton
                      variant="ghost"
                      icon={icons.more}
                      label="More actions"
                    />
                  }
                />
              </>
            }
          >
            {current.place ?? 'Conversation'}
          </PreviewHeader>
        )}
        {triage ? (
          <div className="ac-ui-triage-title">
            <h2>{current.title}</h2>
            <IconButton
              variant="ghost"
              icon={icons.openInSource}
              label={shortcutAction('openInSource').label}
              {...(shortcuts ? controlHint(shortcuts, 'openInSource') : {})}
              disabled={!openSource || !current.links.length}
              onClick={() => openInSource(row)}
            />
          </div>
        ) : (
          <h2>{current.title}</h2>
        )}
        <PreviewProperties
          pins={current.pins
            .filter((p) => p.state === 'set' && p.property !== 'title')
            .map((p) => {
              const definition = preset?.catalog.find(
                (c) => c.property === p.property,
              );
              return {
                label: definition?.label ?? p.property,
                value:
                  p.state === 'set' ? propertyText(p.value, definition) : '',
              };
            })}
        />
        {current.attention?.state !== 'pending' &&
          current.attention?.headline &&
          !current.pins.some(
            (p) => p.property === 'whyHeadline' && p.state === 'set',
          ) && <p>{current.attention.headline}</p>}
        {current.asks?.state === 'set' &&
          current.asks.value
            .filter(
              (ask) =>
                !current.pins.some(
                  (pin) =>
                    pin.property === 'topAsk' &&
                    pin.state === 'set' &&
                    pin.value === ask.text,
                ),
            )
            .map((ask) => <p key={ask.id}>{ask.text}</p>)}
        {current.messages.map((message) => (
          <PreviewMessage
            key={message.id}
            author={message.author}
            at={message.at}
          >
            {message.text}
          </PreviewMessage>
        ))}
      </>
    ) : previewFailed === stamp && selection ? (
      <ActionFailure
        action="load preview"
        retry={() => setReload((n) => n + 1)}
      />
    ) : undefined;
  return {
    preview: current,
    menu,
    previewNode,
    markerNode,
    markers: showMarkers,
    failure:
      matchingFailure && feedbackIsSafe(matchingFailure)
        ? {
            key: matchingFailure.key,
            content: (
              <ActionFailure
                action={matchingFailure.action}
                retry={matchingFailure.retry}
              />
            ),
          }
        : undefined,
    toast: offscreen ? (
      <Toast
        message={`${offscreen.action === 'done' ? 'Done' : 'Muted'}: ${offscreen.title}`}
        action={
          canUndoEntry(offscreen)
            ? {
                label: 'Undo',
                run: () => undo(offscreen, 'row_menu'),
                hint: nextHint(offscreen),
              }
            : undefined
        }
        onDismiss={() =>
          setMarkers((items) => items.filter((entry) => entry !== offscreen))
        }
      />
    ) : undefined,
    open: () => {
      if (row && scope && !action?.checking) writeOpen(row, scope, 'opened');
    },
    keyboard: {
      done: () =>
        row && (!triage || current) && choose(row, 'done', 'keyboard'),
      mute: () =>
        row && (!triage || current) && choose(row, 'mute', 'keyboard'),
      openInSource: () => row && (!triage || current) && openInSource(row),
      undo: () => undo(allowedStack[0], 'keyboard'),
    },
    canChoose: !!scope && (!triage || !!current),
    canOpenSource:
      !!openSource && !!row && (!triage || !!current?.links.length),
    buttons: {
      done: () => row && current && choose(row, 'done', 'preview'),
      mute: () => row && current && choose(row, 'mute', 'preview'),
      openInSource: () => row && current && openInSource(row),
    },
    canUndo: !!allowedStack.length,
  };
}
