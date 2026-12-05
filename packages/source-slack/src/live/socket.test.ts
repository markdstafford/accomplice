import { EventEmitter } from 'node:events';
import type WebSocket from 'ws';
import { expect, test, vi } from 'vitest';
import { createLiveSocket } from './socket.js';

test('a trusted socket reports a clock break before a late pong can renew coverage', async () => {
  let now = 1_000_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const stop = new AbortController();
  const wire = Object.assign(new EventEmitter(), {
    readyState: 1,
    terminate: vi.fn(),
  });
  const hello = vi.fn();
  const closed = vi.fn();
  try {
    const port = await createLiveSocket(
      async () =>
        Response.json({
          ok: true,
          url: 'wss://wss-primary.slack.com/link/?ticket=synthetic',
        }),
      () => wire as unknown as WebSocket,
    )(
      'xapp-synthetic',
      {
        appId: 'APP',
        workspaceId: 'TTEAM',
        workspaceName: 'Synthetic',
        workspaceDomain: 'synthetic',
        slackUserId: 'UUSER',
        slackUserDisplayName: null,
        grantedScopes: [],
      },
      {
        hello,
        closed,
        delivery: vi.fn(),
        refresh: vi.fn(),
        credential: vi.fn(),
        delayed: vi.fn(),
      },
      stop.signal,
    );
    wire.emit('pong');
    expect(hello).not.toHaveBeenCalled();
    wire.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'hello',
          connection_info: { app_id: 'APP', team_id: 'TTEAM' },
        }),
      ),
      false,
    );
    expect(hello).toHaveBeenCalledWith({ wall: now, mono: expect.any(Number) });
    const covered = port.coveragePoint();
    now += 60 * 60_000;
    wire.emit('pong');
    wire.emit('pong');
    expect(port.coveragePoint()).toEqual(covered);
    expect(closed).toHaveBeenCalledExactlyOnceWith({
      cause: 'clock-discontinuity',
      since: covered.wall,
    });
    expect(wire.terminate).toHaveBeenCalledOnce();
  } finally {
    stop.abort();
    clock.mockRestore();
  }
});
