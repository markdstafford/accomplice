// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createClient } from '@accomplice/sdk';
import { SettingsPage } from '@accomplice/ui';
import {
  marker,
  type StreamEvent,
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
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((el) => el.textContent === name)!;
const click = (name: string) => act(async () => button(name).click());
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

function fixture(initial: TopicDetail[] = [launch, docs]) {
  const topics = new Map(initial.map((detail) => [detail.id, detail]));
  const calls: {
    path: string;
    method: string;
    body?: Partial<TopicDetail> & { sourceTopicId?: string };
    key: string | null;
  }[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array>;
  let firstList: Response | Promise<Response> | undefined;
  let firstWrite: Response | Promise<Response> | undefined;
  let heldRead: Promise<Response> | undefined;
  let unavailable = false;
  let removed = false;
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
      ) as Partial<TopicDetail> & { sourceTopicId?: string };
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
        return Response.json({ participants: [], nextCursor: null });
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
      if (suffix === '/mappings')
        return Response.json({
          mappings: removed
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
        removed = true;
        return new Response(null, { status: 204 });
      }
      if (method === 'GET') return heldRead ?? Response.json(item);
      if (method === 'PATCH' && firstWrite) {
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
      if (suffix === '/merge') topics.delete(body.sourceTopicId!);
      const next = changes(
        item,
        suffix === '/archive'
          ? { status: 'archived' }
          : suffix === '/merge'
            ? {}
            : Object.fromEntries(
                Object.entries(body).filter(([k]) => k !== 'revision'),
              ),
      );
      topics.set(item.id, next);
      emit({ type: 'count', viewId: 'personal-topics', position: 5, count: 0 });
      return Response.json(next);
    },
  });
  return {
    calls,
    writes: () => calls.filter(({ method }) => method !== 'GET'),
    mount: () =>
      act(async () =>
        root.render(
          <SettingsPage
            title="Settings › Topics"
            sections={['Topics']}
            current="Topics"
            select={() => {}}
            back={() => {}}
          >
            <TopicsSettings client={client} />
          </SettingsPage>,
        ),
      ),
    firstList: (reply: Promise<Response> | Response) => {
      firstList = reply;
    },
    firstWrite: (reply: Promise<Response> | Response) => {
      firstWrite = reply;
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
  expect(button('Create').disabled).toBe(true);
  await value('Name', 'New launch');
  await click('Create');
  expect(fx.writes()[0]?.body).toMatchObject({
    name: 'New launch',
    status: 'active',
    relationship: [],
  });
  expect(document.activeElement?.textContent).toBe('New launch');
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
