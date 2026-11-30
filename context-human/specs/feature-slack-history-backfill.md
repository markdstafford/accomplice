---
created: 2026-11-30
last_updated: 2026-11-30
status: complete
issue: 9
specced_by: autocatalyst
---
# Map Slack records and backfill history newest first

## What

When a user connects Slack, Accomplice imports at least 30 days of available history from the public channels, private channels, direct messages, and group direct messages found during initial membership discovery. It imports recent work across those places before scanning older days and fetches full replies for the threads it discovers. Settings shows progress, Slack rate-limit delays, and any gaps the import could not cover.

Accomplice keeps one record per source identity. Known edits and explicit deletions survive retries and out-of-order copies. A fresh Slack read can also refresh fields Slack changes without an edit timestamp, such as reactions or relay text. Accomplice can retrieve originals again using the connected user's access and report what it could recover.

## Why

A user should not have to wait for a busy channel's older history before Accomplice has context from today's direct messages and other channels. Clear progress and coverage distinguish history that is still arriving from history Accomplice could not import. Stable records let later features use that history without counting a reply twice or relying on text that has been edited or deleted.

## Personas

- **Priya: product manager** — Connects Slack to bring in discussions around her features and checks how much recent history is available.
- **Enzo: engineering manager** — Works across Slack, Linear, GitHub, and Amp and needs messages to retain links and thread context without implying access to the linked tools.

## Narratives

### Priya connects Slack before starting work

Priya connects Slack and sees History: Loading in Sources. The latest day of channel history arrives across the places found at setup before the import moves to the previous day. When Slack asks Accomplice to wait, Sources shows the next retry time.

Priya restarts partway through and the service continues from the last saved page. When the import finishes, Sources shows which dates it scanned and explains any gaps. The result covers the places found at setup, not a channel Priya joined afterward, and it does not imply that live activity is current.

### Enzo returns to a discussion

Enzo's team broadcasts a reply to a thread that started before the import period. Accomplice imports the broadcast once and fetches the full thread, so the question and its replies remain linked. A relay's link to an Amp thread stays visible without Accomplice fetching anything from Amp.

An older copy of a message does not replace a known Slack edit. A fresh read can pick up an updated reaction list or relay text even when Slack did not mark it as edited. When a later feature asks for originals, it can distinguish recovered content from a known deletion and from a message Slack does not return to this user.

## User stories

**Priya connects Slack before starting work**

- Priya can connect once and start importing history without another action.
- Priya can get recent history from all places found at setup before the scan moves to an older day.
- Priya can see progress, the next retry time, and which intervals the import could not cover, including pages the service could not read after retries.
- Priya can restart without losing completed work.

**Enzo returns to a discussion**

- Enzo can retain original links, source markup, and each reply's parent.
- Enzo can get later observations of reactions and relay text without an older copy undoing a known edit or deletion.
- Enzo can retain a visible relay reference without Accomplice importing private target details.
- Enzo can have Accomplice request originals again and distinguish full and partial recovery, including individual deletions and unavailable messages.

## Goals

- Scan a configurable interval, 30 days by default and never less than 30, across all four member place types found in initial discovery. No older channel-history window starts before the newer window has been accounted for across that set.
- Traverse every page of every discovered thread where Slack allows it, including parents outside the interval. Keep one record per broadcast reply.
- On restart, reuse committed checkpoints under valid Slack cursors. Commit each accepted record change and its consequences together; stale and duplicate deliveries produce no downstream change.
- Demonstrate loading, a rate-limit wait, crash recovery, and complete history for the initial place set against a synthetic workspace with 12 member places and about 3,000 messages over 45 days. Demonstrate limited history both for a confirmed restriction and for exhausted work, without silently stalling the whole scan.
- Recover originals on request using the same access checks, pacing, and version comparisons as backfill.

## Non-goals

- Socket Mode, live edits or reactions, continuous membership and access rechecks, catch-up, search-based discovery of replies not surfaced in history, and live coverage (#10).
- Discovering or backfilling places not returned by initial discovery, including later joins and new DMs. #10 owns detecting those places and triggering a per-place historical import before extending the coverage claim to them.
- Joining accounts into participants or assigning relationship labels (#11), grouping messages into conversations (#13), resolving cross-source references, adding another connector, importing Slack work items, or sending.
- Importing unjoined public channels, downloading attachments, or adding a history browser or restoration UI.

## Design spec

### User flow

```mermaid
flowchart LR
  A[Settings: Sources] --> B[Connect Slack with existing setup]
  B --> C[History: Loading]
  C -->|Slack asks to wait| D[Show reason and retry time]
  D -->|Retry is due| C
  C -->|Service restarts| E[Restore saved progress]
  E --> C
  C -->|Scan finishes without gaps| F[History: Complete for initial places and dates]
  C -->|Scan finishes with source gaps or exhausted pages| G[History: Limited with reasons and intervals]
```

### Sources coverage

Reuse the existing Sources panel, SDK polling, status markup, and local date formatting. Add no controls, routes, or visual assets. Loading shows places fully covered and, once discovery finishes, the total discovered. Show the oldest covered point once there is a covered interval common to all initial places. Keep the separate rate-limit notice and hide it when its deadline expires.

For Complete, show dates and the scope: “Places found during initial Slack setup and threads found in their history. Places added later and replies Slack does not surface in history are not included.” For Limited, keep the scope and list affected intervals and reasons. Distinguish “Slack does not provide this history” from “Accomplice could not finish reading this history after retrying.” A run that is still processing can continue to show Loading after it records a gap; its final result cannot be Complete while any gap remains. Use the existing access guidance for a credential problem and the existing Disconnected status when paused by disconnect. Preserve the last committed history and never mark the separate Live coverage row current.

Verify these states with injected SDK transport. The installed-bundle demonstration still depends on #30.

## Tech spec

### Introduction and overview

Build on [durable change log and jobs (#3)](feature-change-log-durable-jobs-worker.md), [properties core (#6)](feature-properties-core.md), and [Slack setup and health (#8)](feature-slack-app-setup-and-connector-health.md). The [Sources concept](../concepts/sources.md) defines the records and connector; [Lifecycle](../concepts/lifecycle.md#fidelity) supplies the 30-day boundary; [Properties](../concepts/properties.md) defines provenance and withdrawal. Follow the [technical overview](../spec.md#durability-and-recovery) and ADRs [004](../adrs/adr-004-persistence.md), [005](../adrs/adr-005-api-and-live-updates.md), [008](../adrs/adr-008-slack-integration.md), [009](../adrs/adr-009-background-work.md), and [011](../adrs/adr-011-keychain-activation.md). This slice unblocks #10, #11, and #13 but supplies no live coverage guarantee.

A **place** is a Slack channel or DM. A **window** is a half-open UTC interval assigned to each place in the initial set. A **checkpoint** identifies the next uncommitted page. A **history limit** identifies an interval or kind of data not covered, either because of a source restriction or because bounded import work failed. It is not a successful checkpoint.

### System design and architecture

```mermaid
flowchart LR
  UI[Mac Sources panel] -->|Existing typed source routes| S[Service and credential coordinator]
  S --> W[SQLite writer and durable jobs]
  W --> C[Slack connector: mapping, backfill, pacing, originals]
  C -->|Typed read requests| B[Service Slack transport and Keychain access]
  B --> Slack[Slack Web API]
  W --> DB[(SQLite: records, properties, jobs, checkpoints, health)]
```

`packages/sources` owns the common schemas, transaction-scoped writers, material integration, change registration, and `connector.ts`. Keep the existing `records.ts` source-connection API distinct from common records in `records/`. `packages/source-slack` owns response validation, `src/map/`, backfill, `src/pacing.ts`, and original retrieval. `apps/service` composes them with the existing writer, jobs, properties, and Slack lifecycle.

Use a typed internal transport for fixed methods and bounded, validated parameters. The service reads the active user credential from Keychain; handlers receive bounded page data or a typed outcome, never credential bytes. Slack history reads do not use the app token.

```mermaid
sequenceDiagram
  participant S as Source writer
  participant J as Durable jobs
  participant A as Slack read transport
  participant D as SQLite
  S->>D: Connect, lock identity, seed run and first job
  J->>D: Read checkpoint and binding; reserve observation sequence
  J->>A: Fetch one bounded page through pacing gate
  alt Valid page
    A-->>J: Validated page
    J->>D: Commit records, obligations, health and next cursor
  else Rate limit
    A-->>J: Retry deadline
    J->>D: Persist method floor and defer unchanged checkpoint
  else Retry budget exhausted
    J->>D: Account for dead obligation with a gap, not a cursor advance
  end
```

### Detailed design

#### Common record schema

Provide Zod input and stored shapes and matching Drizzle tables under `packages/sources/src/records/`. Re-export schema definitions under `packages/sources/src/schema/` for the existing migration glob. Use an additive SQLite migration with no seed or network access. Shared source content lives apart from per-viewer access, personal data, and coverage.

Each of the five record tables has a stable local ID, `source_id` (FK to `sources`), native `identifier`, original `link` (nullable when no meaningful link is available), and typed `source_version`. Enforce uniqueness on `(source_id, identifier)` within each kind. References between records use source-qualified identities and can name a parent or actor not yet fetched. Do not invent records to satisfy foreign keys. Use epoch milliseconds for display and coverage metadata and exact Slack timestamp strings for identities, comparisons, and API bounds. Store small validated lists and tagged values as typed JSON, not raw provider payloads.

| Table or group | Additional fields and constraints |
| --- | --- |
| `source_accounts` | Name and handle when supplied; kind `person`, `bot`, or `app`; deactivation flag; home workspace when known. |
| `source_places`, `source_place_access` | Place type `channel`, `private-channel`, `dm`, or `group-dm` and name; separate visibility and permission version keyed by source, place and viewer. |
| `source_messages` | Place, author, source time, source-markup text, parent, mentions, links, reactions, attachment names, edited time, deletion flag and snapshot watermark. Text is null on a tombstone; an explicit tombstone may lack an author. Index source/place/time and parent. |
| `source_activities` | Affected record kind and identity, actor if supplied, time, type and typed result; index affected record and time. |
| `source_work_items` | Title, state, nullable assignee and requested actors. Schema and generic writer only. |
| `source_references` | Owning message FK, link position, target source namespace and canonical identifier, visible label, resolution state and optional relayed native event identity. Key by owner and position; index target. No fetched target fields. |
| `source_evidence` | Subject account or work item, assertion source, stable fact key, meaning and typed value, visibility scope, source version, and assertion or withdrawal state. Keep accepted versions by assertion, subject, fact key and version; index current lookup. Deliver authorized current facts with their subject, not withdrawn values through history. |

Define references in `references.ts` and evidence and membership facts in `evidence.ts`. Keep references `unresolved` in this release; even a local match is not proof of access. Record Slack's assertion of the connected account's membership in enumerated places. Do not infer others' memberships or identity from matching text. Keep Slack directory email returned under `users:read.email` as source identity evidence, preserving what Slack asserts without marking arbitrary profile text verified. #11 interprets the evidence.

#### State ordering and publication

Normalize a Slack message to `(source, channel, original message ts)`. An edit or delete envelope uses the affected timestamp for identity, not the event timestamp. Authoritative revision order is terminal explicit deletion > edit > original, then exact `edited.ts` among edits. A lower authoritative revision cannot replace any part of the winning message, regardless of observation sequence. Keep delete-first tombstones; remove text, attachment names, mentions, reactions, references, and other derived content on deletion while retaining identity, place, and thread linkage. Absence alone is never deletion.

When authorized `conversations.history` or `conversations.replies` returns a message snapshot, including during original retrieval, use a durable per-source observation sequence assigned before dispatch as the tie-breaker within the same authoritative revision. Carry the assigned sequence through response handling; replaying that response preserves its sequence. A higher sequence at the same revision can refresh text (including unmarked bot rewrites), reactions, and attachment names supplied by the read. Update text and its derived mentions, links, references, and relay assertion together. An omitted field in a partial snapshot does not erase a known value; a supplied empty value, or an omission the method contract defines as empty, can clear it. For the same revision, reject an older or equal sequence. An exact replay is a no-op; a newer identical snapshot can raise the watermark to fence older in-flight observations but emits no record change or jobs. Observation order breaks ties only; it is not proof of when Slack changed an unversioned field. The connector cannot detect an unmarked rollback in a later response. Raw replay or direct delivery without a fresh snapshot sequence cannot win an equal-revision tie. #10 must supply authoritative versions or a separately ordered change path for live updates, not treat arrival time as a Slack revision.

Other common writers also compare typed versions. Prefer source revisions for mutable account, place, evidence, or permission facts; where Slack supplies none for a directory or discovery snapshot, compare the dispatch observation sequence among snapshots of that kind. Omission is not deactivation or withdrawal. Immutable activities use stable native event identities. Access transitions are ordered separately from content, so late content cannot reopen access.

In one writer transaction, apply each accepted change and its child rows, register supporting material through #6, and publish declared source-origin values with same-transaction evidence. Report monotonic local material versions; use place and record support where both control visibility. Explicit deletion uses terminal material deletion and explicit permission loss uses withdrawal. Append an identifier-only change entry (`new`, `edited`, `deleted`, or `access-changed`), then enqueue follow-up jobs registered for that kind. Snapshot refreshes that change visible fields use `edited` without inventing a Slack edit timestamp. Register definitions and handlers before sealing Properties and starting jobs. No production downstream consumers register in this slice beyond required material integration. A transaction failure rolls back record, material, change log, jobs, and any page checkpoint together.

#### Slack mapping

- Page `users.conversations` for the connected user with all four types. Include readable archived member places; deduplicate by channel ID and exclude unjoined public channels. Build place links from the validated workspace domain (`https://<domain>.slack.com/archives/<channel>`); message links add `/p<ts-without-dot>`, and reply permalinks include the parent's `thread_ts`.
- Preserve original markup and parse Slack tokens for user, channel and user-group mentions and labeled links. Decode escapes for display after tokenizing. Keep supplied reactions and file names; never download files. Map joins, leaves and channel changes such as `channel_rename` to activities with actor, affected place and result, not to live ACL changes.
- Page `users.list` for people, bots and apps and use paced `bots.info` for bot-only authors, keyed by source and bot ID. Keep the reported Slack Connect home workspace and deactivation state. If lookup is delayed, retain the author identity and a durable lookup obligation; if unavailable, leave metadata unknown. Do not drop a readable message for missing author enrichment.
- Recognize Slack message, Linear issue, GitHub issue and pull request, and Amp thread links by host and path. Keep source-qualified canonical keys and visible labels. Unsupported links remain ordinary links. A relay keeps its own Slack identity and a reference to what it reports. Only record a native event identity when the payload singles out that event; a thread-only notification stays a thread reference. Never fetch the target.

#### Backfill and checkpoints

Register `slack.backfillDays` as a safe integer of at least 30, default 30. Capture the depth and high-water time when the run starts. Seed one initial run atomically with successful connection and the one-way `lockSourceIdentity` before creating source-owned work. A recovery hook seeds an eligible existing #8 source once and reconciles unfinished obligations. Reconnect to the same identity retains completed history and resumes unfinished work, not downtime coverage. Changing the setting does not automatically launch another run in this slice.

| Backfill storage | Keys and state |
| --- | --- |
| `slack_history_run` | Source FK and run ID; fixed `from`, `to`, depth, phase and current window; at most one initial run per source. Store discovery checkpoint and whether enumeration completed successfully. |
| `slack_history_place` | `(run_id, place_id)`; frozen initial set, oldest contiguous covered boundary and terminal state. Later per-place imports can use separate obligations; do not add later memberships to the initial set or its denominator. |
| `slack_history_page` | `(run_id, phase, place_id, window_start, thread_root)` with normalized keys; expected cursor, traversal generation, reset count, active job ID, and state `pending`, `covered`, or `limited`. One thread obligation per run/place/root; record its owning window. |
| `slack_history_limit` | Run, optional place and thread, affected half-open interval or change kind, and safe reason code that distinguishes source restrictions from import failures. Index by run and interval. |
| `slack_method_delay` | App/workspace and method key with absolute retry deadline; restores admission floors. |

1. Persist each discovery page before advancing its cursor. Freeze the distinct returned member places on discovery completion. This is the set returned by the traversal, not an atomic Slack membership snapshot. A place joined during discovery is covered only if that traversal returns it. Do not poll for later additions, add them on reconnect, or count them as covered. At #10 handoff, use the stable place identity and checkpoint model to seed a separately scoped per-place import on new or regained membership or DM discovery; only its own successful scan can support a coverage claim for that place.
2. Scan `[to-24h,to)` across the frozen set, then successive one-day windows clipped at the configured lower bound. Send fixed bounds to `conversations.history`; normalize inclusivity and filter by exact Slack timestamp. A root with replies or a broadcast carrying `thread_ts` creates a durable, deduplicated thread obligation in the history page transaction. Once the current window's history pages finish or have limits, page those threads in full with `conversations.replies`. Do not re-fetch an already fully traversed thread on duplicate discovery within the run. The next older window does not start until the current history and thread obligations are covered or limited. Out-of-window content returned in full thread expansion is the explicit exception to timestamp order and does not advance another window's coverage. If a discovered broadcast's parent is unavailable, keep the parent reference and record a thread gap. Discovery of older parents with no reply in history belongs to #10.
3. Process one bounded provider page per background-priority job. Use `ctx.call` outside SQLite transactions. Use `commitIfCurrent` to check lease, source access, captured binding identity, run and expected checkpoint; a stale publication cannot advance the cursor. In one short transaction, apply the page, save thread or enrichment obligations, update checkpoints and health, and enqueue the exact next page obligation if any. Use only opaque IDs in job payloads. Persist the job ID for an obligation when enqueuing it. Disconnect and confirmed credential problems block the affected work, retain progress, and use existing guidance. Unblock on verified repair; fence results from the old binding.
4. After a crash between fetch and commit, retry from the last durable cursor. When Slack explicitly invalidates a cursor, reset that unfinished place/window or thread traversal to its first page once; keep already accepted records. A second invalidation or a cyclic cursor takes the bounded failure path, not an infinite reset. Never reread completed traversals solely on restart. Malformed responses and transient failures are not empty pages.

#### Exhausted work and the window barrier

Use #3 safe retries with at most five failed attempts per page, including counted lease expiries. Rate-limit deferrals and confirmed credential blocks do not consume this budget. For a terminal source restriction, account for the affected range immediately. For a read that dies or is exhausted, account for it as `limited` with an import-failure reason. Both paths keep the uncommitted cursor for diagnosis; neither claims the page or its interval was covered.

Add a bounded, transactional reconciliation pass at startup and a durable recurring pass (at most one minute between eligible passes) while unfinished scans exist. Inspect the exact current #3 job ID through a narrow queue status read. If that obligation's job is dead, and its generation and checkpoint still match with no active successor, write the limit and mark the obligation accounted for in the same transaction as the scheduler wake-up and health update. A dead job and successful successor racing cannot both close the same obligation. Keep pending, running, deferred, and credential-blocked jobs pending in coverage; do not mistake them for dead work. Reconciliation is idempotent across crashes and does not depend on a log event arriving.

For a failed history page, use its place/window interval; for a failed full-thread traversal, use the requested period if the missing replies cannot be bounded more narrowly. Continue other work in the window and then allow older windows. If discovery exhausts its retries, freeze only the places already returned, record a run-wide limit for possibly undiscovered places, and scan that subset; an incomplete enumeration, including one that fetched zero places, cannot yield Complete. An exhausted account enrichment lookup is diagnosed and leaves unknown metadata; it does not block the history barrier. Operational limits remain after restart. This slice adds no automatic rerun or retry button for terminal gaps; a later coverage repair can clear a limit only after scanning the missing scope successfully.

#### Pacing and health

`pacing.ts` uses #3 destination token buckets per Slack Web API method and applicable app/workspace rate scope, with conservative burst settings and a documented internal-app tier table. Share the gate between backfill and originals and for overlapping validation calls. Keep validation notices separate from ingestion delay. On 429, honor a valid `Retry-After` as an absolute admission floor; use capped backoff for a missing or invalid header. Persist the method deadline and visible connector delay without advancing the cursor. Defer and release the slot rather than sleep, drop work, or consume the failure budget. Restore unexpired floors before dispatch after restart. Unrelated eligible methods can proceed within the window barrier and cannot clear another method's active delay.

Use `writeSourceHealth` and the existing wire shape. During unfinished work project `loading` with unit `places`, the count fully covered, the total after successful discovery, and `oldestCoveredAt` based on the latest of the initial places' oldest contiguous boundaries from the fixed `to`. Use null if no all-place interval is established, including incomplete discovery. Empty fully paginated windows are covered unless there is evidence of a gap. A successfully enumerated empty set is complete for the configured period. Record provider truncation or explicit retention or place-visibility restrictions with the affected interval and a safe reason; never infer retention from low volume. At terminal state use `limited` for any recorded source or operational gap, otherwise `complete` for the fixed dates and frozen initial set. Complete does not mean all current memberships, hidden older-thread replies, or unreported historical deletions were covered. Keep Live `not-started`, subject to the existing access-issue projection. Clear the visible ingestion delay on disconnect while retaining any admission floor needed on reconnect.

#### Connector and original retrieval

Define `backfill`, `live`, `catchUp`, `fetchOriginals`, and `health` in `packages/sources/src/connector.ts`, plus optional `send`. Slack `live` and `catchUp` have typed not-implemented outcomes until #10; `send` is absent. These contracts are service-internal. Existing Sources routes keep their guards and wire shapes.

- `fetchOriginals({ messageIds })`: validate source-scoped IDs. Look up exact native place and timestamp; use the saved parent and reply paging for thread replies. Return `recovered` with authorized content from the winning record after normal upsert, `deleted` for an explicit or already-known terminal deletion when the identity can be disclosed, or `unavailable` when visibility cannot be confirmed or Slack does not supply the message after a successful lookup. Use fresh read observation sequences under the same revision rules. A stale response cannot restore a tombstone or replace a known edit. Absence does not change the record. Temporary transport errors are retryable failures, not visibility or deletion evidence. A batch with an unrecovered expected original is partial.
- `fetchOriginals({ place, from, to })`: validate place and nonempty ordered bounds; page the interval and discovered threads. Return authorized in-range results and intersecting known or newly observed coverage limits. Store retrieved out-of-range thread context through normal writers without returning it as an in-range result. A range is complete only when fully paginated with no applicable limits, subject to the stated discovery scope. When recovery is evaluated against explicit expected IDs, all must be recovered. An interrupted or unknown page cannot prove completeness.

Both forms share the paced transport, version-checked writers, and binding and access fences. Recheck authorization before returning content. Original retrieval does not move initial backfill cursors or silently revise its coverage claim.

### Security, privacy, and compliance

Use the saved user token and fixed Slack API origin. Validate IDs, ranges, cursors, page shapes, method parameters, and binding identity at service boundaries. Enforce access on reads and publication. Proactive access recheck and withdrawal triggers from Slack events remain #10. Retain records on disconnect per #8. Keep content and evidence in the private per-user database, not in receipts, checkpoints, client health, or job payloads. Do not log tokens, raw provider errors, message text, email, place names, displayed links or attachment names. Treat rendered content as untrusted; do not render Slack markup as raw HTML. Fixtures must not use `data/` or real Slack credentials.

### Observability

Use safe structured codes for scan start and resume, page commit and retry, cursor reset, rate limit, credential block, scope restriction and exhausted obligation. Track counts, page timing, method names, time rate limited and oldest unfinished obligation. Log and surface terminal read failures as import gaps, not as Slack retention or successful empty history. No new telemetry or alert-delivery service is required.

### Testing plan

- **Unit and property tests:** Cover all Slack mappings, including escaped markup, labeled links, user groups, bots and apps, deactivation, Slack Connect, activities, and relayed event versus thread-only references. Permute and repeat original, edit and explicit delete deliveries; verify stable IDs, winning state, scrubbed tombstones and no downstream work for stale or duplicate deliveries. Test an unmarked relay rewrite that replaces old references and a reaction addition and removal at the same edit revision. Reorder their responses while preserving dispatch sequences; verify older ones cannot undo newer observations and a fresh lower-revision copy still cannot undo an edit or deletion. Test identical refreshes and omitted versus explicitly empty fields. Check evidence visibility and material withdrawal with #6.
- **Worker and durability tests:** Inject rollback between record and checkpoint changes. Interleave a page with a newer direct upsert and with binding replacement or disconnect. Use fake clocks for per-method admission, 429 waits and restore after restart; verify other eligible work continues. Force a malformed page and repeated invalid cursor, exhaust the retries, and verify exact-job reconciliation records the correct gap once without advancing the failed cursor. Cover discovery failure with zero or some discovered places and verify that restart does not clear the limit. Test that a deferred or running job is not mistaken for a dead one.
- **Service integration:** Extend the #8 fake server with `users.conversations`, `conversations.history`, `conversations.replies`, `users.list`, `bots.info`, and 429 simulation, driven by `packages/source-slack/test/fixtures/`. Connect the emitted service to a synthetic workspace of 12 member places and about 3,000 messages over 45 days. Verify that the latest day's ordinary history commits across all places first, followed by full discovered threads and then older windows. Verify a broadcast's pre-boundary parent and no duplicate; use explicit deletion fixtures, not a claim that Slack history enumerates deletions. Kill the service between fetch and commit and prove that only the interrupted page repeats under valid cursors, and that final records and downstream changes match an uninterrupted scan. Verify identical replay is idempotent, the baseline ends Complete for 30 days, and provider and exhausted-job variants end Limited while other eligible work completes. Add a place after discovery and verify it is not scanned or counted, and completion still refers to the initial set. Exercise both originals forms and all outcomes.
- **Presentation:** Verify Loading with progress, active and expired delays, scoped Complete dates, and Limited with both source and operational reasons. Check that later places are not implied by the copy, that disconnected and credential-blocked states have guidance, and that nothing marks Live current.

### Alternatives considered

- **Scan a whole place before moving to the next.** Simpler scheduling, but recent messages in other places would wait behind older history. Use an all-place window barrier.
- **Fetch threads inline in a history job.** Simpler control flow, but large threads turn one page into unbounded work. Use separate durable reply pages.
- **Treat each new Slack response as more authoritative than any stored revision.** That captures unmarked updates but lets an older source revision replace an edit. Use observation order only within equal authoritative revisions.
- **Stop globally at the first dead page.** It preserves a strict all-or-nothing scan but strands readable work without an accurate terminal status. Record a scoped gap and keep scanning instead.

### Risks

- Slack may omit older replies, edits, or deletion evidence. Scope coverage to what was enumerated and scanned; reserve new-place coverage and broader discovery for #10. Never infer a delete from absence.
- Observation order cannot prove source chronology when Slack supplies no revision. Fence reordered responses, protect native edits and deletions, and avoid claiming more freshness than the observed data supports.
- Rate tiers and access vary. Confirm #8 scopes and read behavior with an internal test app, use conservative pacing, and honor Slack's retry floor. Long threads remain bounded to one page per job.
- A job can die without returning a typed failure. Reconcile exact durable job state, rather than relying on best-effort logs or a worker callback to release the window barrier.

## Task list

Land the common records, writers and mapping first. Land backfill, pacing, coverage, originals, and end-to-end proof second. These tasks are planning output, not permission to implement.

- [ ] **Story: Common source records (first landing)**
  - [ ] **Task: Define common schemas and connector contract**
    - **Description**: Add Zod shapes, Drizzle schemas and an additive migration for the five kinds, references, evidence and separate access; define the typed connector methods.
    - **Acceptance criteria**:
      - [ ] The migration applies to a #8 database without changing existing source IDs or seeding content. Keys and indexes match the schema.
      - [ ] References contain no fetched target data; evidence preserves assertion meaning, visibility and history. Slack writes no work items.
      - [ ] The contract includes the five required members and optional `send`; unsupported Slack operations do not report success.
    - **Dependencies**: #8 Slack source schema
  - [ ] **Task: Implement ordered writers and atomic change publication**
    - **Description**: Compare authoritative revisions and snapshot sequences and publish accepted changes through Properties, the change log, and registered jobs.
    - **Acceptance criteria**:
      - [ ] Create/edit/delete permutations and repeats converge; lower revisions and equal-sequence replays have no downstream effects. Tombstones scrub content and retain identity.
      - [ ] An unmarked bot rewrite replaces text and references and a reaction change adds or removes a reaction. Older in-flight observations and fresh lower-revision copies cannot undo the winning data. Identical fresh snapshots do not emit changes.
      - [ ] Material loss withdraws a dependent value, late content cannot restore access, and injected failure rolls back record, material, log, and jobs.
    - **Dependencies**: Task: Define common schemas and connector contract; #3; #6
- [ ] **Story: Slack mapping (first landing)**
  - [ ] **Task: Map places, accounts and activities**
    - **Description**: Normalize membership and place metadata, directory and bot accounts, source evidence, and history activity subtypes.
    - **Acceptance criteria**:
      - [ ] Synthetic tests cover all four place types, joins, leaves, channel changes, deactivation, bot-only authors, Slack Connect home workspace, and authorized membership and email evidence.
      - [ ] Missing enrichment leaves unknown metadata; no arbitrary profile claim becomes verified evidence.
    - **Dependencies**: Task: Define common schemas and connector contract
  - [ ] **Task: Map messages, links and relays**
    - **Description**: Normalize source markup, reply and broadcast identities, exact edit/delete keys, and visible references without following links or downloading files.
    - **Acceptance criteria**:
      - [ ] Tests cover escaped characters, labeled links, user/channel/group mentions, all supported link types, reactions, file names, one broadcast identity and correct parent links.
      - [ ] Native-event and thread-only relays have distinct reference shapes and both retain their Slack identity.
    - **Dependencies**: Task: Define common schemas and connector contract
- [ ] **Story: Durable Slack backfill (second landing)**
  - [ ] **Task: Extend fake Slack and synthetic fixtures**
    - **Description**: Add the five reads, cursor paging, explicit gaps and tombstones, and scripted 429s to the #8 fake server.
    - **Acceptance criteria**:
      - [ ] The baseline has 12 member places across four types and about 3,000 messages over 45 days; add an unjoined public channel separately.
      - [ ] Fixtures include a pre-boundary parent, a broadcast, edits, tombstones, bots, Slack Connect, malformed pages, repeated invalid cursors, and a place added after discovery. No real workspace data is used.
    - **Dependencies**: #8 fake Slack server
  - [ ] **Task: Implement paced Slack read transport**
    - **Description**: Use fixed methods and the saved user token; allocate observation sequences before dispatch and enforce method-specific admission floors.
    - **Acceptance criteria**:
      - [ ] Fake-clock tests prove method pacing, 429 with and without a valid header, persisted deadlines after restart, and progress of eligible work while a request waits.
      - [ ] Job payloads, IPC and diagnostics contain no credentials; provider errors surface only as safe typed outcomes.
    - **Dependencies**: Task: Extend fake Slack and synthetic fixtures; Task: Implement ordered writers and atomic change publication; #3; #8
  - [ ] **Task: Seed history runs and freeze the discovery set**
    - **Description**: Register depth, create checkpoint storage, and seed or resume a locked source via connection and startup hooks.
    - **Acceptance criteria**:
      - [ ] New and existing eligible sources get at most one initial run with fixed bounds and default 30-day depth. Reconnect resumes the same run, and late pre-disconnect or pre-replacement results cannot publish.
      - [ ] Enumerate all four types and freeze only returned places. An unjoined public channel is excluded and a post-discovery join or new DM neither starts #9 work nor changes the denominator.
    - **Dependencies**: Task: Implement paced Slack read transport; Task: Map places, accounts and activities
  - [ ] **Task: Traverse windows and full threads**
    - **Description**: Process bounded background pages, store reply obligations, and gate older windows on durable state.
    - **Acceptance criteria**:
      - [ ] Newest ordinary history arrives across all initial places first. Full thread paging includes the broadcast's older parent and one copy of the broadcast. Exact-boundary messages belong to one window.
      - [ ] The page's effects, next cursor and successor commit together. A newer direct upsert wins over a stale page. An invalid cursor can reset only an unfinished traversal and cannot cause unlimited resets.
    - **Dependencies**: Task: Seed history runs and freeze the discovery set; Task: Map messages, links and relays
  - [ ] **Task: Account for exhausted obligations**
    - **Description**: Bound read retries and reconcile exact dead jobs into durable, scoped limits without marking the failed pages covered.
    - **Acceptance criteria**:
      - [ ] A persistently malformed page and a dead thread job each generate one operational limit and let eligible older windows proceed. A failed cursor does not advance. Restart preserves the limit, and reconciliation cannot override a valid successor.
      - [ ] Partial or empty failed discovery cannot yield Complete; pending, deferred, and credential-blocked work is not classified as dead.
    - **Dependencies**: Task: Traverse windows and full threads; #3
  - [ ] **Task: Project scoped history health in Sources**
    - **Description**: Report saved per-place progress, known limits and method delays through existing health and UI.
    - **Acceptance criteria**:
      - [ ] Tests cover the oldest common covered point, successful empty discovery, expired delay, and distinct source and import-failure reasons at Limited.
      - [ ] Complete names the initial discovery scope and fixed period and does not imply later places or hidden replies. Disconnect retains committed history; no state upgrades Live coverage.
    - **Dependencies**: Task: Account for exhausted obligations; Task: Implement paced Slack read transport
- [ ] **Story: Original retrieval and service proof (second landing)**
  - [ ] **Task: Implement original retrieval**
    - **Description**: Recover exact IDs and paginated ranges using the common pacing and writer paths.
    - **Acceptance criteria**:
      - [ ] Tests distinguish recovered, deleted, unavailable, and retryable failure, including exact reply recovery, updated unmarked fields, and a stale copy after an edit or deletion.
      - [ ] Complete and partial range results report applicable gaps without exposing denied content or changing backfill coverage.
    - **Dependencies**: Task: Traverse windows and full threads; Task: Project scoped history health in Sources
  - [ ] **Task: Prove restart, coverage, and convergence in the service**
    - **Description**: Drive the emitted service on the synthetic workspace through connection, loading, pacing, process kill, restart, and completion.
    - **Acceptance criteria**:
      - [ ] Request and commit evidence proves newest-window ordering, explicit reply pagination, 429 delay, and retry of only the interrupted page under valid cursors. Baseline coverage ends Complete over 30 days for the initial places.
      - [ ] A late place remains out of the completed set. Confirmed and exhausted gaps end Limited with different reasons. Replay and interleaved edits leave no duplicate or resurrected records.
    - **Dependencies**: Task: Project scoped history health in Sources; Task: Implement original retrieval
  - [ ] **Task: Record module wiring and scope boundaries**
    - **Description**: Update the agent code map as modules land and record the membership boundary and #10 handoff.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` documents common records, connector, mapping, transport, pacing, and backfill and coverage modules in the landing that introduces each.
      - [ ] `context-agent/decisions/slack-backfill-scope.md` explains the volume tradeoff for excluding unjoined public channels, the frozen initial set, what Complete covers, and #10's obligation to seed history for later places before claiming they are covered. Agent docs also record the thread caveat, observation ordering, and exhausted-work recovery.
    - **Dependencies**: Task: Define common schemas and connector contract; Task: Map messages, links and relays; Task: Account for exhausted obligations
