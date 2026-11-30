import type { AccessIssue, SlackIdentity } from '@accomplice/contract';

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/**
 * For #10, after authenticating a Socket Mode callback and its authorization.
 * Never infer lost user access from a bot revocation or an unattributed event.
 * #8 does not attach an event listener to a validation probe.
 */
export function lifecycleAccessIssue(
  callback: unknown,
  saved: Pick<SlackIdentity, 'appId' | 'workspaceId' | 'slackUserId'>,
): AccessIssue | null {
  const envelope = record(callback);
  if (
    envelope.type !== 'event_callback' ||
    envelope.api_app_id !== saved.appId ||
    envelope.team_id !== saved.workspaceId
  )
    return null;
  const event = record(envelope.event);
  if (event.type === 'app_uninstalled') return { code: 'token-revoked' };
  const oauth = record(event.tokens).oauth;
  return event.type === 'tokens_revoked' &&
    Array.isArray(oauth) &&
    oauth.includes(saved.slackUserId)
    ? { code: 'token-revoked', credentialRole: 'user' }
    : null;
}
