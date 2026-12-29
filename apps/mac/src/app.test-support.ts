import type {
  MotionPreferenceValue,
  MotionStyle,
  StreamEvent,
  ViewSnapshot,
} from '@accomplice/contract';
import { defaultMotionPreference, marker } from '@accomplice/contract';
import {
  emptyProfile,
  emptySuggestions,
  fakeChecklist,
  fakeFirstRun,
} from './onboarding/first-run.test-support.js';
import { vi } from 'vitest';
import type { NativeClient, PowerEvent } from './connection/native.js';

export const secret = 'A'.repeat(43);
export const changedSecret = 'B'.repeat(42) + 'A';
export const origin = 'http://127.0.0.1:42042';
export const ref = (id: string) => ({ kind: 'scratch', id });
export const row = (id: string, rank: number, title: string) => ({
  itemRef: ref(id),
  fields: { rank, title },
});
export const snapshot = (
  items: ViewSnapshot['items'],
  checkpoint = 'initial',
): ViewSnapshot => ({
  viewId: 'scratch',
  marker: marker.parse(checkpoint),
  count: items.length,
  items,
});
export const caught = (
  position: number,
  checkpoint = `marker-${position}`,
): StreamEvent => ({
  type: 'caught-up',
  position,
  marker: marker.parse(checkpoint),
});
export const json = (body: unknown, status = 200) =>
  Response.json(body, { status });
export const failure = (status: number, code: string) =>
  json({ error: { code, message: 'Synthetic error' } }, status);
export const health = (status = 'ready', database = 'ok') =>
  json(
    status === 'ready' && database === 'unavailable'
      ? {
          status: 'error',
          database,
          reason: 'startup_failed',
          version: '0.0.0',
          contractVersion: 1,
        }
      : { status, database, version: '0.0.0', contractVersion: 1 },
    status === 'ready' && database === 'ok' ? 200 : 503,
  );

export const motionValue = (
  style: MotionStyle,
  speeds: Partial<MotionPreferenceValue['speeds']> = {},
): MotionPreferenceValue => ({
  style,
  speeds: { ...defaultMotionPreference.speeds, ...speeds },
});
export const motionRecord = (value: unknown) => ({
  namespace: 'ui',
  key: 'motion',
  value,
  revision: 1,
  updatedAtMs: 0,
});

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export class Fixture {
  readonly calls: { url: URL; init: RequestInit }[] = [];
  readonly streams: {
    signal: AbortSignal;
    send(...events: StreamEvent[]): void;
    end(): void;
  }[] = [];
  info = vi.fn(
    async (): ReturnType<NativeClient['connectionInfo']> => ({
      baseUrl: origin,
      secret,
    }),
  );
  start = vi.fn(async () => {});
  unlisten = vi.fn();
  openSlack = vi.fn(async () => {});
  power?: (event: PowerEvent) => void;
  menu?: () => void;
  shortcutMenu?: () => void;
  native: NativeClient = {
    connectionInfo: this.info,
    startService: this.start,
    openSlackSetup: this.openSlack,
    listen: async (name, callback) => {
      if (name === 'service-power')
        this.power = callback as (event: PowerEvent) => void;
      else if (name === 'open-settings')
        this.menu = () => (callback as (payload: null) => void)(null);
      else if (name === 'open-shortcuts')
        this.shortcutMenu = () => (callback as (payload: null) => void)(null);
      return this.unlisten;
    },
  };
  readHealth: (init: RequestInit) => Response | Promise<Response> = () =>
    health();
  readView: () => Response | Promise<Response> = () =>
    json(
      snapshot([
        row('a', 1, 'First'),
        row('b', 2, 'Second'),
        row('c', 3, 'Third'),
      ]),
    );
  readMotion: () => Response | Promise<Response> = () =>
    json({ namespace: 'ui', records: [] });
  saveMotion: (init: RequestInit) => Response | Promise<Response> = () =>
    failure(400, 'invalid_config');
  saveAppearance: (
    key: string,
    init: RequestInit,
  ) => Response | Promise<Response> = () => failure(400, 'invalid_config');
  openStream = (init: RequestInit) => {
    let wire: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        wire = controller;
      },
    });
    this.streams.push({
      signal: init.signal!,
      send: (...events) => {
        const encoded = events
          .map((event) => 'data: ' + JSON.stringify(event) + '\n\n')
          .join('');
        wire.enqueue(new TextEncoder().encode(encoded));
      },
      end: () => wire.close(),
    });
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream' },
    });
  };

  onboarding: (url: URL, init?: RequestInit) => Response | Promise<Response> =
    fakeFirstRun(true);
  checklist = fakeChecklist();
  sources: (url: URL, init: RequestInit) => Response | Promise<Response> = () =>
    json({ sources: [] });

  fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    this.calls.push({ url, init });
    if (url.pathname.startsWith('/v1/onboarding'))
      return this.onboarding(url, init);
    if (url.pathname === '/v1/profile') return json(emptyProfile());
    if (url.pathname === '/v1/profile/suggestions')
      return json(emptySuggestions);
    if (url.pathname === '/v1/sources/slack/setup-progress')
      return this.checklist(init);
    if (url.pathname === '/v1/views/personal-profile/snapshot')
      return json({ ...snapshot([]), viewId: 'personal-profile' });
    if (
      url.pathname === '/v1/stream' &&
      url.searchParams.get('views') === 'personal-profile'
    )
      return new Response(
        new ReadableStream({
          start(wire) {
            wire.enqueue(
              new TextEncoder().encode(
                'data: {"type":"caught-up","position":1,"marker":"initial"}\n\n',
              ),
            );
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    if (url.pathname === '/v1/sources/slack/client-open')
      return new Response(null, { status: 204 });
    if (url.pathname.startsWith('/v1/sources')) return this.sources(url, init);
    if (url.pathname === '/health') return this.readHealth(init);
    if (url.pathname === '/v1/views/local-todo/snapshot')
      return json({ ...snapshot([]), viewId: 'local-todo' });
    if (url.pathname === '/v1/views/scratch/snapshot') return this.readView();
    if (url.pathname === '/v1/stream') return this.openStream(init);
    if (url.pathname === '/v1/config/ui') {
      const response = await this.readMotion();
      if (!response.ok) return response;
      const body = await response.json();
      if (Array.isArray(body.records))
        body.records.push({ ...motionRecord('UTC'), key: 'timeZone' });
      return json(body);
    }
    if (url.pathname === '/v1/config/ui/motion') return this.saveMotion(init);
    if (url.pathname.startsWith('/v1/config/ui/'))
      return this.saveAppearance(url.pathname.split('/').at(-1)!, init);
    throw new Error('Unexpected request');
  };
}
