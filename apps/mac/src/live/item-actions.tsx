import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  shortcutAction,
  defaultPreviewDetails,
  type ItemPreview,
  type ItemRef,
  type ShortcutOverrides,
  type ViewRow,
  type ViewPreset,
} from '@accomplice/contract';
import { ApiError, itemReadIsCurrent } from '@accomplice/sdk';
import {
  ActionFailure,
  Badge,
  IconButton,
  SelectValue,
  Tag,
  ToastStack,
  type Notice,
  UndoMarker,
  viewIcons,
  type MenuItem,
} from '@accomplice/ui';
import { controlHint, hintFor } from '../keyboard/hints.js';
import type {
  ReadPreviewAccess,
  Session,
  ViewPresentation,
} from './use-live-view.js';
import {
  LiveConversationTimeline,
  type TimelineEnvironment,
} from './conversation-timeline.js';
import { occurrenceKey, type Occurrence } from './occurrences.js';
import { headerFacts, OpenConversation } from './conversation-header.js';
import type { PreviewAnchorMemory } from './scroll-anchor.js';
import { itemKey } from './reducer.js';
import {
  accessIsCurrent,
  type AccessFence,
  type AttentionActions,
  type ChoiceResult,
  type Origin,
  type Via,
} from './attention-actions.js';

type Live = Extract<ViewPresentation, { status: 'live' }>;
type Choice = 'done' | 'mute';
type Action = NonNullable<ViewRow['action']>;
type Slot = { key: string; occurrence: string; index: number };
type ChoiceEntry = {
  action: Choice;
  actionId: string;
  title: string;
  slot: Slot | undefined;
  fence: AccessFence;
};
type Failure = {
  key: string;
  action: string;
  fence: AccessFence;
  retry?: (() => void) | undefined;
};
type PreviewValue = {
  stamp: string;
  fields: ReadonlySet<string>;
  documentStamp: string;
  preview: ItemPreview;
  profileEpoch: number | undefined;
};
type Affordance = {
  value: Action;
  rowChoice: string | undefined;
  scopeVersion: string | undefined;
  preview: ItemPreview | undefined;
  invalidatedAt: number | undefined;
  fence: AccessFence;
};
export type SurfaceResult = {
  result: ChoiceResult;
  fence: AccessFence;
  order: readonly Occurrence[];
  invalidations: ReadonlyMap<string, number> | undefined;
  navigate: boolean;
};
const emptyState = {
  busy: false,
  eligible: [] as readonly string[],
  retired: new Set<string>(),
};
const getEmpty = () => emptyState;
const noSubscription = () => () => {};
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

function shownProperty(
  p: NonNullable<ViewRow['properties']>[number],
  def: Parameters<typeof propertyText>[1],
) {
  if (p.state === 'set' && p.displayLabels) {
    const { names, more } = p.displayLabels;
    return names.join(', ') + (more ? ' +' + more : '');
  }
  if (p.fallbackText) return p.fallbackText;
  if (
    p.state !== 'set' ||
    ['places', 'participants', 'topics'].includes(p.property)
  )
    return '';
  return propertyText(p.value, def);
}

export function rowDisplay(row: ViewRow, preset: ViewPreset | undefined) {
  const properties = row.properties ?? [];
  let time: string | undefined;
  const chips = properties.flatMap((p) => {
    if (p.property === 'title' || p.property === 'state') return [];
    if (p.property === 'waitedSince' || p.property === 'lastActivityAt') {
      if (p.state === 'set') time ??= rowDate(p.value);
      return [];
    }
    const def = preset?.catalog.find((c) => c.property === p.property);
    const formatted = shownProperty(p, def);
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
    if (p.state === 'set' && def?.kind === 'labels' && Array.isArray(p.value))
      return p.value.map((v) => (
        <Tag key={p.property + ':' + text(v)}>{text(v)}</Tag>
      ));
    return [
      <Tag key={p.property}>
        <bdi>{label}</bdi>
      </Tag>,
    ];
  });
  return {
    title: text(row.fields.title),
    placeLabel: text(row.fields.placeLabel) || undefined,
    state: text(row.fields.state) || undefined,
    time,
    unread: row.unread ?? false,
    properties: chips.length ? chips : undefined,
  };
}

export function useItemActions({
  live,
  session,
  controller,
  row,
  shown,
  active = true,
  retainPreview = false,
  lingering = false,
  shortcuts,
  openSource,
  openMarkdownLink,
  timeline,
  readPreviewAccess,
  onResult,
  visibleSlots,
  interaction,
  selectionRevision,
  dwellIntent,
  requireDwellIntent = false,
  previousOrder,
  triage,
  onPreviewFocusFallback,
  onPreviewUnavailable,
  notice,
}: {
  live: Live | undefined;
  session: Session | undefined;
  controller: AttentionActions | undefined;
  row: ViewRow | undefined;
  shown: boolean;
  active?: boolean;
  retainPreview?: boolean;
  lingering?: boolean;
  shortcuts: ShortcutOverrides | undefined;
  openSource: ((url: string) => Promise<void>) | undefined;
  openMarkdownLink: ((url: string) => Promise<void>) | undefined;
  timeline: TimelineEnvironment | undefined;
  readPreviewAccess: ReadPreviewAccess | undefined;
  onResult: (result: SurfaceResult) => void;
  interaction: { current: number };
  selectionRevision: { current: number };
  dwellIntent?: number | undefined;
  requireDwellIntent?: boolean;
  previousOrder: { current: readonly Occurrence[] };
  triage?: { unavailable: (ref: ItemRef) => void };
  onPreviewFocusFallback?: () => void;
  onPreviewUnavailable?: (ref: ItemRef) => void;
  /** The shell's own notice, stacked with these so neither covers the other. */
  notice?: Notice | undefined;
  visibleSlots: () => readonly Slot[];
}) {
  const [preview, setPreview] = useState<PreviewValue>();
  const [linkFailure, setLinkFailure] = useState<string>();
  const [previewFailed, setPreviewFailed] = useState<string>();
  const [reload, setReload] = useState(0);
  const [choiceRead, setChoiceRead] = useState(0);
  const [threshold, setThreshold] = useState<number>();
  const [isForeground, setForeground] = useState(!document.hidden);
  const [markers, setMarkers] = useState<ChoiceEntry[]>([]);
  const [failure, setFailure] = useState<Failure>();
  const [choices, setChoices] = useState(new Map<string, Affordance>());
  const { busy, eligible, retired } = useSyncExternalStore(
    controller?.state.subscribe ?? noSubscription,
    controller?.state.get ?? getEmpty,
  );
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const previewMemory: PreviewAnchorMemory = useRef(undefined);
  const opened = useRef<string | undefined>(undefined);
  const consumedDwell = useRef<number | undefined>(undefined);
  const binding =
    (active || (retainPreview && preview)) &&
    live &&
    session &&
    live.viewId !== 'scratch'
      ? `${session.id}:${live.viewId}:${live.generation}`
      : '';
  const key = row && itemKey(row.itemRef);
  const withdrawn =
    !triage &&
    !lingering &&
    !!(
      key &&
      live?.withdrawnAt.has(key) &&
      !live.projection.items.some((r) => itemKey(r.itemRef) === key)
    );
  const selection = key && binding && !withdrawn ? binding + ':' + key : '';
  const selectionInteraction = selectionRevision.current;
  const preset = live?.projection.directory?.views.find(
    (v) => v.definition.id === live.viewId,
  );
  const purgeAt = key ? live?.previewPurges?.get(key) : undefined;
  const previewHeld =
    live?.previewHeld ||
    (purgeAt !== undefined &&
      purgeAt > (live?.projection.invalidations?.get(key!) ?? -1));
  const documentStamp =
    selection +
    ':' +
    (key ? (live?.withdrawnAt.get(key) ?? '') : '') +
    ':' +
    (live?.previewResetAt ?? '') +
    ':' +
    (purgeAt ?? '');
  const anchorScope = JSON.stringify([
    session?.id,
    live?.viewId,
    key,
    key && live?.withdrawnAt.get(key),
    live?.previewResetAt,
    purgeAt,
  ]);
  const profileEpoch =
    timeline?.profile.held === false ? timeline.profile.epoch : undefined;
  const contentStamp =
    documentStamp +
    ':' +
    (live?.previewContentAt ?? '') +
    ':' +
    (key ? (live?.projection.invalidations?.get(key) ?? '') : '') +
    ':' +
    reload +
    ':' +
    choiceRead +
    ':' +
    (profileEpoch ?? '');
  // These fields are already part of every preview projection (Top ask is
  // assembled from asks, not from a pin). Only a newly requested field needs
  // a read; omitted fields from a checked response still count as checked.
  const requested = (preset?.definition.pinnedPreviewProperties ?? []).filter(
    (name) => !['title', 'topAsk', ...defaultPreviewDetails].includes(name),
  );
  const missing = requested.filter(
    (name) => preview?.stamp !== contentStamp || !preview.fields.has(name),
  );
  const stamp = contentStamp + ':' + JSON.stringify(missing.sort());
  const current =
    preview?.documentStamp === documentStamp &&
    selection &&
    shown &&
    live &&
    !previewHeld
      ? preview.preview
      : undefined;
  // Retaining the document is presentation only, not permission to act.
  const fresh =
    preview?.stamp === contentStamp && !missing.length ? current : undefined;
  useLayoutEffect(() => {
    if (
      live &&
      (key || live.previewResetAt !== undefined) &&
      previewMemory.current?.scope !== anchorScope
    )
      previewMemory.current = undefined;
    setPreview((value) =>
      value?.documentStamp === documentStamp && !previewHeld
        ? value
        : undefined,
    );
  }, [anchorScope, documentStamp, key, live, previewHeld, previewMemory]);
  const documentScope = current
    ? JSON.stringify([documentStamp, current.marker])
    : undefined;
  useLayoutEffect(() => setLinkFailure(undefined), [documentScope]);
  const latest = useRef({
    binding,
    key,
    stamp,
    live,
    shown,
    active,
    current,
    onResult,
    onPreviewUnavailable,
    readPreviewAccess,
    openMarkdownLink,
  });
  useLayoutEffect(() => {
    setMarkers([]);
    setFailure(undefined);
    setChoices(new Map());
    setPreview(undefined);
    setPreviewFailed(undefined);
    opened.current = undefined;
    return () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      timers.current.clear();
      // Fence async work on actual unmount as well as on a new binding.
      if (latest.current.binding === binding) latest.current.binding = '';
    };
  }, [binding]);
  useLayoutEffect(() => {
    latest.current = {
      binding,
      key,
      stamp,
      live,
      shown,
      active,
      current,
      onResult,
      onPreviewUnavailable,
      readPreviewAccess,
      openMarkdownLink,
    };
  });

  const withdrawals = live?.withdrawnAt;
  useLayoutEffect(() => {
    if (!withdrawals?.size) return;
    const safe = ({ fence }: { fence: AccessFence }) =>
      accessIsCurrent(fence, withdrawals);
    setMarkers((items) => (items.every(safe) ? items : items.filter(safe)));
    setFailure((item) => (item && safe(item) ? item : undefined));
    setChoices((items) =>
      [...items.values()].every(safe)
        ? items
        : new Map([...items].filter(([, value]) => safe(value))),
    );
  }, [withdrawals]);
  const projected = live?.projection.items;
  const invalidated = live?.projection.invalidations;
  useLayoutEffect(() => {
    setChoices((prior) => {
      const retained = [...prior].filter(([k, pending]) => {
        const row = projected?.find(
          ({ itemRef }) => itemKey(itemRef) === k,
        )?.action;
        return (
          pending.rowChoice === row?.activeChoice?.actionId &&
          pending.scopeVersion === row?.scopeVersion &&
          pending.invalidatedAt === invalidated?.get(k) &&
          (!current?.attention ||
            itemKey(current.itemRef) !== k ||
            current === pending.preview)
        );
      });
      return retained.length === prior.size ? prior : new Map(retained);
    });
  }, [current, projected, invalidated]);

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
    if (
      fresh ||
      !selection ||
      !live ||
      previewHeld ||
      !session ||
      !row ||
      !shown
    )
      return;
    const controller = new AbortController();
    const profile = timeline?.profile.read();
    const admittedEpoch = profile?.live ? profile.epoch : undefined;
    const { id } = row.itemRef;
    void session.client
      .getItemPreview({
        params: { id },
        query: { view: live.viewId },
        signal: controller.signal,
      })
      .then((detail) => {
        const view = latest.current.live;
        const access = key ? readPreviewAccess?.(key) : undefined;
        const barrier = Math.max(
          view?.previewContentAt ?? -1,
          access?.invalidatedAt ?? -1,
          purgeAt ?? -1,
          (key ? view?.projection.invalidations?.get(key) : undefined) ?? -1,
          (key ? view?.withdrawnAt.get(key) : undefined) ?? -1,
        );
        if (
          !controller.signal.aborted &&
          latest.current.stamp === stamp &&
          latest.current.shown &&
          detail.itemRef.id === id &&
          detail.itemRef.kind === row.itemRef.kind &&
          view?.marker &&
          (!readPreviewAccess || !!access) &&
          itemReadIsCurrent(
            detail.marker,
            view.marker,
            barrier < 0 ? undefined : barrier,
          )
        ) {
          setPreview({
            stamp: contentStamp,
            fields: new Set(requested),
            documentStamp,
            preview: detail,
            profileEpoch: admittedEpoch,
          });
          setPreviewFailed(undefined);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && latest.current.stamp === stamp) {
          if (
            error instanceof ApiError &&
            (error.status === 404 || error.status === 403)
          ) {
            setPreview(undefined);
            triage?.unavailable(row.itemRef);
            latest.current.onPreviewUnavailable?.(row.itemRef);
          } else setPreviewFailed(stamp);
        }
      });
    return () => controller.abort();
  }, [
    stamp,
    session,
    selection,
    shown,
    live?.viewId,
    previewHeld,
    row?.itemRef.id,
    choiceRead,
    profileEpoch,
  ]); // Inputs that identify the read, not unrelated list changes.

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
      !active ||
      !latest.current.active ||
      !binding ||
      !session ||
      !live ||
      !controller?.surfaceIsCurrent(live.viewId, live.generation) ||
      (readPreviewAccess && !readPreviewAccess(k)) ||
      (reason === 'dwell' &&
        (!latest.current.shown || latest.current.stamp !== stamp)) ||
      opened.current === token ||
      controller?.pendingFor(k)
    )
      return;
    opened.current = token;
    consumedDwell.current = dwellIntent;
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
        ) {
          // A refused open wasn't recorded, so this triage visit still owes one.
          if (triage && consumedDwell.current === dwellIntent)
            consumedDwell.current = undefined;
          setReload((n) => n + 1);
        }
      });
  }
  function choiceFor(target: ViewRow): Action | undefined {
    const k = itemKey(target.itemRef);
    const detail = k === key ? fresh : undefined;
    const projected = live?.projection.items.find(
      (r) => itemKey(r.itemRef) === k,
    )?.action;
    const pending = choices.get(k);
    if (
      pending &&
      live &&
      accessIsCurrent(pending.fence, live.withdrawnAt) &&
      pending.rowChoice === projected?.activeChoice?.actionId &&
      pending.scopeVersion === projected?.scopeVersion &&
      pending.invalidatedAt === invalidated?.get(k) &&
      (!detail?.attention || detail === pending.preview)
    )
      return pending.value;
    return detail?.attention ?? projected ?? target.action;
  }
  const action = row && choiceFor(row);
  const scope = action?.scopeVersion;
  useEffect(() => {
    if (selection && key && scope && action?.checking) {
      // The admitted own reply already records an open in this scope.
      opened.current = binding + ':' + key + ':' + scope;
      return;
    }
    if (
      !active ||
      !selection ||
      !row ||
      !scope ||
      !shown ||
      !isForeground ||
      threshold === undefined ||
      !fresh ||
      (requireDwellIntent &&
        (dwellIntent === undefined || consumedDwell.current === dwellIntent)) ||
      action?.checking
    )
      return;
    const timer = setTimeout(
      () => writeOpen(row, scope, 'dwell', threshold),
      threshold,
    );
    return () => clearTimeout(timer);
  }, [
    active,
    selection,
    scope,
    shown,
    isForeground,
    threshold,
    !!fresh,
    dwellIntent,
    requireDwellIntent,
    action?.checking,
  ]);

  const safe = (target: string, prior = live?.withdrawnAt.get(target)) => {
    const latestView = latest.current.live;
    if (
      !latest.current.active ||
      latest.current.binding !== binding ||
      !latestView
    )
      return false;
    const barrier = latestView.withdrawnAt.get(target);
    return (
      barrier === prior &&
      (!!triage ||
        (lingering && target === key) ||
        barrier === undefined ||
        latestView.projection.items.some(
          (row) => itemKey(row.itemRef) === target,
        ))
    );
  };
  const feedbackIsSafe = ({ fence }: ChoiceEntry | Failure) =>
    !!binding && !!live && accessIsCurrent(fence, live.withdrawnAt);
  function surface(origin: Origin | undefined, label: string, title = '') {
    const revision = interaction.current;
    const order = previousOrder.current;
    const slots = visibleSlots();
    const invalidations = live?.projection.invalidations;
    const before = new Map(
      live?.projection.items.map(({ itemRef, action }) => [
        itemKey(itemRef),
        action,
      ]),
    );
    const beforePreview = current;
    const bound = () =>
      !!binding &&
      latest.current.binding === binding &&
      !!live &&
      !!controller?.surfaceIsCurrent(live.viewId, live.generation);
    return {
      current: bound,
      accepted(result: ChoiceResult, fence: AccessFence, replay: boolean) {
        const view = latest.current.live!;
        const detail = latest.current.current;
        if (result.kind !== 'apply') {
          clearTimeout(timers.current.get(result.undoneId));
          timers.current.delete(result.undoneId);
          setMarkers((items) =>
            items.filter(({ actionId }) => actionId !== result.undoneId),
          );
        }
        setFailure(undefined);
        setChoices((prior) => {
          const next = new Map(prior);
          for (const item of result.items) {
            const k = itemKey(item.ref);
            const projected = view.projection.items.find(
              (r) => itemKey(r.itemRef) === k,
            )?.action;
            const now =
              detail && itemKey(detail.itemRef) === k
                ? (detail.attention ?? projected)
                : projected;
            const previous =
              beforePreview && itemKey(beforePreview.itemRef) === k
                ? (beforePreview.attention ?? before.get(k))
                : before.get(k);
            // A read admitted while the write was in flight can already carry
            // a newer choice. In that case keep it and fence the next read.
            if (
              now &&
              (replay ||
                (previous &&
                  (now.activeChoice?.actionId !==
                    previous.activeChoice?.actionId ||
                    now.scopeVersion !== previous.scopeVersion)) ||
                (!previous &&
                  view.projection.invalidations?.get(k) !==
                    invalidations?.get(k))) &&
              (now.activeChoice?.actionId !== item.activeChoice?.actionId ||
                now.scopeVersion !== item.scopeVersion)
            ) {
              next.delete(k);
              continue;
            }
            next.set(k, {
              value: {
                activeChoice: item.activeChoice,
                scopeVersion: item.scopeVersion,
                checking: item.checking,
              },
              rowChoice: projected?.activeChoice?.actionId,
              scopeVersion: projected?.scopeVersion,
              invalidatedAt: view.projection.invalidations?.get(k),
              preview:
                detail && itemKey(detail.itemRef) === k ? detail : undefined,
              fence,
            });
          }
          return next;
        });
        setChoiceRead((n) => n + 1);
        const navigate = interaction.current === revision;
        if (result.kind === 'apply') {
          const k = itemKey(result.selection.ref);
          const affected = new Set([
            k,
            ...result.items.map(({ ref }) => itemKey(ref)),
          ]);
          const id = result.receiptId;
          const accepted = result.items.find(({ ref }) => itemKey(ref) === k);
          if (accepted && latest.current.key === k)
            opened.current = binding + ':' + k + ':' + accepted.scopeVersion;
          if (navigate) {
            setMarkers((items) => [
              {
                action: result.choice,
                actionId: id,
                title,
                slot: slots.find(({ key }) => affected.has(key)),
                fence,
              },
              ...items,
            ]);
            timers.current.set(
              id,
              setTimeout(() => {
                setMarkers((items) =>
                  items.filter(({ actionId }) => actionId !== id),
                );
                timers.current.delete(id);
              }, 5000),
            );
          }
        }
        latest.current.onResult({
          result,
          fence,
          order,
          invalidations,
          navigate,
        });
      },
      failed(error: unknown, fence: AccessFence, retry?: () => void) {
        const target = origin?.ref;
        // An Undo denial can concern another part of a split. It doesn't
        // prove that the current triage item itself became unreadable.
        if (
          error instanceof ApiError &&
          error.code === 'not_found' &&
          target &&
          label !== 'undo'
        )
          triage?.unavailable(target);
        if (interaction.current !== revision) return;
        setFailure({
          key: target ? itemKey(target) : (key ?? ''),
          fence,
          action: label,
          retry,
        });
      },
    };
  }
  function choose(target: ViewRow, kind: Choice, via: Via) {
    const k = itemKey(target.itemRef);
    const action = choiceFor(target);
    const access = readPreviewAccess?.(k);
    if (
      !safe(k) ||
      !action ||
      !controller ||
      (readPreviewAccess &&
        (!access ||
          access.contentAt !== live?.previewContentAt ||
          access.invalidatedAt !== live?.projection.invalidations?.get(k) ||
          access.withdrawnAt !== live?.withdrawnAt.get(k))) ||
      (via === 'preview' && !linkIsCurrent())
    )
      return;
    const origin = {
      ref: target.itemRef,
      ...(triage ? {} : { occurrence: occurrenceKey(target) }),
    };
    const label =
      action.activeChoice?.kind === kind
        ? 'undo'
        : kind === 'done'
          ? 'mark done'
          : 'mute';
    const title =
      target.fields.title ?? (k === key ? current?.title : undefined);
    controller.choose(
      origin,
      action,
      kind,
      via,
      surface(origin, label, text(title)),
    );
  }
  function undo(id: string | undefined, via: Via) {
    if (
      id &&
      binding &&
      latest.current.active &&
      (via !== 'preview' || linkIsCurrent())
    )
      controller?.undo(id, via, surface(undefined, 'undo'));
  }
  const matchingFailure =
    failure && (!triage || !failure.key || (failure.key === key && shown))
      ? failure
      : undefined;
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
        target.itemRef.id === fresh?.itemRef.id
          ? fresh
          : await session.client.getItemPreview({
              params: { id: target.itemRef.id },
              query: { view: live.viewId },
            });
      const link = detail.links[0];
      const view = latest.current.live;
      const k = itemKey(target.itemRef);
      const access = readPreviewAccess?.(k);
      if (
        !link ||
        !safe(k) ||
        !view?.marker ||
        (readPreviewAccess && !access) ||
        !itemReadIsCurrent(
          detail.marker,
          access?.marker ?? view.marker,
          Math.max(
            access?.invalidatedAt ?? -1,
            access?.contentAt ?? -1,
            access?.withdrawnAt ?? -1,
            view.projection.invalidations?.get(k) ?? -1,
            view.withdrawnAt.get(k) ?? -1,
          ),
        )
      )
        return;
      await openSource(link.url);
      if (
        detail.attention &&
        safe(itemKey(target.itemRef)) &&
        (k !== key || latest.current.stamp === stamp) &&
        (!triage || latest.current.stamp === stamp)
      )
        writeOpen(target, detail.attention.scopeVersion, 'opened');
    };
    void open().catch(() => {
      const k = itemKey(target.itemRef);
      if (safe(k))
        setFailure({
          key: k,
          fence: new Map([[k, live.withdrawnAt.get(k)]]),
          action: 'open in source',
        });
    });
  }
  const undoItem = (via: Via): MenuItem => ({
    kind: 'action',
    id: 'undo',
    label: shortcutAction('undo').label,
    icon: icons.undo,
    disabled: busy || !eligible.length,
    ...(shortcuts
      ? via === 'preview'
        ? controlHint(shortcuts, 'undo')
        : { hint: hintFor(shortcuts, 'undo') }
      : {}),
    onSelect: () => undo(eligible[0], via),
  });
  const menu = (target: ViewRow, via: Via): MenuItem[] => [
    ...(['done', 'mute', 'openInSource'] as const).map((id) => ({
      kind: 'action' as const,
      ...(id === 'openInSource'
        ? {}
        : { checked: choiceFor(target)?.activeChoice?.kind === id }),
      id,
      label: shortcutAction(id).label,
      icon: icons[id],
      ...(shortcuts ? { hint: hintFor(shortcuts, id) } : {}),
      disabled:
        id === 'openInSource' ? !openSource : busy || !choiceFor(target),
      onSelect: () =>
        id === 'openInSource' ? openInSource(target) : choose(target, id, via),
    })),
    undoItem(via),
  ];
  const showMarkers = markers.filter(
    (entry) => !retired.has(entry.actionId) && feedbackIsSafe(entry),
  );
  const canUndoEntry = ({ actionId }: ChoiceEntry) =>
    !busy && eligible.includes(actionId);
  const nextHint = ({ actionId }: ChoiceEntry) =>
    eligible[0] === actionId && shortcuts
      ? hintFor(shortcuts, 'undo')
      : undefined;
  const markerNode = (entry: ChoiceEntry) => (
    <UndoMarker
      title={entry.title}
      action={entry.action === 'done' ? 'Done' : 'Muted'}
      onUndo={
        canUndoEntry(entry) ? () => undo(entry.actionId, 'row_menu') : undefined
      }
      nextHint={nextHint(entry)}
    />
  );
  const offscreen = showMarkers.filter((entry) => entry.slot === undefined);
  const previewActions =
    current && row && !triage
      ? // Ask belongs before Open in source; Reading mode belongs after it.
        (['done', 'mute', 'openInSource'] as const).map((id) => ({
          kind: 'action' as const,
          id,
          label: shortcutAction(id).label,
          icon: icons[id],
          ...(shortcuts ? controlHint(shortcuts, id) : {}),
          ...(id === 'openInSource'
            ? {}
            : { checked: action?.activeChoice?.kind === id }),
          disabled:
            id === 'openInSource'
              ? !fresh || !openSource || !current.links.length
              : !fresh || busy || !scope,
          onSelect: () =>
            id === 'openInSource'
              ? openInSource(row)
              : choose(row, id, 'preview'),
        }))
      : [];
  function linkIsCurrent() {
    const displayed = latest.current;
    if (
      !fresh ||
      !live ||
      !session ||
      !key ||
      !binding ||
      selectionRevision.current !== selectionInteraction ||
      !displayed.active ||
      displayed.binding !== binding ||
      displayed.key !== key ||
      displayed.stamp !== stamp ||
      !displayed.shown ||
      displayed.current !== current
    )
      return false;
    const now = displayed.readPreviewAccess?.(key);
    if (
      !now ||
      now.session !== session.id ||
      now.viewId !== live.viewId ||
      now.generation !== live.generation ||
      now.contentAt !== live.previewContentAt ||
      now.invalidatedAt !== live.projection.invalidations?.get(key) ||
      now.withdrawnAt !== live.withdrawnAt.get(key)
    )
      return false;
    const barrier = Math.max(
      now.contentAt ?? -1,
      now.invalidatedAt ?? -1,
      now.withdrawnAt ?? -1,
    );
    return itemReadIsCurrent(
      fresh.marker,
      now.marker,
      barrier < 0 ? undefined : barrier,
    );
  }

  const activateLink =
    openMarkdownLink && readPreviewAccess
      ? (url: string) => {
          const opener = latest.current.openMarkdownLink;
          if (!opener || !linkIsCurrent()) return;
          const failed = () => {
            if (linkIsCurrent()) setLinkFailure(documentScope);
          };
          // A notice already applied to the engine wins over the old React tree.
          // Nothing asynchronous may run between the guard and this dispatch.
          try {
            void opener(url).catch(failed);
          } catch {
            failed();
          }
        }
      : undefined;

  const previewNode =
    current && row ? (
      <OpenConversation
        key={documentStamp}
        scope={anchorScope}
        marker={current.marker}
        memory={previewMemory}
        artwork={
          timeline && session && key
            ? {
                preview: current,
                session,
                view: live?.viewId,
                allowed:
                  !!live?.marker &&
                  itemReadIsCurrent(
                    current.marker,
                    live.marker,
                    live.previewEmojiAt,
                  ),
                current: () => {
                  const access = readPreviewAccess?.(key);
                  return (
                    (!readPreviewAccess || !!access) &&
                    (!access ||
                      itemReadIsCurrent(
                        current.marker,
                        access.marker,
                        access.emojiAt,
                      ))
                  );
                },
              }
            : undefined
        }
        title={current.title}
        {...headerFacts(current, preset, shownProperty)}
        overflow={
          triage
            ? undefined
            : {
                items: [...previewActions, undoItem('preview')],
                focusOwner: documentStamp,
                onFocusFallback: onPreviewFocusFallback,
              }
        }
        actions={
          triage ? (
            <IconButton
              variant="ghost"
              icon={icons.openInSource}
              label={shortcutAction('openInSource').label}
              {...(shortcuts ? controlHint(shortcuts, 'openInSource') : {})}
              disabled={!openSource || !current.links.length}
              onClick={() => openInSource(row)}
            />
          ) : (
            previewActions.map(
              ({
                id,
                icon,
                label,
                checked,
                disabled,
                onSelect,
                hint,
                shortcut,
              }) => (
                <IconButton
                  key={id}
                  variant="ghost"
                  icon={icon}
                  label={label}
                  disabled={disabled}
                  {...(hint === undefined ? {} : { hint })}
                  {...(shortcut === undefined ? {} : { shortcut })}
                  {...(checked === undefined
                    ? { onClick: onSelect }
                    : { pressed: checked, onPressedChange: onSelect })}
                />
              ),
            )
          )
        }
      >
        {(emoji) => (
          <>
            {linkFailure !== undefined && linkFailure === documentScope && (
              <ActionFailure action="open link" />
            )}
            {timeline && session && key && (
              <LiveConversationTimeline
                key={selection}
                preview={current}
                emoji={emoji}
                timeline={timeline}
                session={session}
                conversationKey={key}
                withdrawnAt={live?.withdrawnAt.get(key)}
                admittedProfileEpoch={preview?.profileEpoch}
                interactive={active}
                isCurrent={linkIsCurrent}
                openExternal={activateLink}
                failed={() => setLinkFailure(documentScope)}
                focusFallback={onPreviewFocusFallback}
              />
            )}
          </>
        )}
      </OpenConversation>
    ) : previewFailed === stamp && selection ? (
      <ActionFailure
        action="load preview"
        retry={() => setReload((n) => n + 1)}
      />
    ) : undefined;
  return {
    admittedPreview: fresh,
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
    toast:
      offscreen.length || notice ? (
        <ToastStack
          notices={[
            ...(notice ? [notice] : []),
            ...offscreen.map((entry): Notice => ({
              id: entry.actionId,
              message:
                (entry.action === 'done' ? 'Done: ' : 'Muted: ') + entry.title,
              duration: Infinity,
              action: canUndoEntry(entry)
                ? {
                    label: 'Undo',
                    run: () => undo(entry.actionId, 'row_menu'),
                    hint: nextHint(entry),
                  }
                : undefined,
              onDismiss: () => {
                clearTimeout(timers.current.get(entry.actionId));
                timers.current.delete(entry.actionId);
                setMarkers((items) => items.filter((item) => item !== entry));
              },
            })),
          ]}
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
      undo: () => undo(eligible[0], 'keyboard'),
    },
    pressed: action?.activeChoice?.kind,
    canChoose: !busy && !!scope && (!triage || !!current),
    canOpenSource:
      !!openSource && !!row && (!triage || !!current?.links.length),
    buttons: {
      done: () => row && current && choose(row, 'done', 'preview'),
      mute: () => row && current && choose(row, 'mute', 'preview'),
      openInSource: () => row && current && openInSource(row),
    },
    canUndo: !busy && !!eligible.length,
  };
}
