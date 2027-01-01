import {
  marker,
  viewPatch,
  type BuiltinViewKey,
  type ExtendedItemAttention,
  type ItemPreview,
  type StreamEvent,
  type ViewDirectory,
  type ViewPreset,
  type ViewProperty,
  type ViewPatch,
  type ViewGroup,
  type ViewRow,
} from '@accomplice/contract';

const at = Date.UTC(2026, 11, 2, 19);
const catalog: ViewPreset['catalog'] = [
  {
    property: 'title',
    label: 'Title',
    kind: 'text',
    sortable: false,
    groupable: false,
  },
  {
    property: 'state',
    label: 'State',
    kind: 'text',
    sortable: false,
    groupable: false,
  },
  {
    property: 'attention',
    label: 'Attention',
    kind: 'choice',
    choices: ['none', 'watch', 'input'],
    sortable: true,
    groupable: true,
  },
  {
    property: 'labels',
    label: 'Topics',
    kind: 'labels',
    sortable: false,
    groupable: true,
  },
  {
    property: 'priority',
    label: 'Priority',
    kind: 'choice',
    choices: ['low', 'high'],
    sortable: true,
    groupable: true,
  },
  {
    property: 'lastActivityAt',
    label: 'Last activity',
    kind: 'date',
    sortable: true,
    groupable: true,
  },
];
const label = { todo: 'To do', 'catch-up': 'Catch up', all: 'All' } as const;
const keys = ['todo', 'catch-up', 'all'] as const;
const scopeVersion = 'V'.repeat(43);
const checkpoint = (position: number) =>
  marker.parse(
    btoa(JSON.stringify([1, 'fixture-views', position])).replace(/=+$/, ''),
  );
const prop = (
  property: string,
  value: string | string[] | number,
): ViewProperty => ({ property, state: 'set', stale: false, value });
const samples = [
  {
    title: 'Approve launch checklist',
    state: 'Waiting for your sign-off',
    unread: true,
    tags: ['Launch', 'Docs'],
    priority: 'high',
  },
  {
    title: 'Review deployment notes',
    unread: false,
    tags: ['Launch'],
    priority: 'low',
  },
  {
    title: 'Confirm support handoff',
    state: 'Support requested a review',
    unread: true,
    tags: ['Support'],
    priority: 'high',
  },
  {
    title: 'Read rollout digest',
    state: 'Latest dry run is complete',
    unread: true,
    tags: ['Launch'],
    priority: 'low',
  },
] as const;
const baseRows: ViewRow[] = samples.map((sample, index) => {
  const id = 'r-' + String(index + 1).repeat(43);
  return {
    itemRef: { kind: 'conversation', id },
    occurrenceId: id,
    unread: sample.unread,
    fields: {
      title: sample.title,
      ...('state' in sample ? { state: sample.state } : {}),
    },
    action: { scopeVersion, checking: false, activeChoice: null },
    properties: [
      prop('attention', index === 3 ? 'watch' : 'input'),
      prop('labels', [...sample.tags]),
      prop('priority', sample.priority),
      prop('lastActivityAt', at - index * 86_400_000),
    ],
  };
});

/** Invented, in-memory service data for the normal Mac shell, including its SSE mutations. */
export function createLiveViewsFixture(
  extraTodoRows = 0,
  emptyTodo = false,
  orderedHeader = false,
) {
  const rows = [
    ...baseRows.map((row) => ({ ...row })),
    ...Array.from({ length: extraTodoRows }, (_, i): ViewRow => {
      const id = 'r-extra-' + (i + 1);
      return {
        ...baseRows[0]!,
        itemRef: { kind: 'conversation', id },
        occurrenceId: id,
        fields: { title: 'Extra review ' + (i + 1) },
      };
    }),
  ];
  let position = 1;
  let arrivals: ViewRow[] = [];
  const settings = new Map<BuiltinViewKey, ViewPatch>();
  const denied = new Set<string>();
  let allSnapshots = 0;
  let viewWrites = 0;
  let viewReceipt: { promise: Promise<void>; release: () => void } | undefined;
  let reads = 0;
  let whyWording = 'Check the release order.';
  const removedMessages = new Set<string>();
  let nextPreview: { resolve: () => void; promise: Promise<void> } | undefined;
  let delayed = false;
  let replacement:
    | { view: BuiltinViewKey; promise: Promise<void>; release: () => void }
    | undefined;
  const watching = new Set(
    (emptyTodo ? rows : [rows[3]!]).map(({ itemRef }) => itemRef.id),
  );
  const choices = new Map<
    string,
    { kind: 'done' | 'mute'; actionId: string }
  >();
  const predecessors = new Map<
    string,
    { kind: 'done' | 'mute'; actionId: string }
  >();
  const breakthrough = new Set<string>();
  const suppresses = (id: string) =>
    choices.has(id) &&
    !(choices.get(id)?.kind === 'mute' && breakthrough.has(id));
  const opened = new Map<string, number>();
  const openRequests: string[] = [];
  const scopes = new Map<string, string>();
  const scopeOf = (id: string) => scopes.get(id) ?? scopeVersion;
  const subscribers = new Set<{
    key: BuiltinViewKey;
    send: (events: StreamEvent[]) => void;
  }>();
  const member = (key: BuiltinViewKey) =>
    [...arrivals, ...rows].filter((row) => {
      const { itemRef } = row;
      return (
        !denied.has(itemRef.id) &&
        (key === 'all' ||
          (!suppresses(itemRef.id) &&
            (key === 'todo'
              ? !watching.has(itemRef.id)
              : watching.has(itemRef.id) && !opened.has(itemRef.id))))
      );
    });
  const directory = (): ViewDirectory => ({
    views: keys.map((key) => {
      const items = member(key);
      const { group, ...patch } = settings.get(key) ?? {};
      return {
        key,
        catalog: orderedHeader
          ? [
              ...catalog,
              {
                property: 'whyHeadline',
                label: 'Why',
                kind: 'text',
                sortable: false,
                groupable: false,
              },
              {
                property: 'topAsk',
                label: 'Top ask',
                kind: 'text',
                sortable: false,
                groupable: false,
              },
            ]
          : catalog,
        counts: {
          total: items.length,
          unread: items.filter(
            (row) => row.unread && !opened.has(row.itemRef.id),
          ).length,
        },
        definition: {
          id: 'local-' + key,
          ownerId: 'local',
          itemKind: key === 'todo' ? 'eligible' : 'conversation',
          name: label[key],
          sort: patch.sort ?? [
            { property: 'lastActivityAt', direction: 'desc' },
          ],
          rowProperties:
            patch.rowProperties ?? catalog.map(({ property }) => property),
          pinnedPreviewProperties:
            patch.pinnedPreviewProperties ??
            (orderedHeader
              ? ['title', 'topAsk', 'state']
              : ['state', 'priority']),
          previewFold: patch.previewFold,
          shipped: true,
          pinned: patch.pinned ?? false,
          group: group ?? undefined,
          hideEmptyGroups: patch.hideEmptyGroups,
          previewWidth: patch.previewWidth,
        },
      };
    }),
  });
  const groupsFor = (key: BuiltinViewKey): ViewGroup[] | undefined => {
    const property = settings.get(key)?.group;
    if (!property) return;
    const buckets = new Map<string, ViewGroup>();
    for (const row of member(key)) {
      const p = row.properties?.find((p) => p.property === property);
      const labels =
        p?.state === 'set'
          ? Array.isArray(p.value)
            ? p.value
            : [p.value]
          : [p?.state === 'empty' ? 'Empty' : 'Not yet known'];
      for (const value of labels) {
        const label = String(value);
        const group = buckets.get(label) ?? {
          id: 'g-' + label.replaceAll(' ', '-'),
          label,
          count: 0,
          items: [],
        };
        group.items.push(row.itemRef);
        group.count++;
        buckets.set(label, group);
      }
    }
    return Array.from(buckets.values()).sort((a, b) =>
      a.label === 'Launch'
        ? -1
        : b.label === 'Launch'
          ? 1
          : a.label.localeCompare(b.label),
    );
  };
  const groupEdit = (key: BuiltinViewKey): StreamEvent => {
    const groups = groupsFor(key);
    return {
      type: 'view-groups',
      position,
      viewId: 'local-' + key,
      order: groups?.map(({ id }) => id) ?? null,
      replacements: groups ?? [],
    };
  };
  const caught = (): StreamEvent => ({
    type: 'caught-up',
    marker: checkpoint(position),
    position,
  });
  const keyFor = (view: string | null) =>
    keys.find((key) => 'local-' + key === view);
  const detail = (row: ViewRow): ExtendedItemAttention => {
    const id = row.itemRef.id;
    const activeChoice = choices.get(id) ?? null;
    return {
      itemId: id,
      scopeVersion: scopeOf(id),
      activeChoice,
      checking: false,
      suppressed: suppresses(id),
      lastOpenedAt: opened.get(id) ?? null,
      breakthrough:
        activeChoice?.kind === 'mute' && breakthrough.has(id)
          ? 'muted · asked you'
          : null,
      partsMarkedEarlier: null,
      state: 'set',
      topAsk: null,
      attention: suppresses(id) ? 'none' : watching.has(id) ? 'watch' : 'input',
      importance: 'high',
      headline: 'Review requested',
      why: {
        matches: [],
        corrections: null,
        checking: false,
        model: [],
        choice: null,
        importanceMatches: null,
      },
    };
  };
  const readyRow = (row: ViewRow): ViewRow => ({
    ...row,
    action: {
      scopeVersion: scopeOf(row.itemRef.id),
      activeChoice: choices.get(row.itemRef.id) ?? null,
      checking: false,
    },
    unread: !opened.has(row.itemRef.id) && !!row.unread,
  });
  function publish(
    before: Map<BuiltinViewKey, ViewRow[]>,
    row: ViewRow,
    opening = false,
    withdrawal = false,
  ) {
    position++;
    for (const { key, send } of subscribers) {
      const viewId = 'local-' + key;
      const previous = before.get(key)!;
      const current = member(key);
      const events: StreamEvent[] = withdrawal
        ? [
            {
              type: 'withdrawn',
              itemRefs: [row.itemRef],
              early: true,
              position,
            },
          ]
        : [];
      if (!withdrawal)
        events.push({
          type: 'preview-invalidated',
          position,
          itemRef: row.itemRef,
        });
      if (!withdrawal && previous.includes(row) && !current.includes(row))
        events.push({
          type: 'view-left',
          viewId,
          itemRef: row.itemRef,
          position,
          reason: opening ? 'opened' : 'ordinary',
        });
      if (!previous.includes(row) && current.includes(row))
        events.push({
          type: 'view-entered',
          viewId,
          itemRef: row.itemRef,
          row: readyRow(row),
          position,
          after: current[current.indexOf(row) - 1]?.itemRef ?? null,
        });
      if (previous.includes(row) && current.includes(row))
        events.push({
          type: 'view-row',
          viewId,
          itemRef: row.itemRef,
          row: readyRow(row),
          position,
        });
      if (settings.get(key)?.group) events.push(groupEdit(key));
      events.push(
        { type: 'view-directory', directory: directory(), position },
        caught(),
      );
      send(events);
    }
  }
  const before = () => new Map(keys.map((key) => [key, member(key)]));
  const missing = () =>
    Response.json(
      { error: { code: 'not_found', message: 'Invented item not found' } },
      { status: 404 },
    );

  function handle(
    url: URL,
    init: RequestInit | undefined,
  ): Response | Promise<Response> | undefined {
    const path = url.pathname;
    if (path === '/v1/settings')
      return Response.json({
        openDwellThresholdMs: orderedHeader ? 60_000 : 1500,
      });
    if (path === '/v1/views') return Response.json(directory());
    const patchKey = keyFor(path.slice('/v1/views/'.length));
    if (patchKey && init?.method === 'PATCH') {
      viewWrites++;
      const patch = viewPatch.parse(JSON.parse(String(init.body)));
      settings.set(patchKey, { ...settings.get(patchKey), ...patch });
      position++;
      for (const { key, send } of subscribers)
        send([
          ...(key === patchKey && 'group' in patch ? [groupEdit(key)] : []),
          { type: 'view-directory', directory: directory(), position },
          caught(),
        ]);
      const reply = Response.json(
        directory().views.find(({ key }) => key === patchKey)!.definition,
      );
      return viewReceipt ? viewReceipt.promise.then(() => reply) : reply;
    }
    const snapshot = /^\/v1\/views\/(local-[a-z-]+)\/snapshot$/.exec(path);
    if (snapshot) {
      const key = keyFor(snapshot[1]!);
      if (!key) return missing();
      if (key === 'all') allSnapshots++;
      const respond = () => {
        const items = member(key).map(readyRow);
        return Response.json({
          viewId: 'local-' + key,
          items,
          count: items.length,
          marker: checkpoint(position),
          directory: directory(),
          groups: groupsFor(key),
        });
      };
      return replacement?.view === key
        ? replacement.promise.then(respond)
        : respond();
    }
    const subscribed =
      path === '/v1/stream' ? keyFor(url.searchParams.get('views')) : undefined;
    if (subscribed) {
      init?.signal?.throwIfAborted();
      let detach: (() => void) | undefined;
      const body = new ReadableStream<Uint8Array>({
        start(wire) {
          const subscribe = {
            key: subscribed,
            send(events: StreamEvent[]) {
              wire.enqueue(
                new TextEncoder().encode(
                  events
                    .map((event) => 'data: ' + JSON.stringify(event) + '\n\n')
                    .join(''),
                ),
              );
            },
          };
          // Mirror the service heartbeat so an idle fixture does not trigger SDK reconnects.
          const heartbeat = setInterval(() => {
            subscribe.send([{ type: 'heartbeat', position }]);
          }, 15_000);
          detach = () => {
            clearInterval(heartbeat);
            subscribers.delete(subscribe);
            init?.signal?.removeEventListener('abort', detach!);
          };
          subscribers.add(subscribe);
          init?.signal?.addEventListener('abort', detach, { once: true });
          subscribe.send([caught()]);
        },
        cancel() {
          detach?.();
        },
      });
      return new Response(body, {
        headers: { 'content-type': 'text/event-stream' },
      });
    }
    const item =
      /^\/v1\/items\/([^/]+)\/(preview|attention|done|mute|open)$/.exec(path);
    if (item) {
      const row = [...arrivals, ...rows].find(
        (row) => row.itemRef.id === item[1],
      );
      if (!row || denied.has(row.itemRef.id)) return missing();
      if (item[2] === 'attention') return Response.json(detail(row));
      if (item[2] === 'preview') {
        if (!keyFor(url.searchParams.get('view'))) return missing();
        reads++;
        const ordered = orderedHeader && row.itemRef.id === rows[0]?.itemRef.id;
        const reply = Response.json({
          itemRef: row.itemRef,
          marker: checkpoint(position),
          title: String(row.fields.title),
          place: 'Release planning',
          pins: [
            prop('state', String(row.fields.state ?? 'Ready for review')),
            row.properties!.find(({ property }) => property === 'priority')!,
            ...(ordered ? [prop('whyHeadline', whyWording)] : []),
          ],
          places: [],
          messages: Array.from({ length: ordered ? 30 : 1 }, (_, i) => ({
            id: ordered ? 'ordered-' + i : 'fixture-message',
            text: ordered
              ? 'Delivery note ' + (i + 1)
              : row.itemRef.id.startsWith('r-extra-')
                ? 'Preview for ' + String(row.fields.title)
                : 'The draft is ready for review.',
            at: at + i * 60000,
            author: 'Jamie',
            authorKey: null,
            placeKey: null,
            originalUrl: null,
            ...(ordered &&
              i === 8 && {
                resolvedMarkdown:
                  '[Sample release notes](https://example.test/release-notes)',
              }),
          })).filter(({ id }) => !removedMessages.has(id)),
          asks: ordered
            ? {
                state: 'set',
                stale: true,
                checking: false,
                headlineAskId: 'example-ask',
                handled: [],
                value: [
                  {
                    id: 'example-ask',
                    since: at,
                    kind: 'decision',
                    status: 'outstanding',
                    asker: {
                      itemKind: 'participant',
                      itemId: '00000000-0000-4000-8000-000000000001',
                    },
                    restored: false,
                    mergeOrigin: false,
                    text: 'Confirm which package goes out first and whether to publish the notes with it.',
                  },
                ],
              }
            : null,
          attention: detail(row),
          links: [
            {
              label: 'Open in Slack',
              url: 'https://app.slack.com/archives/CFIXTURE/p1234567890123456',
            },
          ],
        } satisfies ItemPreview);
        if (nextPreview && !delayed) {
          delayed = true;
          return nextPreview.promise.then(() => reply);
        }
        return reply;
      }
      if (init?.method !== 'POST') return missing();
      if (item[2] === 'open') {
        const body = JSON.parse(String(init.body)) as { scopeVersion: string };
        if (body.scopeVersion !== scopeOf(row.itemRef.id))
          return Response.json(
            {
              error: {
                code: 'attention_scope_changed',
                message: 'Invented item changed',
              },
            },
            { status: 409 },
          );
        openRequests.push(row.itemRef.id);
      }
      const actionId = crypto.randomUUID();
      const previous = before();
      opened.set(row.itemRef.id, Date.now());
      if (item[2] === 'done' || item[2] === 'mute') {
        const prior = choices.get(row.itemRef.id);
        if (prior) predecessors.set(actionId, prior);
        choices.set(row.itemRef.id, { kind: item[2], actionId });
      }
      publish(previous, row, item[2] === 'open');
      return Response.json({ actionId, items: [detail(row)] });
    }
    const undo = /^\/v1\/actions\/([^/]+)\/undo$/.exec(path);
    if (undo && init?.method === 'POST') {
      const row = [...arrivals, ...rows].find(
        ({ itemRef }) => choices.get(itemRef.id)?.actionId === undo[1],
      );
      if (!row || denied.has(row.itemRef.id)) return missing();
      const previous = before();
      choices.delete(row.itemRef.id);
      const prior = predecessors.get(undo[1]!);
      if (prior) choices.set(row.itemRef.id, prior);
      publish(previous, row);
      return Response.json({
        actionId: crypto.randomUUID(),
        items: [detail(row)],
      });
    }
  }
  function holdView(view: BuiltinViewKey) {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    replacement = { view, promise, release };
    for (const { key, send } of subscribers)
      if (key === view)
        send([
          { type: 'snapshot-required', position, reason: 'not-replayable' },
        ]);
  }
  return Object.assign(handle, {
    breakthrough: (index: number) => {
      breakthrough.add(rows[index]!.itemRef.id);
    },
    allSnapshots: () => allSnapshots,
    followingAll: () => [...subscribers].some(({ key }) => key === 'all'),
    receiptOnly: () => {
      for (const { send } of subscribers)
        send([{ type: 'heartbeat', position }]);
    },
    holdAll: () => holdView('all'),
    holdView,
    releaseAll: () => {
      replacement?.release();
      replacement = undefined;
    },
    rename: (index: number, title: string) => {
      const previous = before();
      const row = rows[index]!;
      row.fields = { ...row.fields, title };
      publish(previous, row);
    },
    arrive: (atEnd = false) => {
      const prior = before();
      const row = {
        ...rows[0]!,
        itemRef: { kind: 'conversation', id: 'r-' + '9'.repeat(43) },
        occurrenceId: 'r-' + '9'.repeat(43),
        fields: { title: 'New input arrived' },
      };
      if (atEnd) rows.push(row);
      else arrivals = [row];
      publish(prior, row);
    },
    /** The item changed, and the app hasn't heard yet. */
    changeScope: (index: number) =>
      scopes.set(rows[index]!.itemRef.id, 'W'.repeat(43)),
    viewWrites: () => viewWrites,
    holdViewReceipt: () => {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      viewReceipt = { promise, release };
    },
    releaseViewReceipt: () => {
      viewReceipt?.release();
      viewReceipt = undefined;
    },
    previewReads: () => reads,
    changeWhy: (value: string) => {
      whyWording = value;
      publish(before(), rows[0]!);
    },
    removeMessage: (id: string) => {
      removedMessages.add(id);
      publish(before(), rows[0]!);
    },
    holdPreview: () => {
      delayed = false;
      let resolve!: () => void;
      const promise = new Promise<void>((finish) => {
        resolve = finish;
      });
      nextPreview = { promise, resolve };
    },
    previewWaiting: () => delayed,
    purgePreview: () => {
      position++;
      for (const { send } of subscribers)
        send([{ type: 'preview-content-invalidated', position }, caught()]);
    },
    releasePreview: () => {
      nextPreview?.resolve();
      nextPreview = undefined;
      delayed = false;
    },
    invalidateView: () => {
      position++;
      for (const { key, send } of subscribers)
        send([
          {
            type: 'view-directory',
            directory: {
              views: directory().views.filter((view) => view.key !== key),
            },
            position,
          },
          caught(),
        ]);
    },
    withdraw: (index: number) => {
      const row = rows[index]!;
      const prior = before();
      denied.add(row.itemRef.id);
      publish(prior, row, false, true);
    },
    watch: (index: number) => {
      const prior = before();
      const row = rows[index]!;
      watching.add(row.itemRef.id);
      publish(prior, row);
    },
    opened: (index: number) => opened.has(rows[index]!.itemRef.id),
    /** How many times the app recorded an open of this item. */
    opens: (index: number) =>
      openRequests.filter((id) => id === rows[index]!.itemRef.id).length,
  });
}
