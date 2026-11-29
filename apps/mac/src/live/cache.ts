import { QueryClient, skipToken } from '@tanstack/react-query';

export function createClientCache() {
  const cache = new QueryClient();
  // The connection, stream and preference controllers own all SDK calls.
  // Retain checkpoints until those controllers explicitly remove them.
  for (const key of ['view', 'motion']) {
    cache.setQueryDefaults([key], {
      queryFn: skipToken,
      enabled: false,
      staleTime: Infinity,
      gcTime: Infinity,
      retry: false,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchInterval: false,
      structuralSharing: false,
    });
  }
  return cache;
}
