---
created: 2026-11-30
last_updated: 2026-11-30
status: complete
issue: 11
specced_by: autocatalyst
---
# Participants: identity, relationships, and importance

## What

Accomplice identifies the people, agents, and bots that take part in the user's work. Every Slack account belongs to a participant, including the user's own account. Each participant has a stable identity and a display name. Accomplice combines accounts only when trusted evidence says they belong to the same actor. It keeps the evidence and history needed to explain and undo a join without changing who originally said or did anything.

Participants carry the user's relationship labels and an importance of low, medium, or high, with reasons. The user can correct each label separately or set importance directly. These choices win, survive sync, and follow the accounts the user acted on. Everything shown depends on what the user can access now.

## Why

A directory lists accounts, not the people and tools the user works with or how much they matter to them. Accomplice needs to distinguish a manager from a peer, a customer from a guest, and a relay bot from the agent it reports on. Getting identity wrong can attach a correction or an explanation to the wrong person. Conservative, reversible joins and explainable judgments give conversations, attention, and first run a reliable foundation.

## Personas

- **Priya: product manager** — Uses relationships and importance to distinguish her manager, peers, and external collaborators. Her corrections should survive the next directory sync.
- **Curtis: customer support lead** — Needs to recognize the same person across accounts, but only when he can see the evidence linking them. His walkthrough uses synthetic cross-source facts; Slack is the only shipped connector in this feature.

## Narratives

### Priya corrects what Slack says

After backfill, Priya sees herself, her coworkers, a Slack Connect contact marked External, and bots at low importance. Her manager is marked Manager from the workspace directory and VIP from a source fact in the synthetic walkthrough. The manager is high importance, with a reason naming the labels. Posts in channel threads Priya never joined do not count against the manager.

Priya removes VIP. Manager stays, and the next sync does not bring VIP back. When the directory names a new manager, the next successful directory refresh moves Manager. Priya sets a peer's importance to high and sees “set by you” even when the computed value is low. Clearing the setting returns the peer to the current computed value. None of these corrections writes to Slack.

### Curtis keeps corrections with the right accounts

Curtis sees two accounts separately because he cannot see evidence that they belong to the same person. He marks one account VIP and makes different importance settings on the two. When he gains access to trusted evidence, he sees one participant. The later setting wins, and the reason explains both settings.

When Curtis loses access to the evidence, he sees two participants again. Account-specific choices return to their respective accounts. A separate choice made while both accounts appeared as one stays saved but is not applied until he assigns it to one of the resulting participants. No message changes author.

## User stories

**Priya corrects what Slack says**

- Priya can identify herself, people, bots, and an inactive participant who authored older messages.
- Priya can see why a Slack Connect contact is External and why someone is her manager.
- Priya can remove VIP without removing Manager or having a later refresh undo the removal.
- Priya can see a directory-supplied label move after a successful refresh without losing her own choices.
- Priya can set and clear importance independently of labels and see which value wins.

**Curtis keeps corrections with the right accounts**

- Curtis can see separate participants when no trusted assertion he can use links their accounts.
- Curtis can see one participant after trusted proof becomes visible.
- Curtis can see which of his conflicting settings won without losing either original choice.
- Curtis can see separate participants and restored choices immediately after access to the proof is lost, without seeing the withdrawn proof.
- Curtis can assign an ambiguous choice without merging or splitting accounts by hand.

## Goals

- After synthetic Slack backfill, the list includes people and bots, exactly one self for the connected Slack binding, an External contact with evidence, and baseline low importance for fixture bots.
- The Priya integration test shows high importance for Manager despite unrelated channel traffic, VIP removal surviving refresh, manager movement on a scheduled directory refresh, and direct high importance winning over a lower computation.
- The identity tests cover every insufficient-evidence case, alternate proofs, and splitting on withdrawal of the last proof with identity history and choices intact.
- After an access-loss transaction commits, the next authorized read cannot return the old combined view or a withdrawn reason, even if queued refreshes have not run.

## Non-goals

- Participant screens and preview/list controls (#21), and first-run seeding (#23).
- User-directed account merges and splits. Assigning a saved choice is in scope.
- New production connectors, a shipped agent mapping or inferrer, and agent work items or initiators.
- Conversation attention and importance policy (#19), topic ownership and membership (#17), and opens as a behavior input before the action record (#20).

## Design spec

This is backend-only. List and detail reads show the identities supported by current access. An ambiguous saved choice is a separate state, not an effective label or importance. The SDK consumer reads the current account set before editing and refreshes if that set has changed. It does not construct evidence, merge accounts, or decide which choice wins.

```mermaid
flowchart TD
  A[Read current participant] --> B{Choice needs assignment?}
  B -->|No| C[Add or remove a label, or set or clear importance]
  B -->|Yes| D[Choose an eligible visible participant]
  C --> E{Account set still current?}
  D --> E
  E -->|Yes| F[Save once and read current values]
  E -->|No| A
```

## Tech spec

### Introduction and overview

[Participants](../concepts/participants.md) owns identity and choice semantics. [Sources](../concepts/sources.md) supplies accounts and attributed facts. [Properties](../concepts/properties.md) owns definitions, supporting material, withdrawal, and change events. Use the per-user SQLite writer ([ADR-003](../adrs/adr-003-service-topology.md), [ADR-004](../adrs/adr-004-persistence.md)), typed REST and action receipts ([ADR-005](../adrs/adr-005-api-and-live-updates.md)), Slack user-token access ([ADR-008](../adrs/adr-008-slack-integration.md)), and durable jobs ([ADR-009](../adrs/adr-009-background-work.md)).

This feature depends on [Properties core (#6)](feature-properties-core.md) and [Slack records and backfill (#9)](feature-slack-history-backfill.md). It uses the verified workspace and user binding from [Slack setup (#8)](feature-slack-app-setup-and-connector-health.md) and existing [idempotent actions (#4)](feature-typed-contract-sdk-live-view-stream.md). Future live intake (#10) uses the same source writes. The directory refresh in this spec does not read live message traffic, open Socket Mode, or replace #10's place-access rechecks. Participants unblock #13, #19, and #23. Land identity, visibility, and API reads first; then land relationships, importance, corrections, and their API.

An **account** is a source record, keyed internally by `source_accounts.id`. A **proof** is a set of assertions sufficient for a join. A **visible component** is a group of accounts linked by proofs the viewer can use. **Anchors** are the exact visible account IDs the user acted on, not the mutable participant ID.

### System design and architecture

```mermaid
flowchart LR
  S[Slack user API] --> C[Slack connector and common record writer]
  C --> D[(SQLite records and evidence)]
  C --> J[Durable jobs]
  J --> I[Participant identity and visible components]
  I --> D
  I --> R[Relationship and importance rules]
  C --> P[Properties support and withdrawal]
  R --> P
  P --> L[Property change log]
  K[SDK] --> H[Fastify participant routes and writer actions]
  H --> I
  H --> P
```

`packages/source-slack` maps Slack facts through the existing paced, fixed-origin read broker. `packages/sources` owns common writes and evidence scope. `packages/participants` owns identity, trust, projections, choices, and rules. `apps/service` composes schemas, jobs, the writer, action receipts, access checks, and routes. Other concepts resolve an author's account through the authorized participant lookup; they do not write participant tables. The contract catalog drives the SDK and OpenAPI.

```mermaid
sequenceDiagram
  participant U as SDK consumer
  participant A as Service API
  participant W as SQLite writer
  participant P as Properties
  U->>A: GET participant
  A-->>U: Visible participant and membership revision
  U->>A: Remove VIP with revision and action key
  A->>W: Check receipt and current membership
  W->>W: Append anchored removal
  W->>P: Replace effective labels and enqueue importance refresh
  W->>W: Commit events, refresh obligation, and receipt
  A-->>U: 204; read current state separately
```

On loss, the source writer withdraws support, repairs affected visible membership, rebases eligible choices, and queues recomputation in the same transaction. Unsupported values become pending; no read waits for a queued job to stop showing revoked data.

### Detailed design

#### Storage and migration

Add `packages/participants/src/schema.ts` and an additive Drizzle migration. Local IDs and enums use `TEXT`; times and counters use `INTEGER`; collection payloads use validated JSON or indexed child rows. Make FKs explicit, constrain enums and operation payloads, and index both directions of membership and support lookups.

| Table | Keys and fields |
| --- | --- |
| `participants` | `id` PK, kind (`person`, `bot`, `agent`), nullable display-name account FK, inactive flag, creation time, nullable retirement time. Retain retired identities. |
| `participant_accounts` | Account PK/FK to `source_accounts`; current participant FK, indexed. |
| `participant_kind_overrides` | Account PK/FK, `agent` kind, evidence-version FK. No mappings ship. |
| `participant_joins` | ID PK, operation (`join`, `split`, `unresolved`), time, before/after participant IDs, moved accounts and proof bundles of evidence-version IDs. Use indexed child associations for participant, account, and evidence lookups. Record proof changes and moves on splits; unchanged replay adds no history. |
| `participant_views`, `participant_view_accounts` | Public view ID PK, viewer key, membership revision, nullable retirement time; account membership PK `(viewer, account_id)` and indexed view FK. Index proof support for current components. These tables describe authorized topology, separate from judgments. |
| `participant_label_values` | PK `(viewer, view_id, label, origin, support_key)`; view FK, source or inference origin, fact/observation refs and versions, computation time. Retain distinct current supports. |
| `participant_choices`, `participant_choice_accounts` | ID PK, viewer, writer order unique per viewer, choice time, operation (`label-add`, `label-remove`, `importance-set`, `importance-clear`), operation-specific nullable label/value. Require nonempty original anchors, keyed by `(choice_id, account_id)` with a reverse index. Store assignment as immutable revisions with chosen time and a nonempty subset of original anchors in child rows; at most one revision is current. |
| `participant_importance` | PK `(viewer, view_id)`; computed enum, time, rule revision, matching Properties slot revision, start and label reasons, counts, median or null, window, thresholds, result, and linked Properties support. Keep the direct setting in the choice ledger. |
| Directory refresh checkpoint | Key by connected Slack source; persist binding/config generation, next due time, scan position, and current observation generation. Use the store's durable job mechanism for dispatch, not a process-local timer. |

Register schemas, definitions, and hooks before starting the worker. Seed a bounded, restartable scan of existing #9 accounts without fetching old pages. Use the same projector for account changes (`new`, `edited`, `deleted`, `access-changed`) and seeding. Fresh reads can omit accounts whose first projection has not yet committed. No change rewrites the original account behind a message or activity.

#### Identity, trust, and visibility

1. Create a singleton from the latest account record. Map human accounts to person and bot/app accounts to bot; only a supported explicit override yields agent. Flag `self` using the visible verified #8 source and user binding. Mark a component inactive only when all its accounts are explicitly deactivated, not when status is unknown; retain it if visible.
2. In `packages/participants/src/trust.ts`, allow evidence kinds per asserting source identity and subject types. `joins.ts` admits only current positive same-actor assertions allowed by that table. Accept explicit identity mappings or a shared authority's stable actor key. Email-based proof requires verification at both endpoints and a separate trusted assertion of exclusive individual ownership for the same assignment, so reassigned addresses do not join. Similar names, matching strings, aliases/shared mailboxes, common vendor/operator, and reported events are not proofs. A relay never joins the agent it reports on.
3. Check contradictions across each candidate connected component. Explicit trusted disagreement, incompatible actor keys from the same authority, or a kind/relay conflict leaves that component separate and records it as unresolved, including when a positive indirect path exists. Do not depend on input order. Retain Slack's directory email assertions for later sources; no Slack-only joins are enabled. Tests register a trusted synthetic identity authority that is absent from production.
4. Compute shared membership from valid trusted facts. Independently compute visible membership from authorized accounts and full proof bundles; only visible contradictions inform that projection. Never infer visible membership or an ID change from hidden shared topology. A surviving proof or path keeps a join intact. Extend common evidence writes to version normalized fact refs for #6 and report scope and access changes in the owner transaction. Keep assertion versions for audit. An identical refresh cannot invalidate support or churn identity; late data cannot reopen access or supersede newer facts.
5. Keep the participant ID while membership is unchanged. On join keep the predecessor with the earliest authored message/activity. On split continue the old ID with the component holding the earliest authored activity. Order by source event time, then account creation order and ID; accounts without activity sort last. Use only authorized activity for public ID decisions, independently of shared identity. Restore an unused retired ID for the exact remaining account set if available; otherwise mint one. Retired IDs are not redirects. Record shared joins and splits atomically; a visibility-only split is not a shared split. Do not rekey an unchanged component on historical backfill.
6. Prefer the established name source while its name is visible. Otherwise select a currently visible account name in deterministic account order, then a visible handle, then a neutral kind name. Track the exact selected support. Detail may show active links with authorized endpoints and proof summaries, never raw audit history or a redacted link implying a hidden account.

Use source transaction hooks to enqueue keyed reconciliation with version, lease, and access fences. Bounded jobs seed accounts and process new joins. Synchronously repair existing visible topology on any fact or access change that invalidates it, rebase or withdraw its properties, and prevent an older job from publishing to that retired or changed view. Check output support in the same authorized snapshot as each read or action. Use indexed reverse links rather than rebuilding the entire workspace on every write.

#### Relationships and directory refresh

Register `name` (shared source text), `kind` (shared rule choice), `inactive` (shared rule flag), `relationship` (personal rule labels) and `importance` (personal rule ordered choice). Shared values still derive from the visible component. `relationship` is one property with `manager`, `report`, `peer`, `team`, `vip`, and `external`; each displayed label has its own origin (`source`, `inference`, `user`) and support. Supply a versioned `Inferrer` input/output interface, with no implementation registered. Relationship and importance corrections enter only through participant actions.

- **External:** A known home workspace differs from the viewer's verified workspace. Show account and workspace-binding evidence. Unknown home workspace and guest status alone produce no label.
- **Manager, Report, Peer:** Use `team.profile.get` to find an eligible field; then read that field ID from authorized account profiles. The existing typed settings route `PUT /v1/config/slack/managerFieldLabel` (standard action receipt) accepts `{ value: string | null }`. A string is one caption, trimmed and case-folded for exact comparison, 1–128 characters after trimming; `null` or no saved value uses the defaults `Manager` and `Reports to`. Keep only user-typed field matches. Zero matches or multiple matches mean no automatic directory labels. In particular, if both default captions match, do not pick one; an explicit caption can disambiguate only if exactly one field has it. There is no new settings UI or route. Validate a single workspace user reference, not a name or text alias. Manager is the account named in self's profile; Report names self; Peer shares self's known manager. Require the referenced accounts to be visible. Never derive Team from Peer.
- **Self:** List and detail use the normal property shape. Self gets no automatic relationship observation and no reply or opens samples. Its computed importance uses the ordinary person start (low by default) and explains that no self behavior is scored; a user-added Manager or VIP label raises its start under the normal rule. Permit the same label and importance actions on self, with the same precedence, clear, and receipt rules. With no correction or manual label, self returns an empty label list and, once computed, low importance with a why.
- **VIP:** Import only if a documented capability is confirmed to return the connected user's VIP list with the existing user-token access. Accept explicit removal or omission from a confirmed complete authoritative list, not from an incomplete or failed read. Validate each VIP fact as asserted by the bound Slack connection for that viewer and workspace; a VIP fact is not identity evidence. If unsupported, ship user-only VIP and record the capability check in `context-agent/decisions/participants-slack-evidence.md`. Do not call private Slack endpoints or infer VIP from unrelated features.

**Refresh trigger.** Start a durable relationship-directory cycle on initial verified connection and after verified repair/reconnect; resume pending work or a missed due date at worker startup. While connected, run again every 24 hours, scheduling the next cycle after the previous one is accounted for; never overlap generations for the same source. A changed manager-field setting invalidates the old field selection and its automatic labels and queues a new cycle in the config writer transaction; a normalized no-op does neither. Check `team.profile.get` first, then read profiles for self and known human workspace accounts in bounded batches, using authorized directory data from the current observation when it contains the selected field and paced `users.profile.get` otherwise. Newly discovered eligible accounts get the same field read without waiting a day. Reuse the #9 broker, pacing, Retry-After floor, version ordering, and credential fences. Stop dispatch while disconnected and resume on verified reconnect; no extra mandatory scopes or history-coverage barrier.

Publish normalized field selection and profile facts through the common source writer, with a generation and observation order. A definitive ambiguity, missing field, explicit profile clear, or reported access loss invalidates dependent observations; an omitted field in a partial response or temporary error is not proof of a clear. Recompute affected Manager, Report, and Peer together when self's manager changes, so reads do not retain the old Manager alongside its replacement. Fence old replies after config or binding changes. Supported VIP import uses the same scheduled cycle, independently of whether a manager field exists.

**VIP fixture boundary.** In emitted-service tests only, compose a scripted VIP reader for the synthetic Slack connection. It returns the synthetic viewer's list on the initial cycle and a later scheduled cycle. Feed those observations through the same normalized VIP fact mapper and common evidence writer, with the fixture connection as asserting source, the tested account as subject, the bound viewer as scope, and increasing observation versions. Use the regular authority and withdrawal checks after that boundary. The test runner selects this private composition; no production flag, HTTP endpoint, extra Slack method, or fixture trust entry is published. If production VIP is user-only, the test proves precedence and refresh replay, not live Slack VIP support.

#### Anchored choices and Properties integration

Capture the current visible accounts in the action writer transaction. Assign a monotonic order with a recorded wall-clock time. A choice is eligible only when all effective anchors are visible and in one component. Suppress a choice with hidden anchors without exposing it or its anchor count. If all anchors are visible but span components, mark it `needs-assignment` and apply it to none. A rejoin before assignment makes it eligible again. Assignment selects one currently eligible component and narrows effective anchors to that component's intersection with current anchors; retain the original anchors, order, and prior assignment revisions. A later split can make the narrowed set ambiguous again.

- **Labels:** Resolve each label separately. The latest eligible add or remove wins. An add replaces displayed origin with user; a removal hides the label even when a source still reports it and even if its source support later disappears and returns. Without a choice show current computed evidence, preferring source for displayed origin if both source and inference support a label.
- **Importance:** For each exact effective anchor set only its latest eligible set or clear contends. Across those sets, the newest operation wins. A clear falls back to the current computation, not an older contender. A joined clear that becomes ambiguous on split does not erase earlier account-specific settings. A direct winner says “set by you”; for competing eligible settings the reason names both values, their visible account anchors and times, and which won. Never expose hidden choices or overwritten settings for the same anchor set.

Use #6 `property.changed` and `onValueChanged`, not a second event stream. Core's generic correction cannot represent the ledger or removing the final label. Add a narrow internal owner-projection writer for participant rule bases and derived corrections, including explicit empty labels. Reuse core slot validation, captured support and access epochs, search projection, withdrawal, and events; participants do not write core tables. A correction is rebuildable from the ledger. Keep base and correction separate, rebase them on eligibility changes, and bind per-label support and the importance explanation to the corresponding slot revisions. Pending/withdrawn content exposes no sidecar provenance. Emit identifier-only events for changed effective values, withdrawal state, or displayed reasons, in the same transaction. Changes to the base hidden by a direct override still update the computed slot. Follow-up handlers enqueue without recursive property writes or external calls.

#### Importance rule

`packages/participants/src/importance.ts` uses effective labels, authorized Slack reply behavior, and versioned tuning. Manager or VIP starts high, once per label and without stacking above high. Bots start low unless the user gives a qualifying label; others use the configured start (default low). Apply any direct setting after computing the base. Keep an `OpensInput` port for timestamped, authorized events; it has no implementation before #20.

1. Evaluate a rolling 30-day window by default. Partition visible, nondeleted Slack messages by thread (including the root) or unthreaded DM place. Include one-to-one and group DM streams, including threads in those places. Include a channel thread only if an in-window, visible message is authored by self or contains a structured mention of the verified self account. Ordinary channel timelines and untouched threads contribute no opportunities. An edit, deletion, loss of access, or expiry of the last qualifying self signal can make a thread ineligible again.
2. In each eligible stream, order by exact native timestamp and then record ID. Collapse consecutive messages from the same visible participant into one turn, even if they use different joined accounts. Start a new turn after a different or unresolved author or a gap of at least the reply horizon. Self turns are not opportunities. Count a participant turn if its final message is in the window and either a following message resolves it or the reply horizon (default 48 hours) expires. It is answered only when the next visible message is from self within that horizon. Measure response time from the turn's final message to that first self message. One reply answers at most one turn. Do not use relay metadata as an author or count self-to-self behavior. Unresolved recent turns do not enter the denominator.
3. With at least five resolved turns, move up one level if reply rate is at least 70% and median response time is at most one hour. Move down one if rate is at most 20% or the measured median is at least 24 hours. Otherwise keep the start. Clamp at low/high. With fewer than five turns, keep the start. Validate tuning, including non-overlapping thresholds. Record the rule revision, starting labels, window, answered/eligible counts, median or absence, and the resulting change. Do not present missing coverage as proof of no activity.

Enqueue keyed refreshes on effective-label changes, topology or tuning changes, and new, edited, deleted, or access-changed messages affecting stream membership, eligibility, or turn adjacency. Schedule the next turn maturity or window expiry with an injected clock; eligibility can expire even with no new messages. Use versioned stream collection refs and support for places, messages, self binding, visible membership and labels, and policy. Capture support for both the turns and the self post/mention authorizing a channel thread's inclusion. Recompute affected neighboring participants, not just the changed message's author. Fence commits by lease, versions, and access epochs. Compute the value and reason together. After loss, the computed slot is pending until rebuilt; an eligible direct setting can still appear with its authorized why. Every returned importance value has a why; pending is not a value.

#### REST and SDK contract

Add `packages/contract/src/participants/` and released catalog entries that generate OpenAPI and `packages/sdk` methods. Use strict Zod schemas, existing authentication and `Cache-Control: no-store`. IDs and membership revisions are opaque UUIDs. Rotate the revision when the visible account set changes, not when a profile changes; reactivating a retired view uses a new revision. List uses keyset order by public ID, an optional viewer-bound opaque `after` cursor and `limit` (default 50, range 1–200). Each page is a current authorized snapshot, not a historical cross-page snapshot.

| Method and path | Input | Success / SDK method |
| --- | --- | --- |
| `GET /v1/participants` | Optional `after`, `limit` | `200 { participants: Participant[], nextCursor: string or null }` / `listParticipants` |
| `GET /v1/participants/:participantId` | Participant ID | `200 ParticipantDetail` / `getParticipant` |
| `PUT /v1/participants/:participantId/labels/:label` | `{ membershipRevision, present: boolean }` | `204` / `setParticipantLabel`; true adds, false removes |
| `PUT /v1/participants/:participantId/importance` | `{ membershipRevision, value: low or medium or high or null }` | `204` / `setParticipantImportance`; null clears |
| `POST /v1/participants/:participantId/choices/:choiceId/assignment` | `{ membershipRevision }`; participant ID is the destination | `204` / `assignParticipantChoice` |

`Participant` has ID, membership revision, name, kind, `self`, `inactive`, and visible accounts (opaque IDs, authorized source IDs and display fields). In the second landing add a typed optional relationship/importance block with effective labels and per-label support, computed and effective importance with why, and `needsAssignment`. A choice entry exposes ID, operation/value, time, and eligible visible destinations only when all anchors are visible. Detail additionally includes authorized current join summaries. Never return a provider body, address, credential reference, hidden-support count, or private audit row. Self differs only in its documented value rules, not its response shape.

Reject invalid route params, query, body, or action keys with `400`; use existing `401`/`403`, `413`, `500`, and `503` errors. Missing, retired and inaccessible participants or choices share `404`. Use `409 participant_view_changed` for a visible target with stale membership revision; use `409 participant_choice_conflict` for a visible choice that can no longer be assigned to the target. Actions require `Idempotency-Key`; bind it to the route, path and validated body. Return a matching receipt's content-free result without re-anchoring, even after a split. A changed request using the same key or a concurrent duplicate uses the existing `409` codes. Validate access and anchors and commit choices, projection changes, jobs, and receipt in one writer transaction.

### Security, privacy, and compliance

Use the existing local service viewer, never a viewer supplied by the request. Validate source authority, typed facts, endpoints, and provider response shape. A source row or public ID is not an access grant. Check current support before publication and before returning a value or reason. Disconnect and retained history follow #8/#9; known permission loss withdraws immediately. Private audit history and suppressed authored choices remain in SQLite; withdrawal does not erase backups or WAL. Use synthetic workspace data only in tests.

### Observability

Use existing private job and change-log diagnostics. Track account projection lag, unresolved joins, splits, withdrawal fan-out, refresh age, rejected stale commits, and fixed profile/VIP capability codes. Investigate dead jobs or growing lag using safe identifiers and counts. Do not log profile captions or values, names, emails, message text, bearer secrets, choices, or provider bodies. No new telemetry or alert service.

### Testing plan

- **Identity and access:** Unit-test trusted kinds and asserting sources, exclusive ownership versus matching/shared/reassigned email, names, common vendor or operator, relays, incompatible kinds, contradictions including transitive ones, alternate paths and split ties. Exercise idempotent migration/seed over #9 records. Drive Curtis's grant/loss transitions with common evidence writes, pause jobs, and prove stale values and reasons cannot escape. Check original authors, both conflict settings and the winner, restored choices after proof withdrawal, and suppressed or assignable multi-anchor choices.
- **Rule units:** Three consecutive messages from one participant followed by self's reply are one answered turn (1/1), not three opportunities. Five or more otherwise-unanswered posts or turns in untouched channel threads contribute zero and cannot lower Manager. Cover DMs, self posts and structured mentions, loss or window expiry of the last qualifying signal, intervening authors, deleted messages, horizon and sparse samples, both movements and clamping, and the self baseline and manual corrections.
- **Directory and SDK end to end:** Extend #9's emitted-service fixture with profiles, successor manager, report, peer, Slack Connect contact, local guest, bots, and unrelated manager traffic. Check self shape and corrections in list and detail. Let initial sync finish, change the fake Slack profile responses, advance the injected clock, and assert actual broker requests and Manager movement on the scheduled tick without #10 or direct database writes. Restart around the due time and verify recovery. Test both default captions present, a single explicit override through the config route, reset with null, transient profile error and explicit clear. Remove VIP and prove a fresh observation from the scheduled fixture VIP reader still reports VIP while the effective label stays absent. Verify a peer's direct high and clear, stale revisions, receipt replay, choice assignment, and identifier-only events. Run emitted-service tests with loopback TCP per the repository standard.

### Alternatives considered

- **Join on normalized email:** Easy to implement, but shared and reassigned addresses can move a choice to someone else. Require current trusted evidence of the same actor.
- **Keep only the winning correction:** Simplifies reads but cannot restore both choices on split. Keep account anchors and project the winner.
- **Filter a prejoined participant at read time:** Can hide an account but still reveal a relationship. Build visible topology from authorized evidence.
- **Wait for live intake to refresh directory facts:** Avoids polling but leaves corrections and labels checked only against initial directory data in this release. Use paced daily refreshes independent of live message intake.

### Risks

- Slack may not expose all profile data or VIP with current grants. Use confirmed capabilities, leave history coverage independent, and keep user corrections available without either capability.
- Access changes can race refreshes or actions. Withdraw in the owner transaction and fence all later publication. Test with jobs held, including a lost thread eligibility signal.
- Backfill or directory scans can delay other writer work. Bound each batch, index reverse lookups, honor pacing, and track lag rather than delaying withdrawal. The 24-hour cadence is a schedule, not a freshness guarantee during provider errors or disconnect.
- Slack history can be incomplete. Explain observed behavior and retain the starting value on sparse evidence rather than claiming a complete picture.

## Task list

- [ ] **Story: Land identity, joins, visibility, and API reads**
  - [ ] **Task: Add participant persistence and account projection**
    - **Description**: Register the additive identity schema and account-change hooks; seed existing records with a resumable job.
    - **Acceptance criteria**:
      - [ ] Fresh, migrated, and restarted databases converge to one association per account, with no rewritten message or activity authors.
      - [ ] Cover names, self binding, kinds, explicit agent mapping, and retained inactive participants.
    - **Dependencies**: Properties core (#6), Slack setup (#8), Slack records (#9), and durable jobs.
  - [ ] **Task: Implement trusted joins and split history**
    - **Description**: Admit only trusted proofs, reconcile conflicts, and record the participant IDs, evidence, and moves for joins and splits.
    - **Acceptance criteria**:
      - [ ] Each insufficient-evidence case stays separate; transitive conflicts stay unresolved; Slack-only directory email does not join accounts.
      - [ ] Alternate proofs sustain a join; withdrawing the last proof preserves earliest-activity continuity and records moves without duplicate history on replay.
    - **Dependencies**: Task: Add participant persistence and account projection.
  - [ ] **Task: Project authorized identity and withdraw support**
    - **Description**: Register current evidence and visibility hooks, compute viewer components, and expose a viewer-safe author lookup.
    - **Acceptance criteria**:
      - [ ] Curtis sees separate/joined/separate as access changes, without hidden names, conflicts, proof IDs, or rekeys from hidden shared changes.
      - [ ] Loss takes effect with jobs paused; superseded work cannot restore old membership.
    - **Dependencies**: Task: Implement trusted joins and split history.
  - [ ] **Task: Publish participant list and detail reads**
    - **Description**: Register shared properties, authorized proof summaries, and typed REST and SDK reads.
    - **Acceptance criteria**:
      - [ ] Reads expose current accounts, identity, self and inactive flags, and membership revision; detail exposes only supported current joins.
      - [ ] Tests cover pagination, invalid input, and identical inaccessible/unknown responses.
    - **Dependencies**: Task: Project authorized identity and withdraw support.
- [ ] **Story: Land relationship labels, importance, and corrections**
  - [ ] **Task: Map Slack relationship facts and manager setting**
    - **Description**: Map External and profile evidence, register the nullable singular caption setting, and verify VIP capability.
    - **Acceptance criteria**:
      - [ ] External requires a known workspace mismatch. Missing, ambiguous, and non-user-typed fields supply no directory labels; explicit caption and null reset work through existing config.
      - [ ] VIP uses confirmed support or is user-only with the decision recorded. The synthetic VIP reader exists only in test composition and uses the normalized writer path.
    - **Dependencies**: Task: Project authorized identity and withdraw support.
  - [ ] **Task: Schedule and resume directory refreshes**
    - **Description**: Add binding and settings triggers and a durable 24-hour cycle using the paced Slack broker and fenced observation generations.
    - **Acceptance criteria**:
      - [ ] Initial, due, restarted, reconnect, and settings-triggered cycles read the expected fields through the broker; no Socket Mode or #10 dependency.
      - [ ] Scheduled refresh moves Manager, Report, and Peer as applicable; transient or omitted results do not clear them, but authoritative clears do. Old generations cannot overwrite the new selection.
    - **Dependencies**: Task: Map Slack relationship facts and manager setting.
  - [ ] **Task: Project anchored choices and relationship values**
    - **Description**: Persist the personal ledger, add the Properties owner-projection path, and resolve labels and assignments against current membership.
    - **Acceptance criteria**:
      - [ ] The base and per-label choice remain separate; removal of the last label gives effective empty. VIP suppression survives source replay and leaves Manager intact.
      - [ ] Conflicts resolve per label; split restores eligible choices, exposes only fully visible ambiguous choices, and preserves original order on assignment.
      - [ ] Self has no automatic labels but accepts ordinary user corrections; relationship changes emit #6 events.
    - **Dependencies**: Task: Map Slack relationship facts and manager setting; Task: Publish participant list and detail reads.
  - [ ] **Task: Compute and explain importance**
    - **Description**: Score eligible message turns, add the empty opens port, and publish supported rule provenance beside the direct-choice overlay.
    - **Acceptance criteria**:
      - [ ] Three messages in one burst plus a self reply score 1/1; untouched channel threads score zero opportunities. Tests cover eligibility loss, window expiry, self, default bots and Manager/VIP baselines, and both threshold directions.
      - [ ] A direct setting and competing settings have the specified why; clear and split use the documented rules. Loss removes unsupported figures before jobs run.
    - **Dependencies**: Task: Project anchored choices and relationship values.
  - [ ] **Task: Publish participant correction actions**
    - **Description**: Register mutation routes and SDK methods and expose current labels, importance reasons, and choices needing assignment.
    - **Acceptance criteria**:
      - [ ] Mutations check current membership and commit the anchored ledger, projection, events, and content-free receipt atomically, including on self.
      - [ ] Replay never re-anchors, including after a split; reusing a key for changed input, a stale membership revision, or an ineligible assignment returns the specified error.
    - **Dependencies**: Task: Compute and explain importance.
  - [ ] **Task: Verify the emitted service with the synthetic workspace**
    - **Description**: Test the scheduled directory and fixture VIP paths, correction precedence, and access changes through the SDK and controlled source inputs.
    - **Acceptance criteria**:
      - [ ] Priya's manager starts high despite unrelated thread traffic, moves on actual scheduled profile reads, and retains VIP suppression after a newer fixture VIP observation. Self list and detail agree; peer set and clear work.
      - [ ] Fixture joins and splits preserve authors and restore account-specific choices; held refreshes cannot leak withdrawn names, labels, proofs, or behavior figures.
    - **Dependencies**: Task: Schedule and resume directory refreshes; Task: Publish participant correction actions.
  - [ ] **Task: Record module wiring and property contracts**
    - **Description**: Update `context-agent/wiki/code-map.md` and `context-agent/wiki/property-schema.md` as each slice lands, and record durable decisions in the agent context.
    - **Acceptance criteria**:
      - [ ] The code map names the identity, job, projection, and route entry points. The property schema lists name, kind, inactive, relationship, and importance with kinds, origins, scope, and correction behavior.
      - [ ] `context-agent/decisions/participants-slack-evidence.md` records profile capability, refresh and settings behavior, the VIP outcome, and why the test fixture is not a production capability.
    - **Dependencies**: Task: Publish participant list and detail reads for identity notes; Task: Schedule and resume directory refreshes and Task: Publish participant correction actions for the remaining notes.
