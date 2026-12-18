import { expect, test, vi } from 'vitest';
import { createClient } from '@accomplice/sdk';
import { deferred } from '../app.test-support.js';
import { TimeZoneReporter } from './time-zone.js';

const record = (value: string, revision = 1) => ({
  namespace: 'ui',
  key: 'timeZone',
  value,
  revision,
  updatedAtMs: 1,
});

test('reports an absent service zone and does not overwrite a saved zone on another Mac', async () => {
  let os = 'America/Los_Angeles';
  const write = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    return Response.json(record(JSON.parse(String(init?.body)).value, 2));
  });
  const reporter = new TimeZoneReporter(() => os);
  reporter.connect({
    id: 1,
    client: createClient({
      baseUrl: 'http://127.0.0.1:43128',
      secret: 'fixture',
      fetch: write,
    }),
  });
  expect(reporter.state.get()).toBe(os);
  reporter.accept({ namespace: 'ui', records: [record('UTC')] });
  expect(reporter.state.get()).toBe('UTC');
  reporter.observe();
  expect(write).not.toHaveBeenCalled();
  os = 'Pacific/Honolulu';
  reporter.observe();
  expect(reporter.state.get()).toBe('UTC');
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(write.mock.calls[0]?.[1]?.body))).toEqual({
    value: os,
  });

  await vi.waitFor(() => expect(reporter.state.get()).toBe(os));

  const second = new TimeZoneReporter(() => 'UTC');
  second.connect({
    id: 2,
    client: createClient({
      baseUrl: 'http://127.0.0.1:43128',
      secret: 'fixture',
      fetch: write,
    }),
  });
  second.accept({ namespace: 'ui', records: [] });
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(write.mock.calls[1]?.[1]?.body))).toEqual({
    value: 'UTC',
  });
});

test('the effective zone ignores invalid, stale, and replaced-connection results', async () => {
  let os = 'UTC';
  const reporter = new TimeZoneReporter(() => os);
  const report = deferred<Response>();
  const oldFetch = vi.fn<typeof fetch>(() => report.promise);
  const nextFetch = vi.fn<typeof fetch>();
  const session = (id: number, fetch: typeof globalThis.fetch) => ({
    id,
    client: createClient({
      baseUrl: 'http://127.0.0.1:43128',
      secret: 'fixture',
      fetch,
    }),
  });
  const load = (...records: ReturnType<typeof record>[]) =>
    reporter.accept({ namespace: 'ui', records });

  reporter.connect(session(1, oldFetch));
  load(record('not/a/zone', 1));
  expect(reporter.state.get()).toBe('UTC');
  expect(oldFetch).not.toHaveBeenCalled();
  load(record('America/Los_Angeles', 3));
  load(record('Asia/Tokyo', 2));
  load(record('bad/zone', 4));
  load(record('Asia/Tokyo', 4), record('UTC', 4));
  expect(reporter.state.get()).toBe('America/Los_Angeles');

  os = 'Pacific/Honolulu';
  reporter.observe();
  expect(oldFetch).toHaveBeenCalledTimes(1);
  expect(reporter.state.get()).toBe('America/Los_Angeles');
  load(record('Asia/Tokyo', 5));
  expect(reporter.state.get()).toBe('Asia/Tokyo');

  reporter.connect(session(2, nextFetch));
  expect(reporter.state.get()).toBe(os);
  load(record(os, 1));
  report.resolve(Response.json(record('America/Los_Angeles', 10)));
  await report.promise;
  expect(reporter.state.get()).toBe(os);
  expect(nextFetch).not.toHaveBeenCalled();
});
