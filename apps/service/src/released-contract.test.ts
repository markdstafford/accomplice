import { expect, test } from 'vitest';
import {
  ReleasedContract,
  readCatchUp,
} from './released-contract.test-support.js';

test('released validation follows component references, recursively checks fields, and rejects unknown wire events', async () => {
  const released = new ReleasedContract();
  const fields = { arbitrary: { nested: ['value', null, 17] } };
  const view = {
    viewId: 'fixture',
    items: [{ itemRef: { kind: 'source', id: 'item' }, fields }],
    count: 1,
    marker: 'opaque',
  };
  const snapshot = (body: unknown) =>
    released.validate(
      '/v1/views/{viewId}/snapshot',
      'GET',
      200,
      'application/json',
      body,
    );
  expect(() => snapshot(view)).not.toThrow();
  expect(() => snapshot({ ...view, count: undefined })).toThrow(
    'Invalid released response',
  );
  expect(() =>
    snapshot({
      ...view,
      items: [{ ...view.items[0], fields: { raw: () => undefined } }],
    }),
  ).toThrow('Invalid released response');
  const left = {
    type: 'left',
    position: 1,
    viewId: 'fixture',
    itemRef: { kind: 'source', id: 'item' },
  };
  const caughtUp = { type: 'caught-up', position: 1, marker: 'opaque' };
  const encoder = new TextEncoder();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const text of [
          `data: ${JSON.stringify(left)}\n`,
          `\ndata: ${JSON.stringify(caughtUp)}\n\n`,
        ])
          controller.enqueue(encoder.encode(text));
        controller.close();
      },
    }),
  );
  const validate = (value: unknown) =>
    released.validate('/v1/stream', 'GET', 200, 'text/event-stream', value);
  await readCatchUp(response, validate);
  expect(() => validate({ ...left, type: 'new-event' })).toThrow(
    'Invalid released response',
  );
  expect(released.missingSuccessfulOperations()).not.toContain(
    'GET /v1/stream',
  );
  expect(released.missingSuccessfulOperations()).toContain(
    'PUT /v1/secrets/{name}',
  );
  expect(() =>
    released.validate('/v1/secrets/{name}', 'DELETE', 204, '', null),
  ).toThrow('Unexpected body');
});
