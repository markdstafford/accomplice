---
created: 2026-12-01
last_updated: 2026-12-01
status: complete
issue: 13
specced_by: autocatalyst
---
# Form conversations from Slack structure

## What

Accomplice groups Slack messages as it receives them. A channel thread stays together, top-level channel messages form runs between pauses, and direct messages form segments. Every stored message belongs to exactly one shared conversation. These first groups follow Slack structure, not a judgment about what people are trying to accomplish.

Each conversation has an address that follows its messages when groups change. A viewer sees only the messages, grouping, links, explanations, and properties their current Slack access supports. If a saved address leads to more than one visible row, Accomplice returns the visible destinations rather than picking one.

## Why

People need a new reply to reach the right conversation while it is still useful. They also need a saved link to keep working after backfill or regrouping. Neither should depend on whether Slack delivered the root or the reply first, or on whether someone opened the conversation just before it changed.

A private message can explain why two public discussions belong together. Showing that grouping to someone who cannot read the private message gives away information even if the text is hidden. Accomplice applies access to the grouping itself, not just to the messages it returns.

## Personas

- **Priya: product manager** — Saves links to decisions and needs them to follow the messages she meant to revisit.
- **Curtis: customer support lead** — Follows engineering discussions without necessarily having access to the private context that connects them.
- **Enzo: engineering manager** — Follows threads about the same work item without treating every reference to that item as a citation of his threads.

## Narratives

### Priya reopens a saved conversation

Priya saves the address of a rollout discussion. More replies arrive while she is away, and the discussion joins an older one. When the two separate again, her saved address follows the rollout messages, including the replies that arrived before the merge. If those messages are now in two rows, Priya gets the visible choices. A private row she cannot read does not appear as a disabled choice.

In another channel, rollout and hiring come up without a pause. They start in one run. The split operation can separate the hiring messages without changing the identity of the rollout row. This release does not decide to make that split or add a control to request it.

### Curtis gains and loses the private bridge

Curtis can read two public threads but not the private post that connects them. He can open each thread at its own address. When he gains access to the private post, he sees one conversation and can capture a scope covering the messages he sees in that row.

When Curtis loses access again, the two public rows return without the private messages or an explanation of the merge. The captured scope still matches both public rows. In a separate digest, Curtis cites a Linear issue that two of Enzo's threads discuss. The issue reference remains in the digest, but neither thread gets a “mentioned in” link.

## User stories

**Priya reopens a saved conversation**

- Priya can read a live reply with its thread even while earlier Slack history is loading.
- Priya can follow a saved address after a conversation merges and separates, even if she has not reopened it since new messages arrived.
- Priya can see all visible destinations when the saved messages land in several rows.
- Priya can rely on an edit or deletion not to move a message to another conversation.

**Curtis gains and loses the private bridge**

- Curtis can open two public threads separately when he cannot see their joining evidence.
- Curtis can see one row when the joining evidence becomes visible, then two when access is withdrawn.
- Curtis can capture the exact set of messages visible when he acts and find the current rows that intersect that set later.
- Curtis can read counts, participants, activity dates, links, and explanations that use only permitted inputs.
- Enzo can tell a direct citation of his thread from a digest that only cites the same work item.

## Goals

- Commit one shared membership and its change-log entry with every newly stored Slack message. Read a live reply at its conversation address within one second of its storage commit in the synthetic service test.
- Produce identical unit and conversation membership partitions from shuffled and repeated deliveries of the same accepted source state, independent of allocated IDs.
- Record exactly which messages moved and why for each merge, split, and structural revision. Resolve saved addresses using the cohort at retirement, even if viewer recomputation missed intervening updates.
- Demonstrate that granting and revoking access changes rows, properties, links, explanations, and action scopes without exposing hidden grouping or material.
- Return an authorized row with its visible messages, five rule properties, and supported links through the versioned service contract.

## Non-goals

- Candidates, guards, model judgments, checks for separate outcomes within a unit, automatic reconsideration of shared grouping after evidence changes, and automatic production of related or mentioned-in links (#14).
- Generated title, summary, state, mover, outcome, or progress (#15), and outcome status, lifecycle, or fidelity (#16).
- Attention's interpretation of a captured scope (#20), client view changes or merge animation (#21), and user-facing merge, split, or move controls.
- Formation from non-Slack sources. An external work-item reference does not import that item or form a conversation.

## Design spec

This feature is service-only. It adds no client components or controls. Opening an address yields a row, a list of visible destinations if the saved messages have separated, or not found. One visible destination is a normal row result, with no hint of hidden destinations or a hidden merge. An action consumer must use a single resolved row; it must not silently choose from a list. Presentation and action controls are outside this feature.

## Tech spec

### Introduction and overview

Implement step 1 of [conversation formation](../concepts/conversations.md#how-conversations-form) and its identity, history, links, and viewer contracts. Apply [source ordering and references](../concepts/sources.md), the [property permission rule](../concepts/properties.md#scope), and [participant visibility](../concepts/participants.md). Follow [ADR-002](../adrs/adr-002-monorepo-tooling.md) for imports, [ADR-004](../adrs/adr-004-persistence.md) for storage and provenance, [ADR-005](../adrs/adr-005-api-and-live-updates.md) for the service contract, and [ADR-009](../adrs/adr-009-background-work.md) for durable follow-up.

Use the existing configuration records (#2), [change log and jobs](feature-change-log-durable-jobs-worker.md) (#3), [typed contract](feature-typed-contract-sdk-live-view-stream.md) (#4), [Properties](feature-properties-core.md) (#6), [Slack history](feature-slack-history-backfill.md) (#9), [Slack live and access recovery](feature-slack-live-intake-and-gap-recovery.md) (#10), and [Participants](feature-participants.md) (#11). This feature supplies the foundation for #14–#18 and the scopes for #20. It does not introduce another grouping engine or delivery pipeline.

A **unit** is a provisional group determined by Slack structure. A **conversation** owns shared message membership; it may include part of a unit, a whole unit, or messages from several units. A **row** is one currently visible group for a viewer. An **address** is an opaque row locator, not a database key or an access grant. An address's **cohort** is the set of message IDs in the row immediately before the address stopped naming a current row. **Supporting material** is a reference to the source record or versioned fact that justifies a result.

### System design and architecture

```mermaid
flowchart LR
    Slack[Slack history and live intake] --> Records[CommonRecords in the service writer]
    Records --> Units[Conversations: units and identity]
    Records --> Links[Conversations: link validation]
    Config[Configuration records] --> Units
    Units --> Store[(SQLite: shared membership and history)]
    Links --> Store
    Store --> View[Viewer replay and address resolution]
    Access[Source access and visible participant joins] --> View
    View --> Properties[Properties: values and supporting material]
    View --> HTTP[Fastify and Zod]
    Properties --> HTTP
    Store --> Events[Committed change log and durable jobs]
    Properties --> Events
```

`packages/conversations/src/` owns `units/`, `identity/`, `visibility/`, `links/`, `schema/`, and `tuning.ts`. The service composes it in `database-worker.ts` with CommonRecords, Properties, Jobs, and the configuration store. Use `CommonRecords.onProjectionChange` for synchronous work on accepted records. An `onChange` job alone cannot guarantee same-transaction placement. Use service composition ports for access and participant reads as needed to respect directional imports. No connector imports Conversations, and Conversations does not import its downstream consumers.

```mermaid
sequenceDiagram
    participant S as Slack intake
    participant W as Service writer
    participant C as Conversations
    participant D as SQLite
    participant A as GET conversation
    S->>W: Apply accepted reply
    W->>D: Begin and store common record
    W->>C: Project accepted record in the same transaction
    C->>D: Write membership, history, invalidation, log and jobs
    W->>D: Commit before intake acknowledgement
    A->>C: Resolve address for authenticated viewer
    C->>D: Check current access and committed projection generation
    C-->>A: Authorized row, choices, or not found
```

### Detailed design

#### Storage and transaction boundaries

Add Drizzle tables under `schema/` and register them with the store's migration discovery. Use opaque text IDs, integer operation times and sequences, and existing Properties material reference and version formats. Keep original Slack timestamps in their exact CommonRecords representation; do not compare them as floating-point numbers.

| Shared table | Fields and constraints |
| --- | --- |
| `conversation_units` | Primary key `id`; source/place key, unit kind, structural key and ordered message bounds. Index place and time. Unique thread key within source/place, based on root source identity even before the root is stored. |
| `conversations` | Primary key `id`; immutable creation order and time; active or retired state and references to creation/retirement history. Never reuse a retired ID. |
| `conversation_membership` | Primary key `message_id` referencing the common message; required `unit_id` and `conversation_id` foreign keys. Index both parent keys and ordered lookups. The primary key prevents double membership; the source write and seed enforce completeness. |
| `conversation_history` and `conversation_history_members` | Operation ID, ordered sequence, time, kind, reason, affected identities, support refs and optional judgment ref. Child records capture before/after membership, including initial placement and every addition or move. Record the full affected membership at identity transitions, including unchanged members needed for replay. Index by lineage and message. |
| `conversation_merge_edges` and `conversation_merge_edge_support` | Edge ID, creating operation, two distinct endpoint parts anchored to messages at join time, closing or superseding operation, and grouped versioned support refs. Index endpoints and proof. An endpoint is not a reference to whatever a retired ID now resolves to. |
| `conversation_links` and `conversation_link_evidence` | Link ID, kind (`related` or `mentioned_in`), distinct message anchors, creation history ref, and supporting refs, versions and citation identity where applicable. Uniqueness by kind and canonical unordered or directed anchor pair, respectively. Index reverse anchors and proof; record retirement in history. |

Keep shared tables separate from viewer state. Key cached rows, message-to-row indexes, and dirty generations by viewer and affected lineage. In separate internal state, keep an ordered replay checkpoint and an address registry keyed by viewer and address. Registry retirements store the operation position and immutable cohort in child rows. Preserve the registry across cache resets. Keep historical replay inputs as identifiers, access transitions, and structural or proof facts, not as copies of source text or model output.

A source write, structural revision, merge, split, or link mutation commits affected state, history, replay inputs, invalidation, `recordChange`, and required jobs together. Failure rolls back all of them. Register internal kinds `conversation.membership.changed`, `conversation.merged`, `conversation.split`, `conversation.link.changed`, and `conversation.visibility.changed`. Use existing `property.changed` events for property changes. Consumers read committed log positions and identifier-only events; do not publish raw shared entries to clients. No-op replays emit no duplicate changes or jobs.

Ship an additive migration and resumable seed for existing Slack records. Install the synchronous hook before intake. Seed indexed source/place neighborhoods with a durable checkpoint, hydrating any unseeded neighborhood a live write touches before placing that message. Skip already placed records without overwriting newer work. Return temporary unavailability for conversation reads while the local seed is incomplete, not a definitive missing result. This seed is distinct from ongoing Slack backfill and does not change general service readiness.

#### Structural placement

1. Read accepted Slack common records; membership activities do not enter the message path. Partition by source and place. A channel reply, including a broadcast, belongs to the unit keyed by its root. Attach a late root without adding a placeholder message. Exclude roots with stored replies from the channel run even if Slack later removes thread metadata.
2. In public and private channels, order remaining top-level messages by original timestamp then source identity. Start a new run when an adjacent gap is **greater than** the configured gap. In DMs and group DMs, apply the segment gap across all messages, including replies. A reply's parent does not bridge a DM gap. Equality stays in the same unit. If the place type is unknown, place the message in an isolated provisional unit until the place record classifies it.
3. A backfilled bridge joins runs. A run message that gains its first reply moves to a new thread unit with its replies; extracting it can also split the run. Recompute the affected neighborhood up to unchanged gap boundaries and record all moves with reason `structural`. The new thread unit is distinct even if its conversation retains an existing identity. Without an explicit split or evidence merge, unit cohesion alone determines the shared conversation partition.
4. Keep membership through edits and deletions. Use accepted source state for content and the retained structural fields for placement. Place a tombstone that arrives first using its available structural fields; an older original cannot revive it. When Sources permits recovery from an inferred deletion, update the same message identity. Deleted roots and replies still anchor shared units.
5. Keep structural cohesion separate from evidence edges and explicit split boundaries. Reflow changes structural cohesion without undoing an explicit split or discarding unrelated merge edges. In an explicitly split unit, a new channel reply follows the root's part, or the earliest stored reply's part if the root is absent. Other new messages follow the closest eligible member of the unit if the split bars joining the parts; ties go to the earlier source key. Only an explicit merge may intentionally reunite those parts.

Put both gaps in `tuning.ts`. Register `conversations.runGapMs` and `conversations.dmSegmentGapMs` through the configuration records: positive safe-integer milliseconds, defaulting to 45 minutes and 4 hours. A change records a new tuning revision and durably schedules reflow. A neighborhood uses one effective revision for placement and reads. A live write adopts the latest revision for the touched neighborhood before commit; obsolete deferred work must not overwrite it.

For the same final accepted source state and tuning with no explicit merge or split, convergence means equality of **both** partitions: source message identities grouped by unit kind and root where applicable, and source message identities grouped by shared conversation. Ignore allocated IDs and audit order when comparing different delivery histories. Within one history, retries and restarts preserve allocated identities and addresses.

#### Identity and evidence

Expose trusted package operations `merge(conversationIds, evidence, judgment?)` and `split(conversationId, messageIds, evidence, judgment?)` over the same transaction-aware writer as structural revisions. Require distinct active merge inputs, nonempty admitted support, and, for split, a nonempty proper subset entirely within the active conversation. Reject stale or invalid inputs without effects. These operations are not public HTTP actions. Record the reason, time, evidence, optional judgment, and exact moves; use `structural` for placement-driven revisions.

- **Merge:** Rank inputs by earliest original message timestamp, then immutable creation order, then identity. The winner continues; record the others as `merged_into`. Keep the before-state of each retiring identity in history, not just the survivor's combined membership.
- **Split:** The part containing the original earliest message keeps its identity. Break ties between messages by source identity. Give each other part a new ID and record `split_from`. Apply the same rules to structural revisions with several parts. For a revision that both splits and joins, divide first and then rank parts for the join. An older message arriving into one group does not by itself rename that group.
- **Edges:** Record pairwise joins with endpoint message anchors and the proof supplied for each join. For a multi-part merge, the supplied edges must connect the requested parts. All refs in a proof bundle must be admitted; independent bundles are alternatives. Keep redundant edges so #14 can later remove one without separating parts independently connected by another. A split closes crossing edges and preserves internal edges. If an endpoint straddles the cut, retain an internal edge only where its surviving anchors and proof support both endpoints on that side. Tests use explicit split to exercise separation; do not implement automatic shared unmerge here.

#### Viewer projection and address retirement

Replay affected lineages in operation order for the supplied viewer. The **current projection** uses current readable structural inputs and current readable proof, not the viewer's historical grants. Do not use a hidden message as a structural bridge. Apply a join only between admitted endpoint parts with at least one wholly readable proof bundle. Interpret edge openings and closings in operation order. Apply a split separately to each intersecting row: it can divide that row but not join two rows. If only one side is visible, keep the existing projected identity. Apply continuation rules to visible members, not a hidden earlier member, and omit empty rows.

Derive opaque address tokens from immutable projected lineage: the birth operation and a visible branch anchor, with stable tie-breaking. An unapplied private join or a split with no visible effect does not rename a row. Do not expose a shared ID as an alternative address.

The **address registry** uses a separate, ordered historical replay for retirement bookkeeping; it does not authorize a response. In the producer transaction, keep the ordered inputs needed to replay membership, structural/tuning revisions, edges and the viewer's access and proof eligibility at each operation. Record the baseline at seed and later changes as deltas, including explicit access transitions and the gate deadlines needed to evaluate historical operations. No historical content is required. The history, not the row cache, is authoritative:

1. Process each committed transition that can retire a projected address, in order. Compare its before and after projections using the input and access state at those positions. On an access transition, use the last authorized **before-state** for the retiring row. On a grouping operation, use access immediately before that operation, including any earlier committed changes. A read-time freshness hold can suppress publication but does not itself retire an address without a recorded transition.
2. If a token stops naming a row, freeze every readable message ID in that row immediately before that transition. This includes earlier additions even if no read or background recompute observed them; it excludes messages not readable at retirement. Record the transition position with the cohort. A token that becomes current again takes exact-row precedence; if it retires again, use the latest retirement for future alias lookups. Only replay-derived rows for the viewer can produce a registry entry.
3. Materialize retirements synchronously or by ordered catch-up from a durable checkpoint. Coalesce work scheduling, not replay transitions. Commit registry updates and checkpoint advancement together; retries must reproduce the same cohort. A lookup cannot return a definitive result from a registry behind the relevant lineage; catch up first or return temporary unavailability. Never freeze a cohort from cached rows or infer it from a successor. Retain the replay inputs needed for unprocessed positions and completed retirements across restart and cache rebuild.

`resolveAddress(address, viewer)` checks for a current exact row first. Otherwise it intersects the latest frozen cohort for that viewer with **current** readable membership and returns the distinct current rows containing those messages. Later access loss can remove matches; later access gain cannot add IDs that were absent at retirement. Do not use `merged_into` as a redirect chain or choose one result silently. Return `not_found` for zero matches, `row` for one, and `choices` for more than one. Responses do not reveal hidden rows, counts, or why a shared merge occurred.

`scopeOf(address, viewer)` captures the resolved projected identity and the immutable set of IDs visible when acting. If resolution does not identify exactly one row, the caller must select a row or stop. `rowsWithin(scope, viewer)` returns current visible rows intersecting the captured IDs without widening the set after merges or access gains. These action-time sets are separate from retirement cohorts. Conversations does not store or interpret attention actions.

Cache current rows per viewer and lineage. Index dependencies by source/place, member, proof, and participant inputs. Invalidate in the owner transaction on membership, evidence, or access changes, including Slack source holds and place-access changes. Check time-based source freshness at read time too. Recompute affected slices and coalesce current-row refreshes; only publish a matching revision. If the row, properties, or address registry is stale, use current permitted inputs and catch up or fail closed. Return a merge explanation only for a join applied in the current projection with readable proof; omit hidden proof, judgment, endpoints, and moved-message IDs.

An explicit deletion leaves a structural tombstone. A viewer allowed to read its structural metadata may see its ID and original time with `deleted: true` and null text, but not its old author, links, or content evidence. An inferred absence or source hold does not authorize a tombstone. Unavailable content cannot support a displayed merge or link. Suppressing unavailable proof for a viewer does not alter shared grouping.

#### Links

Store `related` once per unordered message anchor pair and show it on both endpoint rows. Store `mentioned_in` from a hub's citing message to a specifically cited message; the cited row shows the back-reference, and the hub retains its original citation. `same` is a merge, not a link. Do not create conversation links automatically from references.

Validate a supplied `mentioned_in` link against a current direct citation of the target message in CommonRecords. A work-item reference by itself remains a work-item reference; it does not attach to conversations that discuss that item. Do not fetch an inaccessible target to admit a link. At read time map the two anchors to current rows, suppress self-links, deduplicate equivalent row links, and require readable endpoints and qualifying evidence. Links follow their anchors through merges and splits.

On an accepted edit or deletion, revalidate affected support through the reverse index in the source transaction. An unrelated edit may update a proof version without removing its claim. Remove invalid support; when the last qualifying bundle disappears, retire the link and record why in history within that transaction. Access loss suppresses the link for the viewer rather than deleting shared support. This maintenance does not produce new links or reconsider shared merges.

#### Properties and API

Register five shared, non-correctable rule properties in `@accomplice/properties`. Use a viewer-scoped projection item key to isolate values with different readable inputs; the values are still shared in meaning, not personal choices. Publish through the owner rule projection with rule ID/version and current support. Include the visible membership collection and relevant source, participant-join, and reference-target material in provenance. Recompute or withdraw values when those inputs change, including join changes that do not move messages.

| Property key | Kind | Rule |
| --- | --- | --- |
| `places` | multiple reference | Distinct permitted places of the visible messages. |
| `participants` | multiple reference | Distinct authorized participant view IDs for visible authors using #11's visible joins and participant kinds. Skip unresolved authors; never return shared participant IDs. |
| `startedAt` | date | Earliest original time in the visible messages, including visible structural tombstones. |
| `lastActivityAt` | date | Latest visible original or current edit time. For a tombstone use only original time. Do not infer reaction, membership, or work-item activity here. |
| `messageCount` | number | Number of distinct visible message IDs, including visible tombstones. |

Use Properties' empty state when there are no supported references. Do not ship stale values based on withdrawn inputs.

Add strict Zod schemas in `packages/contract` and `GET /v1/conversations/:address` in `apps/service`. Accept a bounded URL-safe opaque token and no viewer parameter. Use the authenticated installation viewer, a committed permission snapshot, and the existing publication-permit pattern to recheck authorization and revision at response admission. Set `Cache-Control: no-store`.

- **200 `row`:** `{ kind: 'row', row }`. Include `address`, typed `properties` with authorized provenance, ordered `visibleMessageIds`, `messages` in the same order, `links`, and any authorized `mergeExplanations`. Messages carry ID, source time, deletion flag, and authorized text or null, not the raw common record. Links carry kind, the other visible row address, and readable support.
- **200 `choices`:** `{ kind: 'choices', choices }` with at least two visible summaries (`address`, `startedAt`, `lastActivityAt`, `messageCount`). Sort by visible start time and address; do not truncate destinations or redirect.
- **404 `not_found`:** Same contract result for an unknown or inaccessible valid token. Use **400** for malformed path parameters, **401** through the bearer guard, **503** for temporary storage or projection unavailability, and the existing sanitized **500** path for unexpected failures.

### Security, privacy, and compliance

Apply current access and freshness to every response, including action scopes, retired-address lookups, evidence, and properties. Historical grants and registry cohorts are private lookup inputs, never permission to disclose an ID. Keep raw history, access replay inputs, and internal events private. Validate inputs and use parameterized queries. Responses and errors must not expose hidden rows through IDs, explanations, counts, or redirect metadata. Follow existing store retention and withdrawal rules; this feature does not promise forensic erasure from database backups or WAL.

### Observability

Track source-commit-to-readable latency, projection latency, seed and retirement-replay backlog age, and writer failures. Use the existing service logger for fixed operation/error codes and counts. Do not log Slack content, evidence, saved addresses, private place names, or tokens. Surface repeated failures or a stuck checkpoint through existing job and service health diagnostics; add no client settings surface.

### Testing plan

- **Structure and convergence:** Cover exact gap equality, direct and group DMs, root-after-reply, broadcasts, membership activities, backfilled bridges, first-reply extraction, stale originals after edits/deletions, and explicit split boundaries after intake. In Vitest, use a test-local seeded pseudo-random generator and Fisher–Yates shuffle to generate delivery orders with duplicates, without adding a dependency. Include fixed root-first, reply-first, and bridge-last cases. Report the seed on failure. Compare both canonical unit and shared conversation partitions by source message identity, ignoring allocated IDs. Assert every eligible message is present once and no-op retries add no history.
- **Identity and visibility:** Test tie-breaks, exact moves, rollback, alternate proof paths, projected identities without hidden winners, warm-cache and cold-replay parity, access loss and regain, and scope intersection. Test choices with all, one, and no destinations visible.
- **Deferred retirement regression:** Save B with `b1`, pause all viewer recomputation, add `b2` to B, and commit the merge into A. With no intervening projection refresh, split `b2` into a new row while `b1` remains with A. Catch up once, then assert saved B returns both destinations and the frozen cohort is exactly `{b1, b2}`, not `{b1}` or A's full membership. Repeat after restart. Also test a member unreadable at retirement: a later grant must not add it to B's cohort, and a later revocation must suppress an originally admitted destination.
- **Links and properties:** Test related symmetry, mentioned-in direction, anchor movement, hidden targets and proof, Curtis's Linear-only digest citing neither of Enzo's threads, unrelated edits retaining support, and citation edits or deletions retiring the last support atomically. Assert a mixed public/private row exposes only permitted contributions to count, participants, dates, and explanations.
- **Service integration:** Boot the emitted service with synthetic records for two public channels, a private channel, and DMs with threads, edits, and a deletion. Exercise merge and split with the writer test harness, not an HTTP mutation. Verify Priya's saved B follows the separated row after the sole bridge is removed by explicit split; verify the hidden destination case, Curtis's private bridge and saved scope, and the rollout/hiring split. Observe the durable source commit during overlapping backfill, assert membership and log are present in that commit, and read the live reply through HTTP within one second. Inject a pre-commit failure and assert no partial source write, history, job, or event. Test seed and restart with the sole service writer. Follow [testing standards](../../context-agent/standards/testing.md) and never use `data/`.

### Alternatives considered

- **Place messages in an after-commit job.** This simplifies intake but permits stored messages with no conversation and makes replies wait for the worker. Place synchronously and defer larger follow-up work.
- **Filter shared rows and follow shared redirects.** This is cheap to read but exposes hidden joins through row shape, addresses, and properties. Replay admitted grouping instead.
- **Freeze the most recent cached row or the last row the viewer opened.** Both miss messages that arrived before retirement without a refresh or read. Use ordered history for cohorts and current access for destinations.

### Risks

- **A large reflow can block the single writer.** Use indexed neighborhoods, bounded seed and tuning passes, and coalesced invalidation. Exercise live intake under synthetic backfill; do not defer placement to meet the benchmark.
- **A stale cache can expose a hidden merge.** Compare warm reads with cold replay, test revocation between computation and publication, and reject stale publication.
- **Coalescing or restart can skip a retirement.** Keep producer history and access deltas durable, checkpoint ordered retirement processing atomically, and test recovery with jobs paused. Check independent proof paths so following a retirement never relies on a shared redirect.

## Task list

Land shared structural placement and identity first. Add viewer replay, links, properties, and HTTP in the second slice. This is planning output only.

- [ ] **Story: Store Slack conversations with stable shared identity**
  - [ ] **Task: Register conversation storage and gap tuning**
    - **Description**: Add shared Drizzle tables and indexes, migration registration, event kinds, and typed gap defaults.
    - **Acceptance criteria**:
      - [ ] Migration preserves existing common records and rejects double membership for one message.
      - [ ] Gap configuration validates positive safe integers and defaults to 45 minutes and 4 hours.
      - [ ] Shared tables contain no viewer preferences or action state.
    - **Dependencies**: Configuration records (#2) and change log/jobs (#3).
  - [ ] **Task: Implement structural partitioning**
    - **Description**: Partition accepted records by place, thread root, and exact adjacent gaps, apart from conversation ID allocation.
    - **Acceptance criteria**:
      - [ ] Broadcasts stay in channel threads, membership activities form no units, and replies count as messages in DM segment gap calculations.
      - [ ] Unit tests cover equality, late roots and places, bridge arrival, first-reply extraction, and edits and tombstones.
    - **Dependencies**: Task: Register conversation storage and gap tuning; Slack common records (#9).
  - [ ] **Task: Implement transactional identity operations**
    - **Description**: Add merge and split validation, continuation rules, before/after history, and pairwise proof storage. Reuse the rules for structural revisions.
    - **Acceptance criteria**:
      - [ ] Merge keeps the earliest conversation with deterministic ties; split keeps the earliest-member part and creates new IDs for the others.
      - [ ] Rollout/hiring split records exact moves; invalid inputs and forced failures leave no partial history, state, jobs, or log entries.
      - [ ] Independent proof paths remain separately recorded and endpoint anchors do not expand to the survivor's full membership.
    - **Dependencies**: Task: Register conversation storage and gap tuning.
  - [ ] **Task: Wire source placement and resumable reflow**
    - **Description**: Compose the package with the source writer hook, boot seed, and tuning jobs. Update touched neighborhoods in the source transaction.
    - **Acceptance criteria**:
      - [ ] A reply stored before its root has one membership and a change entry at commit. Structural revisions record reason `structural` and preserve prior explicit split boundaries.
      - [ ] No-op deliveries add no redundant moves; injected failure rolls back source mutation and placement together.
      - [ ] Restart resumes a partial seed and tuning edits reflow affected places without stranding live messages.
    - **Dependencies**: Task: Implement structural partitioning; Task: Implement transactional identity operations.
  - [ ] **Task: Verify convergence through the writer**
    - **Description**: Exercise equivalent intake streams with a test-local seeded generator, Fisher–Yates shuffles, fixed edge orders, and duplicate deliveries.
    - **Acceptance criteria**:
      - [ ] Tests report the failing seed and require no new property-testing dependency.
      - [ ] Each run has exactly one membership per stored message. Both the canonical unit partition and the canonical shared conversation partition match across runs, ignoring allocated IDs.
    - **Dependencies**: Task: Wire source placement and resumable reflow.
- [ ] **Story: Resolve saved addresses using current viewer access**
  - [ ] **Task: Replay permitted grouping and invalidate viewer caches**
    - **Description**: Project affected lineages from readable structure and proof. Fence cached rows and explanations with current access and input revisions, and persist ordered replay inputs in the writer.
    - **Acceptance criteria**:
      - [ ] Two public threads joined by a private bridge appear separately without access, combine on grant, and separate on revocation with their prior addresses.
      - [ ] Hidden joins and IDs do not appear in explanations after invalidation, a source hold, or a revocation. An independent visible path can still connect parts.
      - [ ] Replay can reconstruct membership and readability before and after each relevant transition without storing historical Slack text or consulting a stale row cache.
    - **Dependencies**: Task: Wire source placement and resumable reflow; Slack access and recovery (#9, #10).
  - [ ] **Task: Record deterministic address retirement cohorts**
    - **Description**: Derive cohorts from the retirement before-state and persist each result with an ordered replay checkpoint that survives cache reset and restart.
    - **Acceptance criteria**:
      - [ ] If B gains `b2` and merges before any deferred recompute, its retirement cohort contains `b1` and `b2`, not just the cached `b1` or the successor's full membership.
      - [ ] Catch-up after restart gives the same cohort and cannot skip a retirement. A member unreadable at retirement does not enter the cohort on a later grant.
    - **Dependencies**: Task: Replay permitted grouping and invalidate viewer caches.
  - [ ] **Task: Resolve current and historical addresses and action scopes**
    - **Description**: Resolve active addresses exactly, intersect retired cohorts with current membership, and expose `scopeOf` and `rowsWithin`.
    - **Acceptance criteria**:
      - [ ] Saved B opens the new separated row after a split; where the deferred-retirement fixture sends `b1` and `b2` to different rows, it resolves to both.
      - [ ] Hiding one destination returns only the other. Hiding both is indistinguishable from an unknown address. A lagging registry cannot give a definitive stale result.
      - [ ] A scope captured on Curtis's combined row returns both public rows after revocation without widening the captured ID set.
    - **Dependencies**: Task: Record deterministic address retirement cohorts.
- [ ] **Story: Describe and connect visible rows**
  - [ ] **Task: Store and maintain evidence-backed links**
    - **Description**: Validate supplied evidence, resolve message anchors into viewer rows, and revalidate proof during source edits and deletions.
    - **Acceptance criteria**:
      - [ ] Related is symmetric, mentioned-in shows only the cited row's back-reference, and `same` is rejected as a link.
      - [ ] Curtis's work-item-only citation attaches to neither of Enzo's threads. Hidden targets or unreadable proof produce no link.
      - [ ] Links follow moved anchors; an unrelated edit retains the link; removing its last support retires it with a reason in the source transaction.
    - **Dependencies**: Task: Replay permitted grouping and invalidate viewer caches.
  - [ ] **Task: Publish visible conversation properties**
    - **Description**: Register and publish the five shared rule properties with readable source and participant inputs and Properties provenance.
    - **Acceptance criteria**:
      - [ ] A mixed public/private row's visible properties use only permitted inputs, including after participant-join withdrawal.
      - [ ] Empty references, visible tombstones, edits, and withdrawals follow the property rules. Each effective change uses `property.changed`.
    - **Dependencies**: Task: Replay permitted grouping and invalidate viewer caches; Properties (#6) and Participants (#11).
- [ ] **Story: Serve and verify conversation reads**
  - [ ] **Task: Add the typed conversation read endpoint**
    - **Description**: Add the strict response variants and authenticated Fastify route; publish only the current viewer's admitted snapshot.
    - **Acceptance criteria**:
      - [ ] HTTP returns the specified row, choices, and not-found responses and handles malformed tokens, authorization failures, and unavailable projections.
      - [ ] Revocation before admission blocks stale rows, properties, and evidence. Earlier released routes still pass contract tests.
    - **Dependencies**: Task: Resolve current and historical addresses and action scopes; Task: Store and maintain evidence-backed links; Task: Publish visible conversation properties; typed contract (#4).
  - [ ] **Task: Prove live placement and saved-address walkthroughs**
    - **Description**: Drive the emitted service with synthetic Slack input, writer-only merges and splits, access changes, and HTTP reads.
    - **Acceptance criteria**:
      - [ ] The live reply and its membership and log entry commit together; the reply is readable through HTTP within one second while synthetic backfill overlaps.
      - [ ] Saved B, an inaccessible destination, Curtis's grant and revoke, visible-only properties, and the rollout/hiring split pass using no real workspace data.
    - **Dependencies**: Task: Add the typed conversation read endpoint; Task: Verify convergence through the writer.
  - [ ] **Task: Record the identity decision and package contracts**
    - **Description**: Update agent decision and wiki docs with identity rules, package and event ownership, property definitions, and the storage and API contracts.
    - **Acceptance criteria**:
      - [ ] `context-agent/decisions/conversation-identity.md` records identity continuation in the repository decision format.
      - [ ] `context-agent/wiki/code-map.md` names modules and events, and `context-agent/wiki/property-schema.md` records name, kind, origin, and scope for all five properties. Storage and API notes distinguish shared state, viewer caches, and durable retirements.
    - **Dependencies**: Task: Implement transactional identity operations; Task: Add the typed conversation read endpoint.
