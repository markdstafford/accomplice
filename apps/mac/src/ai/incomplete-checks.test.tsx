// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createClient } from '@accomplice/sdk';
import type { AiIncompleteCheck } from '@accomplice/contract';
import { expect, test, vi } from 'vitest';
import { IncompleteChecks } from './incomplete-checks.js';
import {
  TimelineHues,
  type TimelineEnvironment,
} from '../live/conversation-timeline.js';

test('Routing shows scoped copy, pages, retries a read error and drops a revoked conversation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const query = new QueryClient();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const item: AiIncompleteCheck = {
    id: 'check-one',
    conversation: { id: 'r-first', label: 'Invented first conversation' },
    check: 'new-requests',
    reason: 'service-stopped',
    condition: 'soon',
    retryAtMs: null,
    team: false,
  };
  let revoked = false;
  let error = false;
  let deniedOpens = 0;
  const requested: (string | null)[] = [];
  const client = createClient({
    baseUrl: 'http://127.0.0.1:42042',
    secret: 'synthetic',
    fetch: async (input) => {
      const { pathname, searchParams } = new URL(String(input));
      if (!pathname.endsWith('incomplete-checks')) {
        revoked = true;
        deniedOpens++;
        return Response.json(
          { error: { code: 'not_found', message: 'Not found' } },
          { status: 404 },
        );
      }
      const after = searchParams.get('after');
      requested.push(after);
      if (error) return new Response(null, { status: 503 });
      return Response.json({
        items: revoked
          ? []
          : after
            ? [
                {
                  ...item,
                  id: 'check-two',
                  conversation: {
                    id: 'r-second',
                    label: 'Invented second conversation',
                  },
                  check: 'answered-requests',
                  reason: 'team-permission',
                  condition: 'team-review',
                  team: true,
                },
              ]
            : [item],
        next: revoked || after ? null : 'second',
        other: [],
      });
    },
  });
  const session = { id: 1, client };
  const timeline: TimelineEnvironment = {
    sources: {},
    preferences: {
      locale: 'en-US',
      timeZone: 'UTC',
      showAvatar: false,
      showRelativeDate: false,
      showCalendarDate: true,
      hourCycle: 'h12',
      centerPlace: false,
      alwaysShowFollowUpTime: false,
    },
    hues: new TimelineHues(),
    profile: {
      epoch: 0,
      held: false,
      read: () => ({ epoch: 0, live: false, failed: false }),
      subscribe: () => () => {},
      retry: undefined,
    },
  };
  const render = (epoch: number) =>
    root.render(
      <QueryClientProvider client={query}>
        <IncompleteChecks
          key={epoch}
          session={session}
          accessEpoch={epoch}
          refreshVersion={0}
          timeline={timeline}
        />
      </QueryClientProvider>,
    );
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find(
      (element) => element.textContent === label,
    )!;
  const show = (text: string) =>
    vi.waitFor(() => expect(container.textContent).toContain(text));
  try {
    await act(async () => render(0));
    await show('Accomplice stopped before the answer arrived.');
    expect(container.textContent).toContain('New requests');
    const description =
      button('Open conversation').getAttribute('aria-describedby')!;
    expect(document.getElementById(description)?.textContent).toBe(
      item.conversation.label,
    );

    await act(async () => button('Next').click());
    await show(
      "Accomplice doesn't have permission to send this Claude Team check.",
    );
    expect(container.textContent).toContain(
      'Review Claude Team settings to continue this check.',
    );
    expect(container.textContent).not.toContain(item.conversation.label);
    expect(button('Next').disabled).toBe(true);
    error = true;
    await act(async () => button('Previous').click());
    await show("Accomplice couldn't load incomplete checks.");
    error = false;
    await act(async () => button('Try again').click());
    await show(item.conversation.label);
    expect(requested.slice(0, 4)).toEqual([null, 'second', null, null]);

    await act(async () => button('Open conversation').click());
    await show('No incomplete checks.');
    expect(deniedOpens).toBe(1);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => render(1));
    await show('No incomplete checks.');
    expect(container.textContent).not.toContain(item.conversation.label);
  } finally {
    await act(async () => root.unmount());
    query.clear();
    container.remove();
    vi.unstubAllGlobals();
  }
});
