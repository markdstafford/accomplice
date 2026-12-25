import { useEffect, useState } from 'react';
import type { TopicDetail } from '@accomplice/contract';
import type { createClient } from '@accomplice/sdk';

export type Client = ReturnType<typeof createClient>;
export type Loaded<T> =
  { phase: 'loading' } | { phase: 'failed' } | { phase: 'ready'; data: T };

export function useInvalidations(client: Client) {
  const [state, set] = useState({
    live: false,
    epoch: 0,
    failed: false,
    wording: 0,
  });
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    const invalidate = (live: boolean) => {
      if (active)
        set((old) => ({ ...old, live, epoch: old.epoch + 1, failed: false }));
    };
    const stream = client.openViewStream({
      views: ['personal-topics'],
      onState: ({ status }) => invalidate(status === 'live'),
      onEvent: (event) => {
        if (event.type === 'count' || event.type === 'withdrawn')
          set((old) => ({ ...old, epoch: old.epoch + 1 }));
        else if (
          event.type === 'property' &&
          event.itemRef.kind === 'topic' &&
          event.itemRef.id === 'installation'
        )
          set((old) => ({ ...old, wording: old.wording + 1 }));
      },
    });
    void stream.completion.catch(() => {
      if (active)
        set((old) => ({
          ...old,
          live: false,
          epoch: old.epoch + 1,
          failed: true,
        }));
    });
    return () => {
      active = false;
      stream.close();
    };
  }, [client, attempt]);
  return { ...state, reconnect: () => retry((n) => n + 1) };
}

export function useRead<T>(
  key: string,
  enabled: boolean,
  load: (signal: AbortSignal) => Promise<T>,
) {
  const [record, set] = useState<{ key: string; value: Loaded<T> }>();
  const [attempt, retry] = useState(0);
  const run = key + ':' + attempt;
  const value: Loaded<T> =
    enabled && record?.key === run ? record.value : { phase: 'loading' };
  useEffect(() => {
    if (!enabled) return;
    const control = new AbortController();
    void load(control.signal).then(
      (data) => {
        if (!control.signal.aborted)
          set({ key: run, value: { phase: 'ready', data } });
      },
      () => {
        if (!control.signal.aborted)
          set({ key: run, value: { phase: 'failed' } });
      },
    );
    return () => control.abort();
  }, [enabled, load, run]);
  return { value, retry: () => retry((n) => n + 1) };
}

// Source-backed fields are scoped to a stream epoch. Keep only personal
// fields while a permission-sensitive refresh is in flight.
export function metadata(topic: TopicDetail) {
  return {
    id: topic.id,
    name: topic.name,
    description: topic.description,
    revision: topic.revision,
    status: topic.status,
    relationship: topic.relationship,
    weightOverride: topic.weightOverride,
    computedWeight: topic.computedWeight,
    effectiveWeight: topic.effectiveWeight,
  };
}
