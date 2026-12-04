import { expect, test, vi } from 'vitest';
import { createClient } from '@accomplice/sdk';
import { TimeZoneReporter } from './time-zone.js';

const record = (value: string) => ({
  namespace: 'ui',
  key: 'timeZone',
  value,
  revision: 1,
  updatedAtMs: 1,
});

test('reports an absent service zone and does not overwrite a saved zone on another Mac', async () => {
  let os = 'America/Los_Angeles';
  const write = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    return Response.json(record(JSON.parse(String(init?.body)).value));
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
  reporter.accept({ namespace: 'ui', records: [record('UTC')] });
  reporter.observe();
  expect(write).not.toHaveBeenCalled();
  os = 'Pacific/Honolulu';
  reporter.observe();
  await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  expect(JSON.parse(String(write.mock.calls[0]?.[1]?.body))).toEqual({
    value: os,
  });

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
