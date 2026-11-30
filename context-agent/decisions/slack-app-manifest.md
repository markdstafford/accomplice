---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Slack app manifest

**Decision:** Ship a workspace-internal, user-authorized app with Socket Mode on, rotation
off, and no bot scopes. Setup can verify access, not ingestion or that both credentials
came from the same installation.

**Rationale:**
- `manifest/scope-explanations.json` records one reason per canonical user grant and is
  shipped with `slack-app-manifest.yaml`. The owner requested `chat:write` and
  `reactions:write` now to avoid a reinstall later; #8 and the current roadmap neither
  request nor perform a send at runtime.
- `message.channels` covers public channel messages, threads, edits and deletions.
- `message.groups` covers the corresponding private channel changes.
- `message.im` covers the corresponding direct message changes.
- `message.mpim` covers the corresponding group direct message changes.
- `reaction_added` adds reaction state; `reaction_removed` withdraws it.
- `member_joined_channel` reports gained memberships; `member_left_channel` reports lost
  memberships. #10 still needs an authoritative check after gaps.
- `channel_rename` updates public channel names; `channel_archive` and
  `channel_unarchive` report public channel availability; `channel_deleted` reports removals.
- `group_rename` updates private channel names; `group_archive` and
  `group_unarchive` report private channel availability.
- `user_change` refreshes account information; `team_join` signals new workspace members.
- `tokens_revoked` and `app_uninstalled` are app lifecycle subscriptions under
  `settings.event_subscriptions.bot_events`, not bot OAuth grants.
  The pure classifier requires the saved app and workspace, and the saved user for
  user-token revocation. #10 owns authentication and delivery; #8's probe consumes no events.

**Constraints:** `connections:write` is an app-level permission set separately by the
owner. Strict Web API identity and Socket Mode hello validation use only Slack TLS
destinations. [Slack's manifest](https://docs.slack.dev/reference/app-manifest/),
[events](https://docs.slack.dev/reference/events/),
[scopes](https://docs.slack.dev/reference/scopes/), and
[Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/) are the references
for the live verification. The build sandbox cannot access Slack or a test workspace;
manifest import, user grant/event compatibility (especially lifecycle events), real
`search:read` support, and the real Socket Mode response remain unverified. Do not claim
live workspace support from the synthetic tests. Record any removed event and its
coverage gap after live verification; never add bot scopes to get equivalent delivery.

**Rejected:** Bot grants, distribution, hosted events, or persistent probes — none is
needed to verify a private setup. Search and membership subscriptions are not evidence
of complete history or access across a disconnect.
