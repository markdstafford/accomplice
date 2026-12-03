---
created: 2026-12-03
last_updated: 2026-12-03
status: approved
issue: 21
specced_by: autocatalyst
---
# Live views, preview, and list actions

## What

Accomplice opens on To do. Users can also browse Catch up and All, select a conversation to read its preview, and mark it done, mute it, or undo without leaving the list. Rows and counts update as conversations change. Each view remembers its sort, row and preview properties, and preview width across clients.

## Why

Priya needs to tell what is waiting on her from what she only needs to read. She should not have to refresh a list, find her place after every change, or wonder whether Accomplice noticed her Slack reply. Curtis needs those same lists and counts to reflect only conversations he can open, even after the app has been away.

## Personas

- **Priya: product manager** — Works through questions in To do and follows launch updates in Catch up.
- **Curtis: customer support lead** — Follows engineering conversations using only the evidence he can read.

## Narratives

### Priya answers a rollout question

Priya opens Accomplice with Slack connected. Her manager's DM question sits at the top of To do. She selects the engineer's rollout question, checks the ask in the preview, and opens the original in Slack.

After Priya replies, the row stays selected and says “you replied · checking.” When Accomplice confirms the answer and attention falls below input, the row leaves and selection goes to the next remaining item.

### Priya catches up on the launch

Her manager's launch-date mention is high importance but asks nothing of her, so it sits near the top of Catch up and is absent from To do. Reading it long enough marks it opened. The count changes at once, but the row stays under her selection until she moves on. A reaction the next day brings it back.

This time Priya presses the default Done shortcut, `e`, and then Undo, `⌘Z`. The choice is undone, but the item stays out of Catch up because marking it done also opened it. It appears in All. Had someone reacted between Done and Undo, it would have returned to Catch up.

### Curtis reconnects after an access change

Curtis sees two conversations in All that coworkers see as one. Nothing moves for him when they merge on evidence he cannot read. When he gains access to that evidence, he sees one row absorb the other and his count drops to one.

Later Curtis wakes his Mac after losing access. The app shows that it is reconnecting rather than showing the old rows, counts, or preview. When the list returns, the withdrawn content is gone, even if it was last shown in a different view.

## User stories

**Priya answers a rollout question**

- Priya can start in To do and see the most important waiting items first.
- Priya can read the pinned ask and authorized conversation content without leaving the list.
- Priya can open the Slack original from the preview or the row menu.
- Priya can distinguish an answer being checked from a cleared ask.
- Priya can continue from the next row when her selected item leaves.

**Priya catches up on the launch**

- Priya can switch among built-in views and see unread and total counts where appropriate.
- Priya can read a selected row without losing it when opening it clears its unread status.
- Priya can mark an item done or mute it from the keyboard, preview, or row menu.
- Priya can undo recent choices without restoring items that no longer match the view.
- Priya can change which properties she sees, what the preview pins, and how the view sorts.
- Priya can resize Catch up's preview without changing To do's width and see that preference on another client.

**Curtis reconnects after an access change**

- Curtis can see counts that include only distinct items he can open.
- Curtis can see a merge or split only when his own view of the conversations changes.
- Curtis can use a second client without moving selection in the first.
- Curtis can tell when the app is reconnecting and the list is not ready.
- Curtis can resume without rows, previews, or feedback from lost access reappearing.

## Goals

- In a healthy, unsaturated integration fixture, publish the manager DM's To do enter event within five seconds of accepted, placed Slack input with the formal rule's required evidence available and the policy model job blocked. Time ask-dependent cases from admitted asks, not from a message that has not yet produced an ask.
- Give every client the same ordered membership, distinct counts, and saved settings at the same committed view position. Reproduce the pending, suppression, merge, Catch up, and undo examples in service tests.
- Reproduce rollout checking, selection, lingering rows, and reconnect in client tests. No withdrawn content survives in the visible surface or a late response.
- Verify the shared shell at 1280, 900, 680, and 360px, with keyboard access, both themes and densities, and reduced motion.

## Non-goals

- Grouping UI or projection, pinned views and sidebar changes, and triage (#22). The model reserves group and pinned fields; this release cannot write them.
- User-built view creation, deletion, renaming, or filter editing. Chip reordering, Layout, and Duplicate view are not shipped here. An in-memory custom view proves the evaluator is reusable.
- First-run screens (#23), text search and saved searches, quick replies and drafts, and a new Ask about this handler.
- New item kinds, new attention or conversation policy, compatibility for deployed clients, or bulk selection or bulk commands.

## Design spec

The issue's design acceptance criteria take precedence over its earlier keyboard, count, and motion descriptions. Compose the existing shell from the [UX concept](../concepts/ux.md) and [design system](../../context-agent/wiki/design-system.md), using only `@accomplice/ui` components and token utilities. Use the design lab's Full-size shell and the design system's Rows and selection, Feedback, and View settings menu patterns as visual references. Add synthetic specimens for new patterns rather than one-off styles in the Mac app.

### Browse, read, and act

```mermaid
flowchart TD
    A[Open To do or pick a view chip] --> B{Current view reconciled?}
    B -->|No| C[Show shared loading or reconnecting state]
    C --> B
    B -->|Yes| D[Show ordered list and counts]
    D --> E[Select a row and show its preview]
    E -->|Open or dwell| F{Opening alone removes it from Catch up?}
    F -->|Yes| G[Update counts and keep selected row until selection moves]
    F -->|No| E
    E -->|Done or Mute| H[Move selection on and show Undo feedback]
    H -->|Undo| I[Restore choice and follow current membership]
    E -->|Withdrawal| J[Remove row preview and effects immediately]
    J --> D
```

- **Toolbar and chips.** In title mode, show `N unread | N total` on the title baseline. When browsing all conversations, show all available views through a single line of chips plus a final `N more…` overflow chip when needed. Chip key caps show unread counts, with no number at zero; overflow lists every view without counts and highlights the current view. Use existing shell navigation rather than adding the #22 sidebar. Hide counts while loading, reconnecting, failed, or service down, and follow the shell's compact toolbar rules at 680px and below. Counts change with authoritative action updates, never with marker expiry.
- **Rows.** In order: unread dot, title (weight 600 when unread), muted truncating state line, right-aligned property chips, time. Title is always shown; use an authorized fallback title when the generated title is pending. State and time use their named slots when enabled; other shown properties follow the configured order in the property area. Attention is a pill, multi-select values are squared tags, and single-select values are tags with a colored dot. Align the 16px text edge and 8px fill edge to the toolbar and left column; the title follows the reserved unread gutter. Selected is accent tint plus inset ring; keyboard focus is the separate outside outline. Keep DOM focus on the listbox through departures and announce its active option. Feedback controls are keyboard reachable without making markers or effect layers listbox options.
- **Preview.** Place name at left; Done, Mute, Open in source, and More at right, plus Ask about this only if a working handler ships. More includes Undo when applicable. Buttons have accessible names, tooltips with current key caps, and expressible `aria-keyshortcuts`. Use the same actions and hints in the Radix row context menu. Below the top line: title, pins in saved order in a property list with a 72px label column, then messages. Show visible asks, why, and links without duplicating a pinned value. Use space, not rules, between sections. At 680px and below the preview stacks below the list; width alone never removes it. Shared empty and error layouts may hide the preview; the existing explicit preview toggle remains available.
- **Feedback.** Replace the acted row's on-screen slot with a Done or Mute marker showing the action, title, and Undo. The shared renderer takes the affected placements of one result and uses one marker at the first affected on-screen slot. Verify the several-rows rule with a synthetic result containing two visible rows; no bulk action or multi-selection affordance is added. Use a toast only if there is no visible slot. After about five seconds the marker leaves and the list closes up with the chosen motion. Marker expiry does not expire Undo. Only the marker for the next action on the Undo stack shows the shortcut. A definite failure returns the still-authorized row at its place with `Could not …` and Retry. A missing undo target settles quietly; an obsolete choice refreshes instead of offering a blind Retry.
- **Keyboard and motion.** Enable `done`, `mute`, `openInSource`, `undo`, and `viewSettings` in the shortcut registry; remove their Coming later labels. Defaults are `e`, `m`, `v`, `⌘Z`, and `.`. Read all bindings from the registry; the shortcuts sheet, not the native menu bar, is the list. Rebinding updates dispatch, hints, menus, and the sheet without restart. J/K use the same navigation as arrows, including repeat, bounds, and scrolling. Return and double-click deliberately open the item. Use Slide (default), Lift, Crossfade in place, and Calm with their shipped speed rules. Reduce Motion forces Calm without changing the saved choice. Switching views never animates rows. Withdrawals cancel affected effects immediately, with no exit or withdrawal-only reflow animation.
- **States.** Use the shared delayed skeleton, empty, view error, and service-down layouts. Reconnecting uses the shared waiting state; no cached content is rendered underneath it. Use the existing source trouble indicator without showing unsafe view content.

### Change a view

```mermaid
flowchart LR
    A[View settings button or registered shortcut] --> B[Named main panel]
    B --> C[Properties]
    C --> D[Pinned preview properties]
    B --> E[Sort]
    B --> F[Read-only Filter]
    C --> G[Save changes]
    D --> G
    E --> G
    W[Finish resizing or reset splitter] --> G
    G -->|Accepted| H[Use confirmed view settings]
    G -->|Rejected| I[Keep confirmed settings and show recovery]
```

Use the 360px overlay menu, constrained to the viewport, with the current value on each setting row and a back arrow in subpanels. Properties has search, ordered shown and hidden properties, visibility controls, and a final row for preview pins. Reordering works by keyboard as well as pointer. Sort edits a priority-ordered list of sortable properties and directions. Filter is read-only; To do reads `Set by attention`. Show the built-in name as read-only and Delete disabled with `Built in`. Do not show Group, Pin to sidebar, Layout, or Duplicate view. Save valid changes as made; show the confirmed result or an inline failure, never a locally re-sorted list.

Resize the preview through the existing splitter, not a new menu panel. Dragging gives immediate local feedback; save the view's preferred width on a completed resize or reset, not on each pointer move. In side-by-side layout the default is 44% of usable pane space, clamped to the shell's existing pane bounds. Other clients use the same preference with their own bounds. Stacking, hiding the preview, and resizing the window do not overwrite the preference.

## Tech spec

### Introduction and overview

Build on [ADR-004](../adrs/adr-004-persistence.md) (SQLite and Drizzle), [ADR-005](../adrs/adr-005-api-and-live-updates.md) (authenticated REST and SSE), [ADR-009](../adrs/adr-009-background-work.md) (durable jobs), [ADR-010](../adrs/adr-010-client-stack.md) (client ownership), and [the API and live updates](../spec.md). Extend the existing contract, worker, live provider, and Mac cache. [Properties](../concepts/properties.md), [lifecycle](../concepts/lifecycle.md), [conversations](../concepts/conversations.md), and [attention](../concepts/attention.md) own their values; [views](../concepts/views.md) owns the rules for combining them. #4 and #5 provide transport and shell; #19 and #20 provide effective Attention and actions; #47–#52 provide the design baseline. #21 precedes #22 and #23. Land the service half with tests before the Mac half.

An **item ref** identifies a kind and an authorized item. An **occurrence** is a selectable placement of that item: one per view here, potentially several under grouping later. An **anchor** is the immediately preceding occurrence (null means first). An API **marker** is an opaque log checkpoint, not the UI's Undo marker.

### System design and architecture

```mermaid
flowchart LR
    A[Slack and existing concept projections] --> B[Service writer and durable worker]
    B --> C[Views model catalog membership and order]
    C --> D[(SQLite view projection and change log)]
    D --> E[Fastify REST and live provider]
    A --> E
    E --> F[Typed SDK]
    F --> G[Mac TanStack Query cache]
    G --> H[Shared list preview and feedback components]
    H -->|Open choice or settings intent| F
```

`packages/views` owns evaluation and projection through read ports; it does not fetch Slack or call models. `apps/service` wires the ports, registers the production built-ins, and extends the existing conversation live provider rather than registering a second provider for the same kind. `packages/contract` owns wire schemas and route declarations; `packages/sdk` owns typed requests and stream recovery. The service owns saved settings, including preferred preview width; `apps/mac` owns temporary splitter state, selection, focus, dwell, feedback, and motion. `packages/ui` owns visuals and does not import the SDK.

```mermaid
sequenceDiagram
    participant Mac
    participant SDK
    participant API
    participant Writer
    Mac->>SDK: Open To do
    SDK->>API: Read snapshot and stream after marker
    API-->>SDK: Snapshot; withdrawals first, then changes and caught-up
    SDK-->>Mac: Commit batch and reveal
    Writer->>Writer: Admit reply; keep effective input while checking
    Writer->>Writer: Confirm answer; reconcile view and append change
    API-->>SDK: Authorized departure, count, caught-up
    SDK-->>Mac: Apply order and select next surviving occurrence
```

### Detailed design

#### Model and persistence

`packages/views/src/model.ts` defines a strict Zod schema: `id`, `ownerId`, `itemKind` (a registered kind, or all eligible kinds for To do), `name`, filter `{ match: allOf | anyOf, conditions }` or none, ordered sort keys `{ property, direction }`, optional `group`, ordered `rowProperties` and `pinnedPreviewProperties`, `pinned`, `shipped`, and optional `previewWidth`. Store a built-in key separately from the name. Each condition has a property, operator, and typed operands. Validate availability for the view's scope, duplicate keys, types, arity, ranges, choice values, and operation eligibility from the property kind. Text is display-only here. Add later optional settings without reinterpreting existing fields.

`previewWidth` is a finite fraction strictly between 0 and 1 of usable side-by-side content width after subtracting the pane gap and preview margin. Omission means `0.44`. Persist the requested fraction, not CSS pixels or a value clamped on another client. Reset explicitly saves `0.44`; omission in a partial PATCH leaves the prior value unchanged.

Add a Views-owned migration through the existing store migration path:

| Table | Fields and constraints |
| --- | --- |
| `views` | `id TEXT` primary key, `owner_id TEXT NOT NULL`, nullable `builtin_key TEXT` restricted to the three shipped keys, schema-validated `definition_json TEXT NOT NULL`; unique `(owner_id, builtin_key)` and owner lookup. Encode the definition, including `previewWidth` when set, in JSON apart from the identity columns. |
| `view_membership` | `view_id TEXT NOT NULL` references `views(id)`, `item_kind TEXT NOT NULL`, `item_id TEXT NOT NULL`, nonnegative `ordinal INTEGER NOT NULL`, `unread INTEGER NOT NULL` restricted to 0/1. Primary key `(view_id, item_kind, item_id)`; ordered read index `(view_id, ordinal)` and reverse lookup `(item_kind, item_id, view_id)`. Final ordinals are unique within each view. No source content. |
| `view_projection_state` | `view_id TEXT` primary and foreign key, checked `ready` flag, monotonic input and applied revisions. Fence initialization, superseded jobs, and rebuilds. Record access invalidation at the writer transaction that detects it, not only in the job. |

Seed stable owner-scoped identities once at startup without overwriting saved settings. Build projections for existing local data before serving them as ready; do not report zero counts for an unfinished build. Restart resumes queued work and does not duplicate views. Built-ins are non-deletable. Preserve developer fixtures without adding a second production protocol.

#### Catalog and defaults

`packages/views/src/catalog.ts` maps to canonical Properties definitions and owner reads. Cover title, summary, state, outcome, progress, top ask and why headline (display text); mover, places, participants and topics (references); started and last activity (dates); message count (number); lifecycle state, outcome status, attention, importance and active choice (choices); and the breakthrough marker using #20's plain text. Keep title and top-ask display adapters separate from evidence and action metadata. Use each owning definition's kind and choice order.

- **Has activity since opened** is a personal rule-origin flag. Recompute from authorized last qualifying activity and #20's last open when either changes. It is true if never opened or qualifying activity is strictly later than the open. Messages, reactions and edits qualify; reads and fetching originals do not. Use this flag for unread across these views. Unknown inputs never invent an unread item; distinguish confirmed absence from pending.
- **Waited since** is the oldest outstanding ask, not the displayed top ask. Fall back to last activity only when there is no outstanding ask. Oldest date first means longest wait first. Later item kinds can provide their own wait signal.

| Built-in | Membership after gates | Default sort | Default row properties | Preview pins |
| --- | --- | --- | --- | --- |
| To do | Attention's effective To do across eligible kinds | Importance high first, waited since oldest first | Title, state, attention, importance, top ask, waited since in the time slot | Top ask, state |
| Catch up | Conversation, attention watch **and** has activity since opened | Importance high first, last activity newest first | Title, state, attention, importance, last activity | State |
| All | Conversation, no additional filter | Last activity newest first | Title, state, attention, last activity | State |

#### Membership, ordering, and transactions

1. `membership.ts` checks viewer visibility before reading properties, then checks effective suppression. A suppressed item passes this gate only if the filter explicitly asks, by a positive choice condition, for its active done or mute choice. A negation or another `anyOf` branch does not waive suppression. Apply the full filter afterward. A breakthrough or reopened item follows effective values; its marker is not an undo target.
2. Evaluate each condition only with values usable for that operation. Pending matches neither `is complete` nor `is not complete`; another known condition can still satisfy an `anyOf`. Confirmed empty is not pending. Preserve permitted stale structured values unless the owner declares them unusable. A route change can make Attention pending; do not infer membership from an old judgment or the presence of a choice. Respect #20 suppression even when the base judgment is pending.
3. `order.ts` compares requested keys in priority order. At each compared key, pending follows known in either direction; two pending values tie at that key. Then compare last activity newest first, creation time oldest first, and stable `(kind, id)` independent of locale or intake order. Count distinct admitted refs, with unread as a subset.
4. Enqueue a high-priority, zero-debounce durable reconciliation job in the same writer transaction as changes to effective values, last open, qualifying activity, projection settings, visible placement, or visibility. Key ordinary work by owner and affected ref; use a bounded view rebuild for first start or sort edits. Re-read committed inputs and fence stale work. Do not wait for generated text or policy model jobs.
5. In one writer transaction persist membership, order and unread, and append identifier-only changes for enter, leave, move, count, settings and shown-field invalidation. Enter and move use a predecessor ref or start sentinel. Apply changes in an order that converges from the prior committed list; never emit a partial rebuild. Notify the live transport after commit. A width-only edit writes the setting and a settings change in one transaction without rebuilding membership, invalidating preview contents, or emitting row or count changes. Visible merges and splits carry one transition with surviving and affected occurrence refs; global topology alone cannot trigger it. Curtis's hidden merge changes neither his rows nor his count.
6. A Catch up leave carries `opened` only when the item remains visible, unsuppressed and at watch and the open alone changes the predicate from true to false. Done/mute, structural leaves and other filter failures use an ordinary leave. At the access-change commit, register a withdrawal or force resnapshot, and fence any affected memberships, counts and ordering that cannot yet be safely materialized. Do not wait for the queued job to apply that fence.

#### REST and stream contract

Declare operations in `packages/contract/src/routes.ts` and its Zod and OpenAPI schemas. The SDK exposes them and decodes documented failures. All routes use existing peer and bearer admission. Common errors: 401 unauthenticated, 403 forbidden transport, 400 invalid request, 413 oversized request, 503 starting/storage unavailable or unsafe-to-publish read, and 500 internal error. Do not distinguish missing from inaccessible items or views.

| Operation | Input and success | Additional behavior |
| --- | --- | --- |
| `GET /v1/views` | No query. `200 { views }` with owned definitions, catalog capabilities for editors, and `{ unread, total }` per view, in stable built-in presentation order. | Admit counts from one committed read; no unfenced counts. |
| `GET /v1/views/:viewId/snapshot` | `200` with view id, ordered rows (item ref, occurrence identity, unread, configured properties and freshness, safe action context), counts, built-in directory with saved view settings and counts, and opaque marker from the same transaction. | 404 for an unknown view. Use this directory as the chip and settings baseline; do not stitch an unversioned directory response onto a later checkpoint. |
| `PATCH /v1/views/:viewId` | Strict nonempty partial body of `sort`, `rowProperties`, `pinnedPreviewProperties`, and `previewWidth` only; `200` with saved definition. Use the writer and existing idempotent receipt path. | 400 for invalid kinds, operands, duplicates, invalid `previewWidth`, empty patch, or forbidden fields including filter, group, pinned and name; 404 for unknown view; existing 409 receipt conflicts. No partial commit on rejection. Sort and displayed-property changes become visible with their reconciled projection. |
| `GET /v1/items/:id/preview?view=:viewId` | `200` with item ref, read marker, place/title, ordered pinned property/value/freshness entries, visible messages, asks, why, conversation and source links, and current #20 action context. | 404 for unknown or inaccessible view or item. An authorized lingering item can be previewed outside membership. Read and admit in one permitted scope. Do not fetch originals on this path. |
| `GET /v1/stream?views=…&after=…` | Extend SSE with typed built-in placements, row properties, counts, saved settings (including width), visible merge/split, and preview invalidations. | 404 for unknown view subscriptions. For the built-in client, stream active rows plus owned built-in directory/count changes and authorized item invalidations; withdrawals are subscription-independent. Preserve `caught-up`, `snapshot-required`, and heartbeat semantics. |

The writer logs identifiers and closed enums, not copies of text, counts, evidence, URLs, or settings values. Resolve payloads from currently authorized projections under the publication permit. Counts describe the admitted committed head, not stored row counts. Only publish safe anchor and transition refs; name a former absorbed ref only if proven previously publishable and not access-withdrawn. If a visibility change, skipped event, or replay gap makes placement ambiguous or unsafe, require a fresh snapshot rather than leaking an anchor or guessing an index. Preserve stream work and byte bounds.

Preview messages, asks, why, links, and changes to their access use item-scoped invalidations on the same stream, including for an authorized lingering item. Pin changes also invalidate the preview. Fetch through the SDK for `(session, view, ref)`; discard a response if the selection, view, or generation changed, or a newer invalidation or withdrawal superseded its read marker. Keep position comparisons in the SDK/cache controller, not components. Permitted routine updates can retain the prior value until replaced; access uncertainty or withdrawal purges it immediately.

#### Client reconciliation, selection, and actions

- Extend `apps/mac/src/live`'s staged and committed TanStack Query projections. Bootstrap from a snapshot, then subscribe after its marker. On disconnect, sleep, or a gap, hold back rows, counts, previews, item-bearing feedback and effects. Resume at the last acknowledged `caught-up`; after unsafe resume, invalidate unreconciled caches and install a replacement snapshot before revealing anything. Apply withdrawals immediately to staged and committed caches for **all** views, previews, lingering rows, menus, markers, and effects. Retain per-ref barriers through replay retries. Early withdrawals and heartbeats do not advance the checkpoint. Dispose of old callbacks on view or session switch. Never persist view cache to disk.
- Track confirmed `previewWidth` by view in the same cache. Use transient splitter state during an active drag and persist the completed intent by view id; coalesce a keyboard repeat into one save when it ends. Cancelled gestures, holdback, and switching away during an unfinished gesture do not save. A pending save for one view cannot resize another. Use committed settings for the final width; if another client edits it, the last committed setting wins. Don't interrupt an active local gesture with a remote update. On definite failure restore the latest confirmed preference and show an inline failure. New clients load the preference from the snapshot and connected clients receive it on the stream.
- Maintain selection locally by occurrence. A new view may start unselected; forward navigation from no selection selects the first option and backward navigation selects the last. A move preserves selection. On departure or accepted Done/Mute, scan forward from the old selected/acted slot through the prior order for the next surviving occurrence, skipping every occurrence of the same item, then backward, then clear selection and preview. An unselected row menu uses the acted row as its origin unless the user has since changed focus or selection. Apply this once per committed transition, not per frame. Don't steal focus from a newer interaction. Keep one selected `opened` row as a local display exception, excluded from counts. Remove it on selection change, view switch, or lost access; if it reenters while selected, use the real occurrence without duplicating it.
- Call #20's open action with current scope generation for Return, double-click, successful Open in source, or continuous selection in a visible current preview past the `openDwellThresholdMs` returned by `GET /v1/settings`. Don't hard-code a threshold, schedule dwell before settings arrive, or count time while hidden or reconnecting. Cancel on selection, view, or scope change and deduplicate within a selection. Replies and successful Done/Mute already record opens; don't send a duplicate. Undo never rolls back an open.
- Call `markItemDone`, `muteItem`, and `undoAttentionChoice` through the SDK with a fresh action identity per intent, current `scopeVersion` where required, and `via` where supported. Serialize duplicate submissions; reuse the same identity and request only to resolve an uncertain result. Settle using receipts plus current projection; a late receipt cannot overwrite newer stream state. The marker overlays the old display slot, not membership. If the item still matches, show the row at its current service position after the marker. On definite failure clear pending presentation and offer Retry only for a still-visible target and a safe request. `409 attention_scope_changed` refreshes the target before any newly confirmed intent.
- Keep a local stack of successful eligible choices, newest first, independent of marker timers. Marker buttons target their action; the keyboard and generic Undo command target the top. Compare against the active choice, not `muted · asked you` or `parts marked done or muted earlier`. Send the target action id and a separate undo request identity. On 404 retire the stale entry calmly. On `409 attention_undo_conflict` refresh and retire the invalid entry without blind retry. On success follow current membership; select a returning item in the same view only if the user hasn't moved on during the request. Otherwise preserve selection. Never resurrect a cached row to display an undo result.

### Security, privacy, and compliance

Enforce owner scope and current item visibility in the service, including counts, preview pins, links, references, anchors, transition metadata, and choice/reply evidence. Fail closed under the read/publication permit when support or order cannot be proved. Render source text as text or with existing sanitized renderers. Open only validated authorized source URLs through the native path. Do not put Slack payloads in materialized membership or logs, or tokens in cache keys. Use synthetic fixtures. No new external data processing or retention policy.

### Observability

Measure projection lag, input-to-event time, backlog depth, read budget failures, resume versus resnapshot outcomes, and action conflicts and retries. Log bounded reasons, operation names, and durations, not titles, messages, URLs, evidence or bearer values. Use existing service diagnostics to flag sustained backlog growth, repeated unsafe-read recovery, and live-bound regressions in healthy fixtures.

### Testing plan

Use colocated Vitest cases and the emitted-service integration harness. Exercise restart, idempotent seeding, rollback before commit, stale job fencing, sort changes, and withdrawal between writer commit and HTTP admission. Test the built-ins and an in-memory custom view through the same membership, order and diff path. Drive a manager DM through intake with models blocked; verify rollout checking and departure, Catch up reactions and edits, and both undo outcomes. Fake streams exercise interrupted replay with early withdrawal, replacement snapshots, off-view cache purge, late preview responses, synced width, and independent selection. Browser and component tests cover real menu and tooltip behavior, keyboard and focus, shared states, geometry, motion and accessibility. Use a synthetic two-row result for shared feedback placement and a real single-row intent for action wiring. Record unrun native checks in the implementation PR.

### Alternatives considered

Client-side filtering and sorting would fit the scratch list but duplicate Attention and visibility rules and let clients disagree. Fetching a full snapshot for every event would simplify diffs but lose meaningful move/merge/split behavior. Use the service projection and bounded replay, with a fresh snapshot for recovery. Store a proportional preview preference rather than client-local pixels so it follows the view without forcing the same geometry on different windows.

### Risks

- **Access changes outrun a job.** Fence at access mutation, prove every payload under the read permit, and recover if replay cannot be made safe.
- **Re-sorts and import bursts exceed a live budget.** Coalesce dirty refs without debounce, use indexed lookups, rebuild only affected views, and test under real stream limits. Never publish half a sort.
- **A click, live leave, and receipt race.** Deduplicate by action identity and committed transition, respect newer local interactions, and test repeated or out-of-order callbacks.
- **Visual feedback outlives authority.** Purge it with the row and preview; use content-free motion silhouettes only for ordinary transitions.

## Task list

Planning only. Complete the service story and its integration tests before landing the Mac stories.

- [ ] **Story: The service owns live views**
  - [ ] **Task: Define the catalog and save built-in views**
    - **Description**: Add `model.ts`, `catalog.ts`, the Views-owned SQLite migration, and idempotent startup seeding.
    - **Acceptance criteria**:
      - [ ] Test kind and operand validation; text cannot filter, sort, or group. Group and pinned exist in the model; `previewWidth` is optional and accepts only finite fractions strictly between 0 and 1.
      - [ ] Each owner has exactly three non-deletable built-ins with the specified defaults after restart. Saved settings survive; existing items are projected before counts are served as ready.
    - **Dependencies**: None; uses existing Properties and store contracts.
  - [ ] **Task: Evaluate membership and order**
    - **Description**: Implement `membership.ts` and `order.ts` over viewer-scoped owner reads.
    - **Acceptance criteria**:
      - [ ] Tests cover usable stale and pending values, positive and negative filters, all-of/any-of, suppression exceptions, reopen and breakthrough, oldest ask versus displayed ask, and every sort tie-break.
      - [ ] Tests cover never-opened watch, subsequent reactions and edits, open and choice suppression, and undo with and without new activity. Counts are distinct and visible; unread is a subset.
    - **Dependencies**: Task: Define the catalog and save built-in views.
  - [ ] **Task: Materialize live changes**
    - **Description**: Wire the high-priority writer job, atomic placement and count diffs, and replay through the conversation provider and publication permit.
    - **Acceptance criteria**:
      - [ ] Enter and move have safe anchors; leave has the opening reason only when appropriate. Projection and log commit or roll back together, including restart, repeat and superseded work tests.
      - [ ] A custom in-memory view uses the same evaluator and diff. Curtis's count stays two for a hidden merge, falls to one when visible, and a visible split produces a coherent dividing transition.
      - [ ] Access loss fences output immediately, including off-view refs and unsafe anchors. The change log holds no source content.
    - **Dependencies**: Task: Evaluate membership and order.
  - [ ] **Task: Expose view and preview contracts**
    - **Description**: Extend REST, SSE, OpenAPI and the SDK for directory, snapshot, settings and live preview reads.
    - **Acceptance criteria**:
      - [ ] Contract tests cover each operation, auth and 404 behavior, a rejected To do filter and reserved fields, malformed settings, and consistent snapshot counts and marker.
      - [ ] Valid width saves survive restart and appear in directory, snapshot, and a live settings change, without row or count events. Reject invalid width; an omitted width leaves the saved preference unchanged.
      - [ ] Preview tests cover pin order, visible messages, asks, why and links, off-membership authorized reads, live invalidation, and withdrawn support.
    - **Dependencies**: Task: Materialize live changes.
  - [ ] **Task: Verify the service pipeline**
    - **Description**: Exercise synthetic Slack intake through the emitted service, worker and SDK.
    - **Acceptance criteria**:
      - [ ] A manager DM emits a To do enter within the stated bound while the policy model job is blocked.
      - [ ] Fixtures assert checking before confirmed departure, Catch up activity and undo outcomes, authorized merge/split, and safe snapshot recovery after interrupted replay.
    - **Dependencies**: Task: Expose view and preview contracts.
- [ ] **Story: Browse and read a current view on Mac**
  - [ ] **Task: Reconcile cached views and previews**
    - **Description**: Adapt the view reducer, SDK controller and Query cache to directory, row, settings and preview events and withdrawal barriers.
    - **Acceptance criteria**:
      - [ ] Fake-stream tests cover resume, interrupted replay, required replacement snapshot, off-view and selected withdrawal, and an ignored late preview response. No stale rows, counts, previews, or effects render during holdback.
      - [ ] Two clients at the same marker see the same order and counts but do not share selection.
    - **Dependencies**: Task: Verify the service pipeline.
  - [ ] **Task: Compose the live shell and preview**
    - **Description**: Bind the shared toolbar, chips, list and preview to committed data. Add missing patterns to the library and design lab, with design-system notes.
    - **Acceptance criteria**:
      - [ ] Tests cover title counts, unread chip key caps, zero counts, single-line overflow, row slots and tag types, preview pins and actions, and shared empty/loading/error/down states.
      - [ ] Browser checks measure the 16px text and 8px fill edges, distinguish focus from selection, and verify the 72px preview label column and stacking at 680px and below.
    - **Dependencies**: Task: Reconcile cached views and previews.
  - [ ] **Task: Track selection, opens, and lingering rows**
    - **Description**: Implement occurrence navigation and #20's explicit-open and dwell lifecycle.
    - **Acceptance criteria**:
      - [ ] Tests cover reorder, next/previous/none fallback, duplicate-item skip, stable listbox focus, and J/K parity with arrow repeat, bounds and scroll.
      - [ ] Fake timers prove passing over the row never opens it, dwell uses service settings, and opening updates counts while only the selected Catch up row lingers. Withdrawal removes it immediately.
      - [ ] The rollout row remains selected while checking and advances only when it leaves.
    - **Dependencies**: Task: Compose the live shell and preview.
- [ ] **Story: Act and adjust the view without losing your place**
  - [ ] **Task: Wire actions and Undo feedback**
    - **Description**: Connect registry, preview and Radix menu commands to SDK intents and shared markers, toast, and retry states.
    - **Acceptance criteria**:
      - [ ] Done, Mute, Open in source and Undo have live bindings and matching hints in the sheet, preview and menu; rebinding takes effect immediately. Ask about this is absent without a handler.
      - [ ] Single-row action tests cover selection on stay or leave, marker placement and expiry, off-screen toast, failure restoration and Retry, and counts tied to membership rather than expiry. A component test sends the shared feedback renderer a synthetic result affecting two visible rows and asserts exactly one marker at the first affected slot; it does not invoke a bulk command.
      - [ ] Tests verify an active-choice Undo stack, top-marker hint, calm 404, refresh on both 409 paths, safe identity handling, and the two Catch up undo outcomes.
    - **Dependencies**: Task: Track selection, opens, and lingering rows.
  - [ ] **Task: Build the view settings menu**
    - **Description**: Add registered `viewSettings` and Properties, pins, Sort, and read-only Filter panels using the shared overlay.
    - **Acceptance criteria**:
      - [ ] Test 360px overlay, back navigation, built-in label and disabled Delete, read-only filters, keyboard reorder, and absence of unsupported settings.
      - [ ] Valid saves update the live projection; failures preserve confirmed values and show recovery. Rebinding `.` updates the button hint and sheet without restart.
    - **Dependencies**: Task: Compose the live shell and preview.
  - [ ] **Task: Save and sync the splitter preference**
    - **Description**: Connect a completed resize or reset to `PATCH` for that view, with local drag feedback and committed settings as the durable value.
    - **Acceptance criteria**:
      - [ ] Resizing Catch up leaves To do unchanged. A second client receives the new share via live settings and uses its own pane bounds; a new session reads it from the snapshot. Reset restores 44%.
      - [ ] Tests cover pointer and keyboard completion, cancelled gestures, failed save, and switching views with a pending response. Stacking, hiding, clamping and window resizing never overwrite the share.
    - **Dependencies**: Task: Compose the live shell and preview.
  - [ ] **Task: Apply shared live row motion**
    - **Description**: Use shared effects and transition metadata for arrival, departure, move, merge, split, and marker cleanup.
    - **Acceptance criteria**:
      - [ ] Component tests cover all four styles, speed, forced Calm, and cancellation on view switch or holdback. Withdrawal removes the row and its effect without animation.
    - **Dependencies**: Task: Wire actions and Undo feedback.
  - [ ] **Task: Verify the design and document the code map**
    - **Description**: Run the shared UI verification suite and record the new Views service and Mac modules in `context-agent`.
    - **Acceptance criteria**:
      - [ ] Style lint passes without new exceptions. Synthetic design lab specimens pass in both themes and densities; check the shell at 1280, 900, 680 and 360px. Automated accessibility checks pass with the context menu and a tooltip open; text/control pairs meet WCAG AA in both themes.
      - [ ] The implementation PR names each native check not run: menu behavior, actual WebView key delivery and packaged-app verification.
      - [ ] `context-agent/wiki/code-map.md` maps model, catalog, membership, order, live projection, client list, preview, selection, and motion. Update the related live-stream, storage and design-system notes for changed contracts.
    - **Dependencies**: Task: Build the view settings menu; Task: Save and sync the splitter preference; Task: Apply shared live row motion.
