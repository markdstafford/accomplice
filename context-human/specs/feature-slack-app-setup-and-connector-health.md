---
created: 2026-11-29
last_updated: 2026-11-30
status: complete
issue: 8
specced_by: autocatalyst
---
# Set up Slack and show connector health

## What

A user can connect one Slack workspace through an internal app they create for their own account. Accomplice explains each permission, guides the user through setup, and shows which Slack account and workspace it verified.

Settings reports live coverage and history separately. A verified connection does not mean that Accomplice has started reading Slack. When validation fails, Settings distinguishes access that needs repair from a check that could not finish.

## Why

Before relying on Accomplice, users need to know that it is connected to the right account and that it is not silently missing activity. They should be able to tell whether reading has not started, whether older history is still loading, and whether they need to fix Slack access.

## Personas

- **Priya: product manager** — Connects work Slack so Accomplice can eventually help her track discussions and decisions. She needs to know what she is granting and when she needs to act. See the [product overview](../app.md#personas).

## Narratives

### Priya connects Acme Slack

In Settings › Sources, Priya chooses Add source › Slack. She reads why each permission is requested, copies the manifest, and creates her own internal app. She installs it in Acme and creates an app-level credential for Socket Mode.

Priya pastes both credentials and submits them. Settings says “Connected as Priya in Acme,” followed by “Live coverage: not started” and “History: not started.” She knows setup succeeded without assuming Accomplice has read conversations.

### Priya repairs or corrects the connection

Priya tries a user token from an older installation. Settings says “Needs your attention: reinstall the app with the current manifest (missing: search:read).” Both fields are empty again. After reinstalling, she submits the new pair.

A later check reports that Slack is temporarily unreachable. The coverage rows do not change, and Accomplice retries. If Slack instead reports that the user token was revoked, Settings says “Needs your attention: access expired.” Priya can replace the credentials for the same account. If she connected the wrong account and the source has never been enabled to read data, she can disconnect, forget that setup, and start again without editing the old identity in place.

## User stories

**Priya connects Acme Slack**

- Priya can find Slack setup in Settings.
- Priya can read why each permission is requested before installing the app.
- Priya can open Slack's app-creation page and copy the manifest even if Slack cannot prefill it.
- Priya can follow separate instructions for obtaining the two credentials and submit them together.
- Priya can confirm the account and workspace and see that live coverage and history have not started.

**Priya repairs or corrects the connection**

- Priya can see exactly which required permissions are missing.
- Priya can recheck saved access without entering credentials again.
- Priya can distinguish expired access from an unavailable or delayed check.
- Priya can replace credentials when access needs repair or reconnect the same account after disconnecting.
- Priya can disconnect without deleting records and can separately forget a disconnected setup that has never been enabled to read data.

## Goals

- A valid pair creates one source with the verified workspace and account and both coverage fields at `not-started`.
- A token missing `search:read` names that permission and gives reinstall instructions. Rechecking revoked access shows “Needs your attention: access expired.” A rate-limited Recheck leaves both coverage fields unchanged and shows a separate delay.
- The service validates a connected source at startup, retries inconclusive checks without waiting for the user, and never claims coverage from validation alone.
- Disconnect makes both credentials unavailable and retains records. Explicitly forgetting a disconnected setup-only source lets the user connect a different account or workspace with a new source ID.
- No response, client cache, change-log entry, SQLite field, or diagnostic contains credential bytes. Integration tests use invented Slack data.

## Non-goals

- History reads, common records, backfill, and channel selection (#9); live event intake, catch-up, and access tracking or withdrawal (#10).
- First-run onboarding and profile seeding (#23).
- Sending messages or reactions. The owner requests the permissions now to avoid a reinstall later; no code in this issue or roadmap uses them to send.
- Shared or distributed Slack apps, hosted HTTP Events API, or multiple Slack sources per service.
- Changing a retained source's identity in place or forgetting a source once ingestion has been enabled. Managing imported content on lost access is #10 work.

## Design spec

### User flow

```mermaid
flowchart TD
  A[Settings: Sources] --> B{Slack source exists?}
  B -- No --> C[Add source: Slack]
  C --> D[Create app: open Slack or copy manifest]
  D --> E[Install app and copy user token]
  E --> F[Create app-level token and enter both tokens]
  F --> G{Service checks access}
  G -- Verified --> H[Show verified identity and health]
  G -- Not verified --> I[Show repair or retry guidance]
  I --> F
  B -- Yes --> H
  H --> J[Recheck saved credentials]
  J --> H
  H --> K[Replace credentials when access requires repair]
  K --> D
  H --> L{Confirm disconnect?}
  L -- Cancel --> H
  L -- Confirm --> M[Show retained source as Disconnected]
  M --> N[Reconnect the same identity]
  N --> D
  M --> P{Eligible and confirm Forget setup?}
  P -- Yes --> C
  P -- No --> M
```

### Sources and source detail

Use the Mac shell's Settings entry, dialog, and focus patterns; keep Appearance available. Show Add source › Slack only when there is no Slack source. Otherwise show its verified identity, connection status, and separate **Live coverage** and **History** rows. Render live `since` or the reason and action, history progress and oldest covered point, completed period, and a bulleted list of history limits as applicable. A current live row and loading history row may appear together. Show local-service unavailability separately and do not present cached results as fresh.

On Recheck, show progress and refresh the committed result. If Slack is unavailable, show “Couldn't check Slack access. We'll try again.” For a rate limit, show when another check can run. Neither notice changes the coverage rows, claims the credentials expired, nor offers credential replacement by itself. If an earlier confirmed access issue remains, keep it visible: a failed network check did not repair it. Use the same repair guidance for equivalent setup and saved-credential failures, but show a retry action rather than promising automatic retry when no credentials have been saved.

Show **Replace credentials** only for a connected source with a confirmed access issue. Show **Reconnect** for a disconnected source; it uses the same workspace/account. Confirm Disconnect with “Remove the saved Slack credentials from Accomplice? Your Slack app stays installed.” Show **Forget setup** separately only when the disconnected source is eligible. Confirm that it removes saved connection details and lets the user set up another account. A different-account reconnect explains the mismatch and directs the user to Forget setup if eligible; otherwise it explains that this source can reconnect only to its original workspace and account. Canceling either confirmation changes nothing.

### Setup steps

1. **Create your Slack app.** Explain that the internal app is for the user's own account and is not shared with coworkers. Provide **Open Slack to create app** and **Copy manifest**; use prefill only if Slack documents it. Show an explanation for every user scope, including that sending and reacting are for future use. Mention workspace admin approval and announce when the manifest is copied.
2. **Install it and copy your user token.** Point to the **User OAuth Token** for the intended workspace, not a bot token. Do not ask for a signing secret or client secret.
3. **Create the app-level token and enter both tokens.** In the same Slack app, create an app-level token with `connections:write`. Use two labeled, masked fields. Clear them on submit, exit, or service-session loss; never repopulate them. Disable conflicting actions while an operation is pending and announce progress and outcomes without relying on color.

Put guidance next to the relevant step. For an uncertain submit result, refresh the list before offering another submission. If the user needs to retry the same action, require them to re-enter the same pair; do not retain submitted bytes for retry. Use existing visual defaults for dialogs, controls, and notices.

## Tech spec

### Introduction and overview

Build on the [service and secret references (#2)](feature-boot-per-user-service.md), [typed contract and action receipts (#4)](feature-typed-contract-sdk-live-view-stream.md), and [Mac shell (#5)](feature-mac-client-live-view.md). See the [Sources concept](../concepts/sources.md), [technical overview](../spec.md), and ADRs [004](../adrs/adr-004-persistence.md), [005](../adrs/adr-005-api-and-live-updates.md), [008](../adrs/adr-008-slack-integration.md), [010](../adrs/adr-010-client-stack.md), and [011](../adrs/adr-011-keychain-activation.md). The [client transport decision](../../context-agent/decisions/client-transport.md) assigns production native HTTP transport to #30. Use the existing injected SDK transport for component tests; the installed-bundle demonstration requires #30. The service slice unblocks #9, Settings unblocks #23, and #10 consumes the saved identity and health writer.

A **scope** is a named Slack permission. **Socket Mode** opens an outbound WebSocket connection for a Slack app. In #8 the service opens it only for a bounded validation probe. Successful setup atomically activates both credential references and commits the source, health, and retry-safe action result. Inconclusive checks neither claim coverage nor erase a confirmed access problem.

### System design and architecture

```mermaid
flowchart LR
  M[Mac Settings] --> C[SDK and typed REST contract]
  C --> S[Fastify and source coordinator]
  S --> V[Slack manifest and validator]
  V --> X[Slack Web API and short Socket Mode probe]
  S --> K[Managed secrets and Keychain]
  S --> W[SQLite writer]
  W --> D[Source records, health, bindings, receipts and change log]
```

`packages/sources` owns source records, health, and the transaction-aware health writer. `packages/source-slack` owns the manifest, protocol validation, and Slack error normalization. `apps/service` composes them and owns credential operations, retry timers and startup/shutdown. `packages/contract/src/sources/` owns strict wire schemas and `packages/sdk` exposes catalog-backed methods. The Mac imports client and contract code only. Store discovers higher-layer schemas at migration generation time; it does not import them at runtime. The SQLite worker receives metadata only, never credential bytes.

```mermaid
sequenceDiagram
  participant U as Mac Settings
  participant S as Service
  participant X as Slack
  participant K as Keychain
  participant D as SQLite writer
  U->>S: Submit pair with action identity
  S->>D: Check receipt and source state
  S->>X: Validate user, workspace, scopes and socket hello
  alt Pair verifies
    S->>K: Stage both credentials in private slots
    S->>D: Activate pair and commit source, health, change and receipt
    D-->>S: Committed projection
    S-->>U: Connected identity and independent health fields
  else Access issue or inconclusive check
    S-->>U: Safe repair or retry result; saved pair unchanged
  end
  U->>S: Refresh source list
```

### Detailed design

#### Manifest and explanations

Keep `packages/source-slack/manifest/slack-app-manifest.yaml` internal and workspace-installed, not distributed or org-deployed. Set `settings.socket_mode_enabled: true` and `settings.token_rotation_enabled: false`. Declare no bot scopes. Start with these `oauth_config.scopes.user` entries:

| Purpose | User scopes |
| --- | --- |
| Read messages and thread history | `channels:history`, `groups:history`, `im:history`, `mpim:history` |
| Find places and membership | `channels:read`, `groups:read`, `im:read`, `mpim:read` |
| Read accounts and profile fields | `users:read`, `users:read.email`, `users.profile:read` |
| Read reactions | `reactions:read` |
| Future sending as the user | `chat:write`, `reactions:write` |
| Find older threads through search | `search:read` |
| Identify the workspace | `team:read` |
| Resolve user group mentions | `usergroups:read` |

The proposed `settings.event_subscriptions.user_events` entries are `message.channels`, `message.groups`, `message.im`, `message.mpim`, `reaction_added`, `reaction_removed`, `member_joined_channel`, `member_left_channel`, `channel_rename`, `channel_archive`, `channel_unarchive`, `channel_deleted`, `group_rename`, `group_archive`, `group_unarchive`, `user_change`, and `team_join`. Message subtypes include edits, deletions, and thread replies. Include `tokens_revoked` and `app_uninstalled` using Slack's supported lifecycle configuration; normalize relevant notices as loss of access for #10. A notice not attributable to the saved app and affected authorization must not revoke the source. #8 detects loss through validation, not a persistent socket listener.

Check each scope and event against Slack's current reference and verify import and validation in a test workspace. Drop unsupported entries or replace them with supported user-authorized equivalents. Record each final entry and a one-line reason, omissions and coverage gaps, and the owner's future-write-scope decision in `context-agent/decisions/slack-app-manifest.md`. Do not substitute bot privileges. Flag an unavailable required capability such as user search or Socket Mode before declaring support. No code calls `chat.postMessage` or `reactions.add`.

`packages/source-slack/src/manifest.ts` parses the YAML and derives `requiredUserScopes`. Package the YAML and adjacent plain-language explanations with the built service, independent of its working directory. Setup returns the exact YAML and one explanation per final user scope. Explain `connections:write` separately; it is set on the app-level token, not in the OAuth user scope list.

#### Storage and source lifecycle

Expose `packages/sources/src/schema.ts` with Drizzle declarations under `src/schema/` for migration discovery. Add a migration under `packages/store/migrations/` with no data seed or backfill. Times use UTC epoch milliseconds in storage and on the wire.

| Table | Columns and constraints |
| --- | --- |
| `sources` | Text primary key `id`; unique non-null `kind` constrained to `slack` in #8; non-null text `display_name`; non-null text `status` (`connected` or `disconnected`); non-null integer `created_at_ms`; non-null boolean `identity_locked`, default false. |
| `slack_connections` | Primary key `source_id` references `sources.id`; non-null text `workspace_id`, `workspace_name`, `workspace_domain`, `slack_user_id`, `app_id`; nullable text `slack_user_display_name`; validated non-null JSON `granted_scopes` (sorted, unique); distinct non-null text `user_secret_ref`, `app_secret_ref` (private names scoped to this source ID); non-null integer `last_validated_at_ms`. |
| `source_health` | Primary key `source_id` references `sources.id`; validated non-null JSON `live` and `history`; nullable validated JSON `access_issue`, `validation_notice`, and `rate_limit_delay`; non-null integer `updated_at_ms`. |

Disconnect always retains the source, metadata and history. The **separate** Forget setup action requires `disconnected`, `identity_locked = false`, and both logical bindings tombstoned. In the writer transaction, recheck these conditions, remove only that source's setup metadata/health/source rows, append an identifier-only `source-forgotten` entry, and record the action receipt. Do not delete cleanup obligations or reuse private names. A new setup allocates a fresh source ID. The lock is one-way: #9 and #10 must set it before enabling ingestion or creating any source-owned content, checkpoints, or durable ingestion work, in a transaction that checks the source still exists and is connected. In #8 there is no ingestion path, so every disconnected #8-only setup with tombstoned bindings is eligible. Once locked, disconnect, empty history, or absent credentials never make a source eligible again. This action is not a content deletion policy.

Repair and reconnect never change workspace or Slack user ID or `created_at_ms`. An explicit same-identity repair or reconnect may record a new app ID. Only a connected source with `access_issue != null` accepts repair; a connected source without one rejects replacement, even if `validation_notice` or `rate_limit_delay` is set. A disconnected source may reconnect with the same identity. Unknown or stale IDs cannot create or target a new source.

#### Health and validation state

`packages/sources/src/health.ts` defines persisted and projected health. Live coverage is `not-started`, `current` with `since`, `behind` with reason, or `needs-attention` with reason and action. History is independently `not-started`, `loading` with completed count, unit, optional total and nullable oldest covered point, `complete` with the covered period, or `limited` with a nonempty list of intervals or change kinds and plain-language descriptions. A rate-limit delay carries `retryAt` and a reason; do not show it as current at or after `retryAt`. The validation notice is separate from both coverage fields and can remain visible while the next attempt is pending.

| Saved check result | Effect on health and `lastValidatedAt` |
| --- | --- |
| Verified | Clear the access issue and validation notice/delay. Show the underlying live value. Advance `lastValidatedAt`. |
| Confirmed access issue | Store the issue, clear the previous validation notice/delay, and project live `needs-attention` over the underlying value. Advance `lastValidatedAt`. |
| Inconclusive (`slack-unreachable`, including Slack rate limit) | Preserve the access issue and both projected coverage fields exactly. Update only the separate check notice and, for a rate limit, the delay. Do not advance `lastValidatedAt`. |
| Suppressed by an active delay, canceled, or unavailable local storage | Do not advance `lastValidatedAt` or change coverage. A suppressed Recheck returns the existing notice and delay without network work; local storage failure uses the existing service error. |

Confirmed access issues are exactly `invalid-token`, `wrong-token-type`, `missing-scopes`, `token-revoked`, `socket-mode-disabled`, and `workspace-mismatch`; they include a confirmed missing Keychain binding or slot, but not a failed Keychain read. `lastValidatedAt` is the timestamp of the last committed definitive outcome for the saved pair, successful or access-failing. First successful setup and successful repair/reconnect set it; failed candidates, inconclusive attempts, receipt replay and disconnect do not. Use the injected clock. First setup initializes both coverage fields to `not-started`; repair preserves underlying coverage, and validation never sets `current`. Disconnect resets live to `not-started`, clears access and validation notices/delay, and retains history. Reconnect starts from that retained state.

Use one writer function for transactionally saving health and appending an identifier-only `source-health-changed` entry. It handles initial health, disconnect, and changes to health, including notices; a timestamp-only update need not append a health change. #9 and #10 use the same function for coverage, history and connector delays independent of validation: clearing a validation delay must not erase a delay owned by ingestion. List reads source identity and health from one committed snapshot. In #8, Settings refetches on entry, service recovery, and after settled actions, and every five seconds while visible and connected to the local service. Stop on close and discard prior-session results. This reflects startup and retry outcomes without polling Slack from the read route or changing the released view stream.

#### API and SDK

Apply existing peer/Host/bearer/Origin guards, catalog-backed request and response validation, and `Cache-Control: no-store`. `Source` projects ID, kind, display name, status, creation time, verified workspace ID/name/domain, Slack user ID and optional display name, app ID, granted scopes, `lastValidatedAt`, health and `canReplaceCredentials`/`canForgetSetup` booleans computed from the stored rules above. Never include credential fields or references in responses.

| Operation | Request and response |
| --- | --- |
| `GET /v1/sources` · `listSources` | `200 { sources: Source[] }`, including the disconnected row, if any. No Slack calls. |
| `GET /v1/sources/slack/setup` · `startSlackSetup` | `200 { manifest, scopeExplanations: [{ scope, description }], createAppUrl }`. Read only. |
| `POST /v1/sources/slack/tokens` · `submitSlackTokens` | Strict `{ userToken, appToken, sourceId? }`; nonempty credentials at most 4096 characters each, write-only. Omit ID for first setup; require it for repair/reconnect. `200` with `{ outcome: 'connected', source }`, `{ outcome: 'needs-attention', issue }`, or `{ outcome: 'check-deferred', notice }`. A failed candidate does not create a source, replace credentials, or change saved health. |
| `POST /v1/sources/:id/recheck` · `recheckSource` | No body. For a connected source, `200 { source }`, including a saved check outcome or the current projection if a rate delay suppresses checking. |
| `POST /v1/sources/:id/disconnect` · `disconnectSource` | No body. `204`; already disconnected is a successful no-op. |
| `POST /v1/sources/:id/forget-setup` · `forgetSlackSetup` | No body. `204` only when an eligible disconnected setup is removed, or when replaying that action's receipt. |

`issue` has a confirmed reason code, optional affected credential role, and sorted `missingScopes` when applicable. `notice` has `slack-unreachable` and optional retry/delay metadata. Use fixed reason and action copy, not Slack's raw error text. Existing guards and contracts supply `400` for invalid shapes or IDs, `401`/`403` for local authorization and guards, `413` for oversized requests, `503` for starting or unavailable storage, and fixed `500` for unexpected faults. Use `404` for an unknown target ID, `409 slack_source_exists` for first setup when any Slack row exists, and `409 source_state_conflict` for a forbidden operation on an existing row, including a connected source without an access issue or a locked source on Forget setup. A check result is domain data, not a local authorization failure.

Require `Idempotency-Key` on each POST. Reserve before asynchronous work and honor existing `idempotency_key_reused` and `idempotency_in_progress` errors. Bind route, ID and canonical input using ADR-011's keyed digest for token submission. Store safe `200`/`204` receipts for handled outcomes, including transient and suppressed checks, in the writer; replay does not rerun Slack or Keychain work or reschedule retries. An intentional new attempt after a delay uses a new key; after replay the client refetches rather than treating the receipt as current state. Rollback or local-storage failure creates no success receipt. Regenerate and check the additive OpenAPI/catalog projection.

#### Slack validation and retries

1. Check the `xoxp-` user and `xapp-` app prefixes before network calls. With the user token, call `auth.test` and require workspace and user IDs. Parse the comma-separated `x-oauth-scopes` response header and compare against `requiredUserScopes`. An empty present header grants nothing; an absent or malformed header makes the check inconclusive. Use `team.info` for workspace name and domain, with an ID matching `auth.test`. For setup, resolve a display name via `users.info` with `users:read`; use the verified handle or ID if the name is unavailable, and honor any rate limit. Do not seed a profile.
2. Call `apps.connections.open` with the app token, connect to the documented Slack TLS Socket Mode host it returns, require a valid `hello` with `connection_info.app_id`, and close the probe on all exit paths. Use bounded responses and a 12-second overall network deadline. Never log the temporary WebSocket URL or retain event payloads. Compare app/workspace identity claims when Slack provides authoritative evidence. The two Slack checks alone do not prove both credentials came from the same installation; setup requires both to come from the same app and does not claim stronger proof. Recheck verifies the saved user, workspace and app identity. #10 must enforce app, workspace and authorization checks before accepting content.
3. Validate before staging a candidate pair. Stage both private slots under the managed-secret coordinator; commit pair activation, source metadata, health, change entry and receipt together. Failure before commit leaves the old pair untouched, and orphan slots go through ADR-011's fenced cleanup. Serialize saved checks and source mutations; compare the source ID, status and credential binding version before publishing. A late check cannot update disconnected, forgotten or replaced credentials. Keep network and Keychain I/O outside SQLite transactions.
4. After storage and secret infrastructure is ready, schedule validation for a connected source at startup without delaying local readiness. Use the saved pair for boot, Recheck and retry, never client-supplied bytes. On an inconclusive saved check, maintain at most one pending retry per source. For a valid Slack `Retry-After`, persist the absolute deadline and try no earlier, including after restart. Without one, retry after 15 seconds, doubling on successive inconclusive attempts to a five-minute cap. For a rate limit with no valid header, use that backoff deadline as the displayed rate-limit delay. Use a fake clock in tests. An explicit Recheck may run before ordinary backoff ends, but never during an active rate-limit delay; it replaces a pending retry rather than creating a second. A definitive result resets backoff and cancels the pending retry. Cancel on disconnect, replacement, or drain; check identity again when a timer fires. Ordinary backoff is boot-local; persisted Slack rate-limit deadlines survive restart. Candidate setup failures never schedule background work because the candidate bytes are not saved; return the delay where applicable and enforce it before another candidate attempt during that service run.
5. Disconnect stops connector work for that source and cancels or drains its probe. Tombstone both bindings with the disconnected state, health and receipt in the writer transaction. Attempt physical deletion promptly and retain retryable cleanup obligations on failure, including across restart. The connector loses logical access to both secrets at commit. Disconnect and Forget setup do not uninstall the Slack app or revoke tokens at Slack.

| Reason | Mapping and guidance |
| --- | --- |
| `wrong-token-type` | Wrong prefix or explicit Slack token-type rejection; identify the correct field and screen. |
| `invalid-token` | Rejected candidate or confirmed missing saved value without evidence of revocation; ask for replacement. |
| `missing-scopes` | Missing user grants: “Needs your attention: reinstall the app with the current manifest (missing: …)”. For an explicit missing app permission, explain how to create an app-level token with `connections:write`. |
| `token-revoked` | Expired, revoked or inactive authorization, or Slack returns `invalid_auth` for the previously verified saved credential; show “Needs your attention: access expired”. |
| `socket-mode-disabled` | Slack explicitly reports it is disabled; ask the user to enable it or recreate the app from the manifest. |
| `workspace-mismatch` | Contradictory authoritative workspace, user or app identity, or mismatch against the saved identity; direct the user to the correct workspace/account or same-app pair. For a different workspace or user after disconnect, offer Forget setup only when eligible. |
| `slack-unreachable` | Timeout, network or upstream failure, unverifiable reply, or Slack rate limit; a separate retry notice, never an access issue. |

### Security, privacy, and compliance

Reserve a private logical namespace for Slack references, inaccessible through generic secret or configuration routes. Put credential bytes only in the form draft and in-flight request, validation/staging memory, and Keychain at rest (stub in tests). Do not put them in worker IPC, SQLite, response bodies, logs, telemetry, URLs, query or mutation caches, or persistent client/native settings. Render Slack labels as plain text. Use the approved local transport, a fixed Slack app-creation destination opened in the system browser, and documented Slack TLS hosts for outbound validation. Do not follow credential-bearing redirects. Keep fake endpoint overrides in test composition, not production configuration.

### Observability

Record fixed event codes, trigger, duration and safe outcome for setup, startup, Recheck and retry; record safe Keychain cleanup status separately. Do not log raw Slack data, exception text, identities, request digests, credentials or socket URLs. Use existing local diagnostics; add no hosted telemetry or alerting. Settings carries actionable and transient notices.

### Testing plan

- **Unit and contract:** Test packaged manifest parsing and scope explanations; validator mapping, absent grants header, identity evidence, timeout, invalid `hello` and socket closure. Exercise independent health fields, preserving a prior access issue on a transient failure, successful restoration, expired delays, outcome timestamps, and rollback. Check catalog compatibility and recursively assert that response and replay fields and values never expose credentials.
- **Service integration:** In `packages/source-slack/test/fake-slack/`, use local Fastify and a WebSocket stub to serve `auth.test`, `team.info`, `users.info`, and `apps.connections.open` plus `hello`. In `apps/service`, cover successful setup, swapped types, missing `search:read`, revocation and recovery, restart with a restart-capable Keychain stub, disconnect, second-source rejection, half-stage failure, uncertain reply and replay, key conflicts and stale checks. Assert a rate-limited Recheck changes neither coverage field nor the timestamp and makes no Slack call before `Retry-After`, including after restart. Assert an offline boot retries on backoff without flagging access, then clears the notice on success. Test rejection of replacement for transient-only outcomes, permission to repair a confirmed access issue, and definitive-only timestamp advancement. Verify disconnect alone retains records; Forget setup is rejected when connected or locked, works when eligible, and permits a different workspace/user under a new ID without replay or late work touching it. Assert no credential leaks in captured responses, SQLite, IPC or diagnostics.
- **Mac and end to end:** Drive the real SDK through injected transport in component tests. Cover each setup step, missing scopes, revoked access, timeout and rate notices, both independent health fields, disconnect and Forget setup confirmations and cancel, replacement visibility, and new setup after forgetting. Verify session loss clears inputs and a background update becomes visible. Smoke-test manifest import and validation with an internal test workspace. After #30, verify the installed Mac flow using native transport and Keychain. Use invented fixtures only; never use `data/`.

### Alternatives considered

A shared hosted app would reduce setup work but would introduce shared routing and hosted secrets contrary to ADR-008. A long-lived probe would imply coverage without durable intake. Permanently reserving a setup-only source after disconnect would strand a user who chose the wrong account; explicit guarded forgetting preserves normal disconnect retention without introducing deletion of imported content.

### Risks

- **Slack capabilities and response shapes change.** Verify manifest and handshake against current references and a real test workspace; do not invent claims in the fake protocol.
- **Slack may not prove the pair belongs to one install.** Require the user to obtain both tokens from the same app and limit what success claims and what #10 can admit.
- **Keychain and SQLite fail independently.** Use staged activation, tombstones, and fenced cleanup. Verify both sides of the commit boundary during interruption.
- **A source could be forgotten after ingestion begins if a later connector ignores the lock.** Require the writer guard before any intake or durable ingestion work and pin its behavior with an integration fixture now.
- **Injected tests can hide a native blocker.** Keep #30 as the installed-bundle prerequisite; do not substitute a direct WebView transport.

## Task list

Land the service slice, including fake Slack integration, before the Mac Settings slice. These unchecked tasks describe planned work; they do not authorize implementation.

- [ ] **Story: Define and verify the Slack app**
  - [ ] **Task: Verify and package the manifest**
    - **Description**: Check requested scopes and events, package YAML and adjacent explanations, and export the canonical scope list.
    - **Acceptance criteria**:
      - [ ] A test workspace accepts the internal Socket Mode manifest with rotation off, supported user grants/events, and no bot scopes.
      - [ ] `context-agent/decisions/slack-app-manifest.md` records final entries and reasons, omissions and coverage gaps, and the owner's future-write-scope decision.
      - [ ] Unit tests prove the packaged YAML parses, `requiredUserScopes` matches it, and each scope has an explanation.
    - **Dependencies**: None.
  - [ ] **Task: Build the synthetic Slack test endpoint**
    - **Description**: Add configurable fake Web API and WebSocket fixtures under `packages/source-slack/test/fake-slack/`.
    - **Acceptance criteria**:
      - [ ] The fake serves the four Web API methods and Socket Mode `hello`, with fixtures for revoked, rate-limited, unavailable and malformed replies.
      - [ ] All data is invented and production settings cannot select a fake endpoint.
    - **Dependencies**: None.
  - [ ] **Task: Implement Slack credential validation**
    - **Description**: Check token types, scopes, and identities, normalize failures, and close the probe without ingesting events.
    - **Acceptance criteria**:
      - [ ] Tests cover wrong types before network work, missing grants, identity contradictions, revoked access, inconclusive protocol failure and socket closure.
      - [ ] The happy path returns safe identity and scope metadata only; no code sends messages or reactions.
    - **Dependencies**: Task: Verify and package the manifest; Task: Build the synthetic Slack test endpoint.
- [ ] **Story: Persist and manage a Slack source**
  - [ ] **Task: Add source records and the health writer**
    - **Description**: Add migration, schemas and atomic health writes; store access issues and transient notices separately.
    - **Acceptance criteria**:
      - [ ] SQLite enforces one source, and health plus its identifier-only change entry commit or roll back together.
      - [ ] Tests prove inconclusive results preserve both coverage fields and existing access issues, while a successful check clears the override and preserves history.
    - **Dependencies**: #2 storage primitives.
  - [ ] **Task: Define source routes and SDK methods**
    - **Description**: Add the six catalog operations, strict schemas, action identities, and derived OpenAPI.
    - **Acceptance criteria**:
      - [ ] SDK methods cover list, setup, submit, recheck, disconnect and Forget setup with typed state errors and safe check outcomes.
      - [ ] Contract tests cover authorization, invalid shape, conflicts, compatibility, and recursively credential-free responses and receipts.
    - **Dependencies**: Task: Verify and package the manifest; #4 typed contract and receipts.
  - [ ] **Task: Activate and retire the Slack credential pair**
    - **Description**: Extend managed secrets and the writer to stage both private values and atomically commit setup or disconnect.
    - **Acceptance criteria**:
      - [ ] Failed staging or commit does not activate a partial pair, and receipt replay does not repeat Slack or Keychain work.
      - [ ] Disconnect retains records, tombstones both bindings and retries fenced cleanup after failure or restart; generic secret routes cannot address the pair.
      - [ ] Connected repair requires a confirmed access issue; reconnect matches the stored identity and first setup fails if the slot is taken.
    - **Dependencies**: Task: Add source records and the health writer; Task: Define source routes and SDK methods; Task: Implement Slack credential validation.
  - [ ] **Task: Allow forgetting a disconnected setup-only source**
    - **Description**: Add the eligibility check, atomic removal and receipt, and enforce the one-way identity lock intended for #9/#10.
    - **Acceptance criteria**:
      - [ ] Forget setup fails on connected or locked sources, retains cleanup obligations, and succeeds on a disconnected unlocked source with tombstoned bindings.
      - [ ] A different workspace/user can connect under a fresh ID; replay or a stale action on the old source cannot affect it.
    - **Dependencies**: Task: Activate and retire the Slack credential pair.
  - [ ] **Task: Wire Recheck, startup validation and retry**
    - **Description**: Run bounded saved-pair checks with one retry per source, respect the shared check gate and deadlines, and write results through the health writer.
    - **Acceptance criteria**:
      - [ ] An offline start retries on backoff without blocking readiness or changing coverage; rate-limited Recheck and restart honor the stored deadline and do not alter either coverage field.
      - [ ] Successful or confirmed access-failing checks advance `lastValidatedAt`; transient, suppressed or replayed checks do not. Revocation and recovery produce the expected health and copy.
      - [ ] Disconnect, replacement and drain stop retries or discard stale outcomes; a disconnected source is not probed at boot.
    - **Dependencies**: Task: Activate and retire the Slack credential pair.
  - [ ] **Task: Verify and document the service slice**
    - **Description**: Exercise the fake Slack integration matrix and record package wiring and developer setup instructions.
    - **Acceptance criteria**:
      - [ ] The emitted-service suite covers setup, wrong types, missing scopes, revocation, retry/restart, disconnect, Forget setup, and replay and race cases without credential leaks.
      - [ ] `context-agent/wiki/code-map.md` maps source, health, validation and fake Slack modules; `context-agent/wiki/slack-setup.md` explains safe test workspace setup.
    - **Dependencies**: Task: Allow forgetting a disconnected setup-only source; Task: Wire Recheck, startup validation and retry.
- [ ] **Story: Connect and manage Slack from Mac Settings**
  - [ ] **Task: Add Sources and the Slack setup flow**
    - **Description**: Add Sources to the existing Settings shell and wire the three setup steps, manifest copy and approved external Slack link.
    - **Acceptance criteria**:
      - [ ] Component tests drive each step, pending and success states, and missing-`search:read` guidance; success shows “Connected as Priya in Acme” for the matching fixture.
      - [ ] Both fields clear on submit, exit and session loss and never enter persistent client state or query/mutation caches.
    - **Dependencies**: Task: Verify and document the service slice; #5 Mac shell.
  - [ ] **Task: Show health and connection management actions**
    - **Description**: Render independent health rows and transient notices; refresh saved state and expose Recheck, repair, reconnect, disconnect and Forget setup as allowed.
    - **Acceptance criteria**:
      - [ ] Component tests show fresh `not-started` rows, independent coverage and history with reasons and limits, a rate delay without coverage changes, and an out-of-band recovery update.
      - [ ] A transient-only result does not offer credential replacement, revoked access does, and disconnect and Forget setup each require confirmation. Forgetting an eligible setup returns the user to Add source; a locked setup never offers removal.
      - [ ] The code map covers the Settings screens. Record installed-bundle acceptance when #30 is available; injected tests are not native proof.
    - **Dependencies**: Task: Add Sources and the Slack setup flow; #30 for installed-bundle acceptance only.
