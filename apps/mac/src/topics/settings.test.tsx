// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createClient } from '@accomplice/sdk';
import { SettingsPage } from '@accomplice/ui';
import {
  marker,
  type StreamEvent,
  type TopicTarget,
  type TopicDetail,
} from '@accomplice/contract';
import {
  docs,
  docsId,
  launch,
  launchId,
  mapId,
  summary,
} from '../settings/topics.test-support.js';
import { TopicsSettings } from './settings.js';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.useFakeTimers();
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    value: vi.fn(),
    configurable: true,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((el) => el.textContent === name)!;
const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(25);
  });
const click = async (name: string) => {
  await act(async () => button(name).click());
  await tick();
};
const combo = (label: string) =>
  host.querySelector<HTMLButtonElement>(
    `[role="combobox"][aria-label="${label}"]`,
  )!;
const press = (key: string, target: Element) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
    );
  });
async function choose(label: string, name: string) {
  const trigger = combo(label);
  expect(trigger.disabled).toBe(false);
  act(() => trigger.focus());
  await press('Enter', trigger);
  await tick();
  const option = [...host.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent === name,
  );
  expect(option, name).toBeDefined();
  await press('Enter', option!);
  await tick();
}
const dialog = () => host.querySelector('[role="dialog"]');
const feedback = (control: Element) =>
  control.closest('.ac-ui-settings-field')!.querySelector('.ac-ui-field-note')!;
const person = {
  id: docsId,
  name: 'Sam',
  membershipRevision: docsId,
  kind: 'person',
  self: false,
  inactive: false,
  accounts: [
    { id: docsId, sourceId: 'test-source', name: 'Sam', handle: null },
  ],
} as const;
const field = (name: string) =>
  [...host.querySelectorAll('label')].find((el) => el.textContent === name)
    ?.control as HTMLInputElement | HTMLTextAreaElement;
const value = async (name: string, text: string) => {
  const node = field(name);
  await act(async () => {
    const prototype =
      node instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(node, text);
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const blur = (name: string) =>
  act(async () =>
    field(name).dispatchEvent(new FocusEvent('focusout', { bubbles: true })),
  );
const delayReply = <T,>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};
const changes = (
  item: TopicDetail,
  body: Partial<
    Pick<
      TopicDetail,
      'name' | 'description' | 'status' | 'relationship' | 'weightOverride'
    >
  >,
): TopicDetail => {
  const next = { ...item, ...body, revision: item.revision + 1 };
  const computed =
    next.status !== 'active' || !next.relationship.includes('owner')
      ? 'low'
      : 'high';
  return {
    ...next,
    computedWeight: computed,
    effectiveWeight: next.weightOverride ?? computed,
  };
};

function fixture(initial: TopicDetail[] = [launch, docs], mapped = true) {
  const topics = new Map(initial.map((detail) => [detail.id, detail]));
  const calls: {
    path: string;
    method: string;
    body?: Partial<TopicDetail> & {
      sourceTopicId?: string;
      peopleIds?: string[];
      target?: TopicTarget;
    };
    key: string | null;
  }[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array>;
  let firstList: Response | Promise<Response> | undefined;
  let firstWrite: Response | Promise<Response> | undefined;
  let firstMapping: Response | undefined;
  let heldRead: Promise<Response> | undefined;
  let unavailable = false;
  let mappedTopic = mapped ? launchId : undefined;
  const mappingTarget = { kind: 'place', sourceId: 'test-source', id: docsId };
  const emit = (event: StreamEvent) =>
    stream.enqueue(
      new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'),
    );
  const client = createClient({
    baseUrl: 'http://127.0.0.1:43127',
    secret: 'fixture',
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? 'GET';
      const body = (
        init?.body ? JSON.parse(String(init.body)) : {}
      ) as Partial<TopicDetail> & {
        sourceTopicId?: string;
        peopleIds?: string[];
        target?: TopicTarget;
      };
      calls.push({
        path,
        method,
        body,
        key: new Headers(init?.headers).get('idempotency-key'),
      });
      if (path === '/v1/views/personal-topics/snapshot')
        return Response.json({
          viewId: 'personal-topics',
          items: [],
          count: 0,
          marker: 'start',
        });
      if (path === '/v1/stream')
        return new Response(
          new ReadableStream({
            start(wire) {
              stream = wire;
              emit({
                type: 'caught-up',
                position: 1,
                marker: marker.parse('start'),
              });
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
      if (path === '/v1/participants')
        return Response.json({ participants: [person], nextCursor: null });
      if (path === '/v1/topic-mapping-options')
        return Response.json({
          options: unavailable
            ? []
            : [{ target: mappingTarget, label: 'Invented channel' }],
          nextCursor: null,
        });
      if (path === '/v1/topics' && method === 'GET') {
        const reply = firstList;
        firstList = undefined;
        return (
          reply ??
          Response.json({
            topics: [...topics.values()].map(summary),
            nextCursor: null,
          })
        );
      }
      if (path === '/v1/topics' && method === 'POST') {
        const detail: TopicDetail = {
          ...launch,
          name: body.name!,
          status: body.status ?? 'active',
          people: [],
          relationship: body.relationship ?? [],
          description: body.description ?? '',
          assignments: [],
          computedWeight: 'low',
          effectiveWeight: 'low',
        };
        topics.set(detail.id, detail);
        emit({
          type: 'count',
          viewId: 'personal-topics',
          position: 2,
          count: 0,
        });
        return Response.json(detail, { status: 201 });
      }
      const [, id, suffix] = /^\/v1\/topics\/([^/]+)(.*)$/.exec(path) ?? [];
      const item = topics.get(id ?? '');
      if (!item) throw new Error('Unexpected route ' + path);
      if (suffix === '/mappings' && method === 'POST') {
        if (firstMapping) {
          const result = firstMapping;
          firstMapping = undefined;
          return result;
        }
        mappedTopic = item.id;
        topics.set(item.id, { ...item, revision: item.revision + 1 });
        return Response.json(
          {
            mapping: {
              id: mapId,
              available: true,
              target: mappingTarget,
              label: 'Invented channel',
            },
            revision: item.revision + 1,
          },
          { status: 201 },
        );
      }
      if (suffix === '/mappings')
        return Response.json({
          mappings:
            mappedTopic !== item.id
              ? []
              : [
                  unavailable
                    ? { id: mapId, available: false }
                    : {
                        id: mapId,
                        available: true,
                        target: mappingTarget,
                        label: 'Invented channel',
                      },
                ],
          nextCursor: null,
        });
      if (suffix === '/mappings/' + mapId && method === 'DELETE') {
        mappedTopic = undefined;
        return new Response(null, { status: 204 });
      }
      if (method === 'GET') return heldRead ?? Response.json(item);
      if (method !== 'GET' && firstWrite) {
        const reply = firstWrite;
        firstWrite = undefined;
        return reply;
      }
      if (method === 'DELETE') {
        topics.delete(item.id);
        emit({
          type: 'count',
          viewId: 'personal-topics',
          position: 4,
          count: 0,
        });
        return new Response(null, { status: 204 });
      }
      if (suffix === '/merge') {
        topics.delete(body.sourceTopicId!);
        if (mappedTopic === body.sourceTopicId) mappedTopic = item.id;
      }
      const next = changes(
        item,
        suffix === '/archive'
          ? { status: 'archived' }
          : suffix === '/merge'
            ? {}
            : Object.fromEntries(
                Object.entries(body).filter(
                  ([k]) => !['revision', 'peopleIds'].includes(k),
                ),
              ),
      );
      if (body.peopleIds)
        next.people = body.peopleIds.map((id) => ({ id, name: person.name }));
      topics.set(item.id, next);
      emit({ type: 'count', viewId: 'personal-topics', position: 5, count: 0 });
      return Response.json(next);
    },
  });
  return {
    calls,
    writes: () => calls.filter(({ method }) => method !== 'GET'),
    mount: (setup = false) =>
      act(async () =>
        root.render(
          <SettingsPage
            title="Settings › Topics"
            sections={['Topics']}
            current="Topics"
            select={() => {}}
            back={() => {}}
          >
            <TopicsSettings
              client={client}
              setup={setup}
              starters={
                setup
                  ? [
                      {
                        placeId: docsId,
                        sourceId: 'test-source',
                        name: 'Invented channel',
                      },
                    ]
                  : []
              }
            />
          </SettingsPage>,
        ),
      ),
    firstList: (reply: Promise<Response> | Response) => {
      firstList = reply;
    },
    firstWrite: (reply: Promise<Response> | Response) => {
      firstWrite = reply;
    },
    failFirstMapping: () => {
      firstMapping = Response.json(
        { error: { code: 'internal_error', message: 'Invented' } },
        { status: 500 },
      );
    },
    invalidate: (reply: Promise<Response> | undefined) => {
      unavailable = true;
      heldRead = reply;
      emit({
        type: 'withdrawn',
        position: 3,
        itemRefs: [{ kind: 'topic', id: launchId }],
        early: true,
      });
    },
  };
}

test('first-run topic creation commits Owner explicitly and retries only a failed mapping', async () => {
  const fx = fixture([], false);
  fx.failFirstMapping();
  await fx.mount(true);
  await click('New topic');
  expect(combo('Relationship').textContent).toBe('Owner');
  expect(combo('Suggested channel mapping').textContent).toBe('No mapping');
  expect(fx.writes()).toHaveLength(0);
  await value('Name', 'New rollout');
  await value('Description', 'Decisions for rollout');
  await choose('Suggested channel mapping', 'Invented channel');
  expect(button('Create topic').getAttribute('data-variant')).toBe('secondary');
  await click('Create topic');
  expect(host.textContent).toContain(
    'Topic saved. Could not save the channel mapping.',
  );
  const [create, mapping] = fx.writes();
  expect(create?.body).toMatchObject({
    name: 'New rollout',
    description: 'Decisions for rollout',
    status: 'active',
    relationship: ['owner'],
  });
  expect(mapping?.path).toBe('/v1/topics/' + launchId + '/mappings');
  await click('Retry save');
  expect(fx.writes()).toHaveLength(3);
  expect(fx.writes()[2]).toEqual(mapping);
  expect(host.textContent).toContain('Invented channel');
});

test('distinct delayed, empty and error lists, and name-only creation', async () => {
  const fx = fixture([]);
  const pending = delayReply<Response>();
  fx.firstList(pending.promise);
  await fx.mount();
  expect(host.textContent).toContain('Loading topics');
  await act(async () =>
    pending.resolve(
      Response.json(
        { error: { code: 'invalid_request', message: 'Invented' } },
        { status: 400 },
      ),
    ),
  );
  expect(host.textContent).toContain('Could not load topics');
  await click('Retry');
  expect(host.textContent).toContain('No personal topics yet.');
  await click('New topic');
  expect(button('Create topic').disabled).toBe(true);
  expect(button('Owner').getAttribute('aria-checked')).toBe('false');
  await value('Name', 'New launch');
  await click('Create topic');
  expect(fx.writes()[0]?.body).toMatchObject({
    name: 'New launch',
    status: 'active',
    relationship: [],
  });
  expect(document.activeElement?.textContent).toBe('New launch');
  expect(button('Owner').getAttribute('aria-checked')).toBe('false');
});

test('saves only on blur, preserves a failed draft, and reuses the write identity', async () => {
  const fx = fixture();
  await fx.mount();
  await click('Launch');
  expect(host.textContent).toContain('Computed: High');
  expect(host.textContent).not.toContain('Saved');
  await blur('Description');
  expect(fx.writes()).toHaveLength(0);
  const pending = delayReply<Response>();
  fx.firstWrite(pending.promise);
  await value('Description', '');
  expect(fx.writes()).toHaveLength(0);
  await blur('Description');
  expect(host.textContent).toContain('Saving…');
  expect(host.textContent).not.toContain('Saved');
  await act(async () =>
    pending.resolve(
      Response.json(
        { error: { code: 'invalid_request', message: 'Invented' } },
        { status: 400 },
      ),
    ),
  );
  expect(host.textContent).toContain('Could not save');
  expect(field('Description').value).toBe('');
  await click('Retry save');
  expect(fx.writes()[1]?.key).toBe(fx.writes()[0]?.key);
  expect(fx.writes()[1]?.body).toMatchObject({ description: '' });
  expect(host.textContent).toContain('Saved');
  await click('Owner');
  expect(host.textContent).toContain('Effective: Low');
});

test('requires archive and delete confirmation and keeps unavailable mapping details out of the editor', async () => {
  const fx = fixture();
  await fx.mount();
  await click('Launch');
  expect(host.textContent).toContain(
    'Model judgment · Tenant rollout decision',
  );
  expect(host.textContent).toContain('Invented channel');
  const delayed = delayReply<Response>();
  await act(async () => fx.invalidate(delayed.promise));
  expect(host.textContent).not.toContain('Tenant rollout decision');
  expect(host.textContent).not.toContain('Invented channel');
  await act(async () =>
    delayed.resolve(Response.json({ ...launch, assignments: [] })),
  );
  expect(host.textContent).toContain('Unavailable mapping');
  await click('Remove');
  expect(fx.writes()[0]?.path).toBe(
    '/v1/topics/' + launchId + '/mappings/' + mapId,
  );
  await click('Archive');
  expect(fx.writes()).toHaveLength(1);
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain(
    'Assignments and any explicit weight stay.',
  );
  await click('Cancel');
  expect(fx.writes()).toHaveLength(1);
  await click('Archive');
  await click('Confirm archive');
  expect(fx.writes().at(-1)?.path).toBe('/v1/topics/' + launchId + '/archive');
  await click('Delete');
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain(
    'Conversations stay.',
  );
  await click('Confirm delete');
  expect(fx.writes().at(-1)?.method).toBe('DELETE');
  expect(document.activeElement?.textContent).toBe('Topics');
});

test('merge shows its direction, cancels without writing, and focuses the survivor', async () => {
  const fx = fixture();
  await fx.mount();
  await click('Launch');
  const invoker = button('Merge');
  await click('Merge');
  expect(dialog()?.textContent).toContain('Choose the surviving topic');
  expect(button('Confirm merge').disabled).toBe(true);
  await choose('Surviving topic', 'Docs');
  expect(dialog()?.textContent).toContain('Merge Launch into Docs');
  expect(dialog()?.textContent).toContain(
    'Docs keeps its name, description, status, and people.',
  );
  expect(fx.writes()).toEqual([]);
  await click('Cancel');
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(invoker);
  expect(fx.writes()).toEqual([]);
  await click('Merge');
  await choose('Surviving topic', 'Docs');
  await click('Confirm merge');
  expect(fx.writes()).toMatchObject([
    {
      path: '/v1/topics/' + docsId + '/merge',
      body: {
        sourceTopicId: launchId,
        revision: docs.revision,
        sourceRevision: launch.revision,
      },
    },
  ]);
  expect(dialog()).toBeNull();
  expect(document.activeElement?.textContent).toBe('Docs');
  expect(field('Description').value).toBe(docs.description);
  expect(host.textContent).toContain('Invented channel');
});

test('choosing Archived opens a confirmation; failure stays open and a pending confirmation submits once', async () => {
  const fx = fixture();
  await fx.mount();
  await click('Launch');
  const status = combo('Status');
  await choose('Status', 'Archived');
  expect(dialog()?.textContent).toContain('Archive Launch?');
  expect(fx.writes()).toEqual([]);
  await click('Cancel');
  expect(document.activeElement).toBe(status);
  expect(status.textContent).toContain('Active');
  await choose('Status', 'Archived');
  const pending = delayReply<Response>();
  fx.firstWrite(pending.promise);
  const confirm = button('Confirm archive');
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  expect(fx.writes()).toHaveLength(1);
  expect(button('Saving…').disabled).toBe(true);
  await act(async () =>
    pending.resolve(
      Response.json(
        { error: { code: 'invalid_request', message: 'Invented' } },
        { status: 400 },
      ),
    ),
  );
  expect(dialog()?.textContent).toContain('Could not save');
  expect(status.textContent).toContain('Active');
  await click('Confirm archive');
  expect(fx.writes()).toHaveLength(2);
  expect(fx.writes()[1]?.key).toBe(fx.writes()[0]?.key);
  expect(fx.writes()[1]?.path).toBe('/v1/topics/' + launchId + '/archive');
  expect(dialog()).toBeNull();
  expect(status.textContent).toContain('Archived');
  expect(document.activeElement?.textContent).toBe('Launch');
});

test('selects participants and Slack channels, filtering channels already mapped', async () => {
  const fx = fixture([launch], false);
  await fx.mount();
  await click('Launch');
  await choose('Add people', 'Sam');
  expect(fx.writes()[0]?.body).toMatchObject({ peopleIds: [person.id] });
  expect(button('Sam').getAttribute('aria-checked')).toBe('true');
  const add = button('Add mapping');
  expect(add.disabled).toBe(true);
  await choose('Slack channel', 'Invented channel');
  expect(fx.writes()).toHaveLength(1);
  expect(add.disabled).toBe(false);
  await click('Add mapping');
  expect(fx.writes()[1]).toMatchObject({
    path: '/v1/topics/' + launchId + '/mappings',
    body: { target: { kind: 'place', id: docsId, sourceId: 'test-source' } },
  });
  expect(combo('Slack channel').disabled).toBe(true);
  expect(button('Add mapping').disabled).toBe(true);
  expect(host.textContent).toContain('Invented channel');
});

test('a stale destructive action must reload before it can be reviewed again', async () => {
  const fx = fixture();
  await fx.mount();
  await click('Launch');
  await click('Delete');
  fx.firstWrite(
    Response.json(
      {
        error: { code: 'topic_conflict', message: 'Invented conflict' },
      },
      { status: 409 },
    ),
  );
  await click('Confirm delete');
  expect(dialog()?.textContent).toContain('Reload and review');
  expect(button('Confirm delete').disabled).toBe(true);
  await click('Reload topic');
  expect(dialog()).toBeNull();
  expect(fx.writes()).toHaveLength(1);
  expect(field('Name').value).toBe('Launch');
});

test('ordinary status, label and override changes show field-local feedback only after confirmation', async () => {
  const fx = fixture();
  await fx.mount();
  await click('Launch');
  const edits = [
    {
      control: () => combo('Status'),
      choose: () => choose('Status', 'Upcoming'),
      patch: { status: 'upcoming' },
    },
    {
      control: () => button('Owner'),
      choose: () => click('Owner'),
      patch: { relationship: [] },
    },
    ...['High', 'Medium', 'Low', 'Use computed weight'].map((name) => ({
      control: () => combo('Weight'),
      choose: () => choose('Weight', name),
      patch: {
        weightOverride:
          name === 'Use computed weight' ? null : name.toLowerCase(),
      },
    })),
  ];
  for (const [index, edit] of edits.entries()) {
    const pending = delayReply<Response>();
    fx.firstWrite(pending.promise);
    expect(feedback(edit.control()).textContent).not.toContain('Saved');
    await edit.choose();
    expect(fx.writes()[index]?.body).toMatchObject(edit.patch);
    expect(feedback(edit.control()).textContent).toContain('Saving…');
    expect(host.textContent).not.toContain('Saved');
    // Expiring the previous note before the next action keeps this assertion field-local.
    const updated = {
      ...launch,
      revision: index + 2,
      status: 'upcoming',
      computedWeight: 'low',
      relationship: index === 0 ? ['owner'] : [],
      effectiveWeight: 'low',
      weightOverride: null,
      ...edit.patch,
    };
    await act(async () => pending.resolve(Response.json(updated)));
    expect(feedback(edit.control()).textContent).toContain('Saved');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
  }
});
