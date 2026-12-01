---
created: 2026-12-01
last_updated: 2026-12-01
status: draft
issue: 17
specced_by: autocatalyst
---
# Personal topics

## What

Users declare personal topics for work they own, contribute to, or follow. A topic has a name, description, status, people, and optional mappings to places or work in a connected source. A conversation can belong to several topics. The user's explicit choice takes precedence over a mapping or an inferred assignment, and Accomplice keeps the visible reasons for each assignment.

A topic's status and the user's relationship give it a computed weight. The user can set a different effective weight. Accomplice supplies every applicable topic and its effective weight to attention without deciding what attention the conversation deserves.

## Why

A rollout discussion can matter to Priya even when it happens outside her launch channel and nobody tags her. Declaring Launch once lets Accomplice recognize that connection without making her watch every channel. Keeping her corrections and showing the available evidence lets her distinguish what she decided, what a source established, and what Accomplice inferred.

## Personas

- **Priya: product manager** — Owns launches and needs to find relevant conversations wherever they happen.
- **Enzo: engineering manager** — Follows upcoming work without taking ownership of it.
- **Curtis: customer support lead** — Connects engineering conversations to a customer when visible evidence supports the connection.

## Narratives

### Priya follows Launch beyond its channel

Priya creates an active Launch topic in Settings as Owner and maps its Slack channel. A conversation in that channel belongs through the mapping. An untagged rollout thread elsewhere belongs because Accomplice judges its visible discussion to be about Launch. Both computed and effective weights show High.

Later, Priya removes Owner. Both assignments stay and the effective weight falls to Low because she has not set an override. She merges a duplicate project topic into Launch. Launch keeps its description and manual assignments, takes the project's channel mapping, and keeps its valid inferred assignments while Accomplice checks them against the surviving topic.

### Enzo follows Hiring without owning it

Enzo creates an upcoming Hiring topic and sets Following. Creating it does not add Owner. Relevant conversations carry Hiring with a Low weight.

After the hiring round, Enzo archives the topic. The assignments stay and the weight remains Low. If he sets a weight explicitly, later status and relationship changes leave that setting alone.

### Curtis distinguishes a source fact from a link

Curtis maps a customer's Slack channel and, in a synthetic fixture, the customer's Pylon account. An engineering thread links a Linear issue. The thread belongs through the mapping when a source record Curtis can see confirms that the issue is linked to that account.

Without that record, the pasted link alone does not carry the topic. Accomplice may still judge the visible discussion to be about the customer. If Curtis loses access to supporting evidence, its explanation disappears immediately; a separate visible basis can still keep the assignment in place.

## User stories

**Priya follows Launch beyond its channel**

- Priya can name Launch and set its description, status, and people.
- Priya can explicitly set Owner and map a Slack channel she can see.
- Priya can have an untagged thread assigned from its visible content.
- Priya can remove Owner without removing assignments.
- Priya can merge a duplicate into Launch and keep Launch's description and manual assignments.

**Enzo follows Hiring without owning it**

- Enzo can create an upcoming topic without becoming its owner.
- Enzo can set Following independently of the people on the topic.
- Enzo can see the computed and effective weights separately.
- Enzo can set a weight or return to the computed value.
- Enzo can archive a topic without deleting its assignments or override.

**Curtis distinguishes a source fact from a link**

- Curtis can have conversations assigned from a visible source relationship.
- Curtis can distinguish mapping evidence from a model judgment.
- Curtis can explicitly add or remove a conversation through the topics API, overriding inference.
- Curtis can keep an assignment when an independent visible basis remains.
- Curtis stops seeing an explanation as soon as he loses access to its evidence.

## Goals

- In the Launch walkthrough, return one mapping-based assignment and one model-based assignment. Removing Owner changes the effective weight from High to Low without changing either membership.
- Match all 12 cells of the concept's weight table. Explicit overrides win in every cell.
- Return no inaccessible basis or explanation after access revocation commits, including on reads before the assignment worker runs. Keep last-known permitted assignments during a Slack liveness hold, and make zero model calls for a hold and reopen alone when inputs are unchanged.
- Preserve conflicting choices through conversation merges and restore their scoped effects on split. Return both signals when a conversation belongs to two topics.
- Cover every operation with contract tests and every Settings flow with component tests. Run the walkthrough against the service API with synthetic records and a scripted model.

## Non-goals

- Turning topic signals into attention or importance (#19).
- Grouping or filtering views by topic (#21 and #22), or adding membership controls to rows or previews (#21). This feature provides the API those controls will use.
- Seeding owned topics at first run (#23).
- Automatic topic discovery, shared topics, topic hierarchy, or assigning topics to items other than conversations.
- New source connectors or non-Slack mapping pickers. Test generic mapping semantics with synthetic work-item records.

## Design spec

### User flows

```mermaid
flowchart TD
    A[Open Settings] --> B[Topics]
    B --> C{New or existing topic?}
    C -->|New| D[Enter name and optional details]
    D --> E[Create topic]
    E --> F[View and edit topic]
    C -->|Existing| F
    F --> G[Edit details or choose a weight]
    F --> H[Choose a visible Slack channel and add mapping]
    G --> I{Save succeeded?}
    H --> I
    I -->|Yes| J[Show Saved and current weights]
    I -->|No| K[Keep draft and show Retry]
    K --> I
```

```mermaid
flowchart TD
    A[Open topic actions] --> B{Choose action}
    B -->|Archive| C[Set Archived and show updated weights]
    B -->|Merge| D[Choose surviving topic]
    B -->|Delete| E[Explain that conversations stay]
    D --> F[Confirm direction and what carries over]
    E --> G{Confirm deletion?}
    F --> H{Confirm merge?}
    H -->|Yes| I[Open surviving topic]
    G -->|Yes| J[Return to topic list]
    H -->|Cancel| K[Return to original topic]
    G -->|Cancel| K
```

### Components and states

- **Topics list.** Add Topics to the existing Mac Settings navigation and panel; do not replace the Settings host. Use the single-column Settings layout. Show name and status, including archived topics, but omit merged aliases. Show New topic in the empty state, a placeholder for a delayed load, and a retryable load error distinct from an empty list.
- **Topic editor.** A new draft starts Active with no labels selected. Require only a nonblank name to create; label Description optional and allow a blank description on create or edit. Use a deliberate Create button. Save existing text fields on blur and choice fields on change. Show saving, Saved, or Could not save with Retry beside the field, and keep failed edits. Use a participant picker and independent Owner, Contributor, and Following checkboxes. Show computed and effective weights. The weight picker offers Use computed weight and the three explicit weights.
- **Mappings and assignments.** Let users add authorized Slack channels and remove mappings. Prevent duplicate additions. A saved target that is no longer visible shows `Unavailable mapping` without the cached name or source identifier; removal still works by mapping ID. Provide a read-only, paged assigned-conversations section. Show the permitted basis and explanation, not row or preview editing controls. Refreshing assignments does not block editing. Clear withdrawn explanations rather than retaining them under a loading state. A Slack reconnecting state by itself leaves last-known permitted details visible.
- **Topic actions.** Archive changes status without removing assignments. Confirm `Merge [B] into [A]` and name the topic whose name, description, status, and people stay. Confirm that delete removes assignments but not conversations. Keep confirmation open on failure and prevent duplicate submissions. For a stale revision, ask the user to reload and review. Restore focus to the trigger on cancel and to the survivor or list on success.

```text
Settings › Topics
Launch                                       Active
Description  Rollout, launch readiness, and release decisions
People       [Add people…]
Relationship [x] Owner  [ ] Contributor  [ ] Following
Weight       Computed: High   Effective: High · Using computed weight
Mappings     #launch                        Remove
             [Add Slack channel…]
Assignments  Launch checklist               Mapped Slack channel
             Rollout options                Model judgment · Rollout decision
```

Use shared `@accomplice/ui` controls, feedback, and semantic tokens. Add any missing shared control to the library, design lab, and design-system doc together. Follow the [UI standard](../../context-agent/standards/ui.md) and [design system](../../context-agent/wiki/design-system.md) for keyboard, focus, light/dark, density, and reduced motion. Read and write through `@accomplice/sdk` only and reuse the Settings TanStack Query pattern. Clear withdrawn data before refetch. On a service stream reset or disconnect, clear sensitive cached detail until a permitted snapshot arrives; a Slack source liveness hold is not a service stream reset or an access withdrawal.

## Tech spec

### Introduction and overview

The [topics concept](../concepts/topics.md) governs precedence, lifecycle, and weight. [Properties](../concepts/properties.md) governs evidence, provenance, and permission. [Participants](../concepts/participants.md), [conversations](../concepts/conversations.md), and [sources](../concepts/sources.md) supply referenced records and row semantics. A **basis** is an independent reason for or against membership. **Coverage** is the visible message set it considered, which can be larger than the cited set. A **row** is the conversation the viewer can currently see, not the underlying shared conversation or a grouping unit.

This builds on the Mac shell (#5), configured AI (#7), local embeddings (#12), and conversations (#13). Follow [ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md), [ADR-006](../adrs/adr-006-ai-provider-configuration.md), [ADR-007](../adrs/adr-007-local-embeddings.md), [ADR-009](../adrs/adr-009-background-work.md), and [ADR-010](../adrs/adr-010-client-stack.md). `packages/topics` is a scaffold. The AI catalog already has `topic-assignment` with the Fast default, conversations expose `scopeOf` and `rowsWithin`, and embeddings has the topic recipe but no production topic producer. CommonRecords has work items; add the narrow typed fact support needed here, not connectors. The feature provides inputs for #19 and #23 without implementing them.

The service keeps one debounced assignment obligation per viewer-row, blocks unauthorized publication, and commits a retried action only once. Follow the #15/#16 split between Slack liveness and stored access, including the owner decision tracked in [#61](https://github.com/markdstafford/accomplice/issues/61).

### System design and architecture

```mermaid
flowchart LR
    Mac[Mac Settings] -->|SDK and contract| HTTP[Service HTTP and stream]
    HTTP --> Writer[Service database writer]
    Writer --> Topics[Topics]
    Sources[CommonRecords] --> Writer
    Rows[Visible conversation rows] --> Writer
    People[Participants] --> Writer
    Topics --> Props[Properties]
    Topics --> Vectors[Embeddings]
    Topics --> Jobs[Jobs]
    Jobs --> AI[AI broker]
    Writer --> DB[(Personal tables, receipts and change log)]
    DB --> HTTP
    Topics --> Signal[topicsFor: attention input]
```

`@accomplice/topics` owns topic commands, assignment, and signal reads. The service composition root wires upstream change hooks; upstream concepts do not import topics. Register schemas and jobs before recovery, and input providers before optional embedding startup. Reuse the AI broker and publication permit. Credentials stay out of the database worker and client.

```mermaid
sequenceDiagram
    participant M as Mac SDK
    participant H as HTTP
    participant T as Writer and Topics
    participant J as Jobs
    participant A as AI broker
    M->>H: Create Launch and add channel mapping
    H->>T: Authorized actions with idempotency keys
    T->>T: Commit data, receipts and affected-row work
    T-->>M: Return authorized topic and weights
    J->>T: Claim viewer-row and snapshot permitted inputs
    T->>T: Apply choices and mappings; select model candidates
    J->>A: Judge unmapped rollout row from visible input
    A-->>J: Structured per-topic judgment
    J->>T: Validate and conditionally commit bases and changes
    M->>H: Read assigned conversations
    H-->>M: Return permitted bases and explanations
```

### Detailed design

#### Personal storage and Properties registration

Add Drizzle definitions under `packages/topics/src/schema/` and an additive store migration. IDs are opaque; revisions and service timestamps are integers. Scope personal keys and foreign keys by viewer. The logical schema is:

| Table | Fields and constraints |
| --- | --- |
| `personal_topics` | `(viewer, topic_id)` primary key; nonblank `name`; non-null `description` text defaulting to the empty string; checked `status` (active/upcoming/archived); nullable `merged_into` self-reference; `revision`, `created_at`, `updated_at`. Maintain separate inputs for metadata, model semantics, and embedding recipe revisions. Merged rows act as aliases, not candidates. |
| `personal_topic_people` | `(viewer, topic_id, participant_id)` primary key; authorized participant view IDs. Use the participant projection for current names and dependencies. |
| `personal_topic_relationships` | Topic and checked label, with per-label user provenance including write time and action identity. Preserve both sides' provenance for overlapping labels on merge; project each label once. |
| `personal_topic_weight` | At most one current override per topic, checked low/medium/high, with `set_at`, action identity, and committed order. No row means use computed. |
| `personal_topic_mappings` | Stable `mapping_id`, topic, source identity, target kind (`place`, `grouping`, `work_item`), target identity, revisions, and original topic. Index by topic and typed target. Collapse identical targets for display and qualification, not lineage. |
| `personal_topic_choices` | `choice_id`, current and original topic IDs, viewer, add/remove, `scopeOf` address, time, committed order, and action identity. Persist immutable scoped message IDs in a child table indexed by `(viewer, message_id, choice_id)`. Keep losing choices. |
| `personal_topic_bases` | One current proof per distinct mapping path or model judgment per viewer/row/topic and origin key. Store polarity, original topic, producer revision, Properties provenance/support identity, safe explanation data, computation time, and freshness. Keep coverage and cited IDs separately. Project choices from their ledger rather than duplicating their write path. |

Index bases by viewer/row/topic and by mapping, source fact, and support for reverse invalidation and withdrawal. Keep resumable scan cursors by producer revision and pending work separate from published membership. Fresh and upgraded databases start with no topics. Creating a topic or mapping schedules applicable existing rows. Do not infer topics on migration or rewrite conversation tables. Register versioned inputs with the existing embedding replay protocol; do not add a vector store.

Register personal `name` and `description` as user text, `status` as a user choice, `people` as participant references, `relationship` as user labels, and `computedWeight` and `effectiveWeight` as choices. Register `topics` as a personal multi-reference property on the viewer's conversation row. Use a Topics-owned resolver and Properties support and provenance for each basis. A union of the inputs cannot be the only access check: losing one proof must not hide an independent proof. Distinguish pending, validated negative, and evaluated empty; none contributes a signal on its own. Record rule version and inputs for rules, action time for choices, and task/provider/model/profile revision, inputs read, coverage, citations, and computation time for model bases.

#### Assignment and mapping rules

1. Resolve the authorized row through conversations. The latest applicable user choice wins: add means in, remove means out. Otherwise any valid mapping wins; otherwise a valid positive model basis wins. Retain valid lower-priority bases. A negative model judgment never vetoes a mapping. Call the judge for pairs without a choice or mapping when computation or refresh is due.
2. A place mapping requires a visible message in the place. A work-item discussion qualifies for a directly mapped item or a visible source assertion linking its item to the mapped item or grouping. A reference qualifies if it resolves to a directly mapped item or a visible source assertion links the referenced item to the mapped grouping or account. Support the Curtis case with an explicit source-recorded account link, including an explicitly identified ticket/account relationship confirmed by source records. Do not follow generic reference chains, transfer membership from another conversation, or qualify an unresolved URL, text match, or invisible fact. An unresolved reference contributes to the judge only what the visible message showed.
3. Extend CommonRecords with typed grouping identities, item discussion-place links, and versioned item-to-item or item-to-grouping facts as needed. Identify records by source and stable native identity, preserve visibility, and expose old and new endpoints on the internal change path. Access to a message does not imply access to a resolved target or fact. Store separate proofs for independent paths, each with its own covered messages and place, reference, item, or fact support.
4. Build judge input from the visible row using #12's `unit:v1` recipe, including authorized names and fidelity fields, and each candidate's name, description, and people. Omit the description field from the prompt when it is empty; judge from the candidate name, permitted people, and visible row content, without inventing a description. Keep message IDs for the rendered input, not every row member. Route `topic-assignment` (the issue's `topic_assignment` task) through the existing catalog and Fast default, honoring configured routing. Require strict Zod output and set validation: exactly one `{topicId, belongs, reason, supportingMessageIds}` per requested topic, reason nonblank and at most 500 characters, unique cited IDs from rendered messages only, and at least one citation for a positive result. Skip the judge if no citable messages were rendered. Reject a malformed batch in full. Provider blockage and failure are not negative judgments; choices and mappings publish independently.
5. Register `topic:v1` for name, description, and permitted people names. Its existing recipe skips blank fields, so a blank description still yields input from the name and available people. Use a versioned `unit:v1` vector for the exact authorized row; reuse a vector only when recipe, evidence, and coverage match, never from a different unit or hidden merge. Rank eligible candidates by descending cosine in the same serving space, breaking ties by topic ID. Include scores at the floor and cap the result. Initial tuning in `packages/topics/src/tuning.ts` is floor `0.50`, cap `12`. If the row lacks a usable vector or compatible topic coverage is still building or unavailable, take up to the same cap in Active, Upcoming, then Archived order, stable by ID within status. A fully available similarity query with zero qualifying scores does not fall back. Never use withdrawn vectors or cross spaces.
6. Keep the full permitted read set, including coverage, lookups, topic inputs, and candidate-selection evidence, distinct from citations. Loss of a noncited input can withdraw a judgment. A name-only edit refreshes the vector with the keep-assignments marker and does not clear or rejudge settled assignments itself, including on vector publication. The next independent reconsideration uses the current name. A description change, including clearing it, or a change in people or their resolved names invalidates affected model inputs and queues rejudgment. Choices and unaffected mappings stay.

#### Reconsideration, withdrawal, and conditional commit

| Trigger | Required work |
| --- | --- |
| New row, message append, edit, or deletion | Re-evaluate affected visible rows. An earlier readable basis can stay stale after append while refresh is due. Invalidate support affected by edits or deletions without removing independent proofs. |
| Topic creation or description/people change | Scan visible rows in bounded pages, including those with no prior basis. Invalidate affected judgments and refresh topic input. Rename alone keeps assignments. Status and relationship edits update weight immediately; archive keeps memberships. |
| Mapping add, edit, or remove | Find old rows through prior proofs and new rows through place, discussion, and reference indexes. Invalidate changed or removed proofs and re-evaluate both sets, including backfilled rows. |
| Source fact change | Find rows through prior proofs and old/new endpoints and their references or discussion places. An issue moving projects can lose its old proof and gain a new one without losing unrelated proofs. |
| Access loss or gain | Act on authoritative changes, not the Slack liveness gate. Loss includes channel place-access loss, a retired viewer row, a source access issue such as a revoked token or removed scope, and a source disconnect or identity change. Withdraw inaccessible proofs and explanations before admitting responses. Re-evaluate affected current rows and newly permitted inputs on gain; keep only opaque recovery hints, not readable withdrawn explanations. |
| Slack gate hold or reopen | A hold (for example, laptop wake, network interruption, or intake restart) only parks model dispatch. Do not withdraw judgments or proofs, reset assignments, change access epochs, or enqueue or re-enqueue `topics.assign` for rows because of the transition. Serve last-known permitted content. On reopen wake only work already parked for the source; reopening with unchanged inputs creates no work and costs zero model calls of its own. |
| Vector readiness or compatible space promotion | Wake affected fallback or pending decisions. A rename-only refresh does not erase existing assignments. |

Record affected-row obligations or bounded resumable discovery in the producer transaction. Key `topics.assign` by viewer-row and use Jobs debounce, maximum wait, leases, and backoff. Resolve current identity at claim; retire obsolete row work after merge/split. Pin configured routing before calling the model outside the transaction. Recheck authorization at broker dispatch and commit. The writer checks lease/attempt, row projection and scope, support versions and access epochs, topic semantics, candidate snapshot, and newer publications before committing bases, projection, events, and downstream obligations. A superseded attempt cannot resurrect a withdrawn basis, deleted or merged topic, or obsolete row, or undo a user's choice. An append-only drift can publish stale under ADR-009 only if earlier inputs remain readable and unchanged, other fences pass, nothing newer is displaced, and the refresh stays due. Other drift does not publish or disturb newer work.

Use the #15/#16 admission pattern: check the Slack gate and its heartbeat deadline via `dispatchBlock` at model admission, including the broker's final pre-dispatch check. Park the existing obligation with a source-specific hold reason, separate from access denial and provider failure. On reopen, `wakeSource` unblocks that reason without seeding, scanning, or changing deadlines for idle rows. If actual input changed before or during the hold, the resulting existing obligation may run after reopening; it is work caused by that input change, not the gate. Apply actual access-loss processing even while the gate is held. A result from a call admitted before a hold still has to pass the normal authorization and publication checks; the hold alone does not invalidate it.

`topicsFor(row, viewer)` returns one `{topicId, effectiveWeight, relationship}` per authorized current member, including archived topics and topics with no labels. REST, Properties, and this signal use the same permission-aware reducer. Commit each effective add or removal with a service event and change-log entry, once per changed row/topic pair. Emit separate invalidation when a visible basis, coverage, effective weight, or relationship changes without changing membership. Logs and events carry permission-safe tags and IDs, not reasons or source text. If a row is no longer visible, deliver only a withdrawal, not newly resolved addresses. Use priority withdrawal and snapshot/resume. Recomputing the same membership, including replacing a positive stale basis with a fresh positive one, does not emit a membership transition.

#### Conversation scopes and topic lifecycle

- **Conversation merge/split.** Capture `scopeOf(address, viewer)` server-side at action commit. Resolve each saved scope against `rowsWithin(scope, viewer)`. On merge the more recent applicable choice wins and both remain stored; server commit order resolves equal timestamps. On split each choice follows its covered messages, including a choice on a merged row that intersects multiple resulting parts. A removal survives growth while its scope still applies. A new conversation with no overlap starts with no choices. Never transfer by address alone or hidden topology or expose inaccessible scope IDs. Recompute mapping and model bases per resulting row; reuse only a proof whose full input and coverage remain valid for it.
- **Weight.** In `packages/topics/src/weight.ts`, use Owner > Contributor > Following > None. None means no relationship label, not a fourth weight. Effective weight uses the override if present, otherwise computed. Clearing the override returns to computed. Replaying an override action cannot change its recency.

| Strongest relationship | Active | Upcoming | Archived |
| --- | --- | --- | --- |
| Owner | high | medium | low |
| Contributor | medium | medium | low |
| Following | medium | low | low |
| None | low | low | low |

- **Rename, archive, delete.** Rename preserves ID, assignments, and weight. Archive recalculates computed weight without clearing assignments or an override. Delete removes the topic and its assignments, retires associated embeddings and obligations, and leaves conversations untouched. Aliases to a deleted survivor stop resolving.
- **Topic merge.** Atomically merge B into A; keep A's ID, name, description, status, and people. Union relationship labels and mappings with provenance. Use the newer existing weight override, and carry both sets of user choices with their original scope and topic. Resolve conflicts by committed order, retaining both choices. Preserve original-topic provenance for every carried basis, including independent mapping proofs for the same target. Resolve B and older aliases to A on reads and member references; omit aliases from lists, signals, and candidates. Reject self/cycle and stale destructive operations. Only canonical topics can be edited, archived, merged, or deleted; an authorized conversation choice may resolve an alias to its survivor.
- **Model refresh on topic merge.** Retire B's judgments at commit; neither a positive nor a negative B judgment is an A judgment. Preserve A's still-valid, readable judgments and mark them stale while refresh is due. Changing the candidate roster by retiring B does not by itself revoke historical evidence for A; still check that evidence against current access and invalidate any actually changed or withdrawn support. Queue affected rows, including rows with prior judgments for either side, for reconsideration against A's description using the normal candidate limit and precedence. A fresh validated A judgment replaces the prior A basis atomically. Failure, a blocked judge, or not being selected in a bounded candidate batch is not a negative and does not clear an otherwise valid A basis. A new winning removal or a real invalidation still takes effect immediately. A B-only model assignment cannot contribute A's signal unless another basis establishes it or the judge returns a positive judgment for A.

#### REST and SDK contracts

Add strict Zod routes to `packages/contract`, generate OpenAPI from the route catalog, and expose catalog-backed SDK methods. Use existing typed ID validators and opaque resource-bound cursors (default limit 50, maximum 200). Use topic revisions to guard edits; conversation choices require a current unambiguous viewer address. The Slack picker has its own top-level path and cannot route through topic detail.

| Method and path | Request | Success |
| --- | --- | --- |
| `GET /v1/topics` | Optional `after`, `limit` | `200` page of canonical summaries including archived topics. |
| `POST /v1/topics` | Required name; optional description, status, people IDs, labels, and `weightOverride` | `201` detail. Defaults: empty description, active, no people, no labels, no override. |
| `GET /v1/topics/:id` | ID; optional assigned-row `after`, `limit` | `200` canonical detail, optional alias indication, and page of current assigned rows with visible bases. |
| `PATCH /v1/topics/:id` | Expected revision and at least one of name, description, status, people IDs, labels, or `weightOverride` (null clears only the override) | `200` detail. Omitted fields stay unchanged; `description: ""` clears the description. |
| `POST /v1/topics/:id/archive` | Expected revision | `200` archived detail. |
| `DELETE /v1/topics/:id` | Expected revision | `204` no body. |
| `POST /v1/topics/:id/merge` | Path ID is survivor; `sourceTopicId` and both expected revisions | `200` survivor detail. |
| `GET /v1/topics/:id/mappings` | Optional `after`, `limit` | `200` page of mappings, with opaque entries for unavailable targets. |
| `POST /v1/topics/:id/mappings` | Expected revision and typed source target | `201` mapping and updated revision. A duplicate returns the existing mapping with `200` and no new work. |
| `PATCH /v1/topics/:id/mappings/:mappingId` | Expected revision and replacement target | `200` mapping and updated revision. Editing to another mapping's target returns `409`. |
| `DELETE /v1/topics/:id/mappings/:mappingId` | Expected revision | `204` no body. |
| `GET /v1/topic-mapping-options` | `kind=slack-channel`, optional `after`, `limit` | `200` page of visible Slack channels with opaque targets and display labels. No connection yields an empty page. |
| `GET /v1/conversations/:address/topics` | Visible address | `200` decisions with `belongs`, winning basis if any, and other visible bases including explicit removals and model negatives. Omit unevaluated topics. |
| `PUT /v1/conversations/:address/topics` | `topicId` and `choice` (add or remove) | `200` decision for the canonical topic with visible bases. |

Topic detail includes ID, revision, name, description string, status, permitted people references, relationship labels, computed/effective weight, and nullable override. Assignment rows include a permitted address and safe display label when available. Basis details include kind, polarity, freshness for model bases, permitted explanation, covered and cited visible IDs, and permitted provenance and original-topic context. Do not serialize raw read sets, job payloads, or hidden targets. An unavailable mapping has a local mapping ID but no target details.

Validate trimmed nonblank name (max 128) and description strings (max 4,000; empty allowed; whitespace-only normalizes to empty; reject null). Validate unique known labels, choice values, bounded deduplicated reference lists, typed targets, and permitted participant references. Reuse the existing participant listing operation for the picker. Require `Idempotency-Key` on writes and bind it to method, resource, and validated request. Commit receipts with mutations and work. Replay the recorded logical outcome without repeating effects, but recheck current permissions before returning any detail; do not replay cached forbidden explanations. Use `400` for validation, `401`/`403` for auth and guards, `404` for missing or invisible resources, and `409` for stale revisions, ambiguous visible addresses, invalid merge/destination conflicts, or receipt conflicts. Use catalog `413`, `503`, and `500` errors as applicable. Errors must not reveal hidden targets or topology.

### Security, privacy, and compliance

Derive the viewer from the authenticated installation, never from a supplied viewer ID. Authorize ownership, both sides of a topic merge, visible rows, participants, places, targets, and facts. A user choice is user-authored: while its scope still applies, keep it and return only visible coverage. Check authorization at ranking, dispatch, commit, and HTTP/stream admission. Use the publication permit for response/revocation races, including replays. Recheck each basis independently, including stale bases retained during a merge.

A Slack gate hold or missed heartbeat is a liveness signal, not a permission signal. Read last-known permitted support in Properties and the visible-row projection; do not make the gate part of the permission predicate. Withdrawal requires a real access change: channel place-access loss, a retired viewer row, a source access issue such as token revocation or removed scope, or a source disconnect or identity change. Apply that signal even during a hold. An access revocation that Slack cannot report while offline takes effect when the connector first validates it after wake. The gate blocks new model dispatch through `dispatchBlock`; `wakeSource` does not grant access or restore withdrawn bases.

Only the configured language provider receives the vetted prompt. Treat source text and model output as untrusted data. The judge cannot call tools, follow links, or write choices. Render reasons as plain text, use parameterized Drizzle operations and strict wire decoders, and keep credentials in the existing broker path. No private content in diagnostics or synthetic fixtures.

### Observability

Use existing job and AI usage reporting for queue age, latency, batch size, mapping/model/fallback counts, validation failures, stale attempts, retries, and withdrawals. Use content-free reason codes and correlation IDs. Distinguish source-held dispatch, authorization loss, provider blockage, optional vector startup, and a negative judgment. Surface persistent backlog, repeated validation failures, or failed withdrawal/replay through existing service diagnostics rather than adding alert infrastructure.

### Testing plan

- **Unit:** test all weight cells, multiple labels, override clear, precedence and independent proofs, nonpropagating references, exact-floor and cap behavior, fallback through Archived, incompatible vectors, blank description recipe and judge input, structured-output rejection, rename-only refresh, and description/people invalidation.
- **Service and contract:** drive the emitted service with authorized SDK and raw contract requests, synthetic CommonRecords and a scripted model. Test every operation and replay. Assert create with omitted and empty description returns and persists `""`; patch can clear a nonempty value; a 4,000-character value is accepted and 4,001 or null is rejected. Call `/v1/topic-mapping-options` and `/v1/topics/:id` against a seeded service and assert their distinct response schemas. Exercise historical mapping removal, old/new project endpoints, access loss with and without another basis, deletion and split during an in-flight call, and restart recovery. Assert REST, `topicsFor`, events, and the change log agree.
- **Slack hold and real access loss:** start with settled mapping and model assignments and no due topic work. Hold the gate or expire its heartbeat, then reopen it without changing inputs. Assert REST and `topicsFor` keep the same permitted memberships and explanations, with no assignment enqueue, membership event, change-log transition, or model call from the cycle. Separately, make a genuine input change, pause admission with a hold, and verify the existing obligation parks and is woken without a duplicate on reopen. Use place-access loss during a hold as a contrasting case: withdraw the affected proof and explanation before the worker runs; preserve an independent visible basis when present. Exercise row retirement, source access issue, disconnect, and identity change as real withdrawal paths.
- **Survivor continuity:** use a barrier to pause the judge after merging B into A. For an A-only model-assigned row with unchanged support and no new higher-priority basis, assert membership and `topicsFor` remain present before refresh, then release an equivalent positive result and assert no A removal or addition in events or the change log across both steps. A B-only judged row must not inherit an A signal from B's verdict. Also test that a failed refresh leaves a permitted A basis intact, but access loss during the paused refresh withdraws it immediately.
- **Walkthrough:** verify Priya's mapped and inferred Launch assignments, creation as Owner, and High-to-Low weight change with no relationship label afterward; Enzo's upcoming Following-only Hiring topic and archived Low; owned Redesign falling from High to Low on archive and an explicit High surviving archive; Curtis's confirmed cross-source account link, model fallthrough without the fact, and neither-basis unassigned case; old and new topics on a project move; private loss with a manual or public-mapping alternative and without one; conflicting conversation choices through merge/split and choices made on the merged row; manual Launch surviving a topic merge with B's mappings and a scripted A judgment; and a row returning both MCP and Docs. Read after withdrawal commits but before the judge finishes as well as after settlement.
- **Mac:** cover loading, empty, and error states, name-only create, clearing a description, autosave/retry, weight/relationship/status, both pickers, archive, delete and merge confirmation/cancel, and clearing a withdrawn explanation. Check focus and keyboard operation and smoke-test the native flow with synthetic data. Use fixture barriers or bounded waits, not sleeps.

### Alternatives considered

- **One membership flag and explanation.** Easier to query, but it cannot retain independent proofs or conflicting scoped choices. Store individual bases and project the effective reference.
- **Judge every row against every topic on every edit.** Simple to describe, but it increases cost and delays deterministic assignments. Use bounded candidates, durable paged discovery, and independent publication for user and mapping bases.

### Risks

- **Permission races.** Old jobs, receipts, or stream replay might expose withdrawn evidence. Share the permission check and test the admission race before the worker runs. Do not substitute source liveness for that check.
- **Missed historical rows.** Current matches alone miss removed mappings. Keep reverse edges and both old/new source endpoints, and scan existing rows on topic changes.
- **Ranking and load.** The initial floor and cap can miss topics, and optional vector startup can create fallback work. Keep tuning local, record fallback counts, and use bounded discovery.
- **Identity drift.** Old aliases and stale dialogs can direct writes to the wrong item. Use canonical topic revisions, viewer scopes, and atomic receipts.

## Task list

Land and verify the service slice before Mac Settings. This plan does not authorize implementation.

- [ ] **Story: Store and manage personal topics**
  - [ ] **Task: Add personal topic storage**
    - **Description**: Add Drizzle tables, evidence and choice indexes, and an additive store migration.
    - **Acceptance criteria**:
      - [ ] Fresh and upgraded databases start without topics and preserve conversations.
      - [ ] Tests cover viewer keys, enums, immutable scopes, original-topic provenance, and non-null descriptions defaulting to empty.
    - **Dependencies**: None
  - [ ] **Task: Register topic properties and weights**
    - **Description**: Register the topic and membership properties and implement the weight rule in `packages/topics/src/weight.ts`.
    - **Acceptance criteria**:
      - [ ] Tests cover all 12 cells, multiple labels, and setting and clearing an override.
      - [ ] The registry exposes every specified kind and personal scope.
    - **Dependencies**: Task: Add personal topic storage
  - [ ] **Task: Implement topic lifecycle commands**
    - **Description**: Implement create, edits, archive, and delete with revision checks and transactional work hooks.
    - **Acceptance criteria**:
      - [ ] Create does not add an implicit label; rename keeps identity, assignments, and weight; archive keeps assignments and any override.
      - [ ] Delete removes topic assignments and retires work without changing conversations.
    - **Dependencies**: Task: Register topic properties and weights
- [ ] **Story: Resolve mappings and user choices**
  - [ ] **Task: Add source facts and mapping qualification**
    - **Description**: Support typed targets, discussion links, visible facts, and independent proofs with old/new dependency lookups.
    - **Acceptance criteria**:
      - [ ] Place, direct item, discussion, and visible indirect fact cases qualify; unresolved links, invisible facts, and arbitrary chains do not.
      - [ ] Curtis's synthetic records prove cross-source qualification and exact evidence and coverage.
    - **Dependencies**: Task: Add personal topic storage; #13 conversation support
  - [ ] **Task: Project scoped choices and membership**
    - **Description**: Capture `scopeOf`, resolve choices through `rowsWithin`, and combine permitted bases by precedence.
    - **Acceptance criteria**:
      - [ ] Removal survives growth, wins over mapping and model, and does not affect an unrelated row.
      - [ ] Merge retains opposing choices; split restores each scope and distributes a combined-row choice only to intersecting parts. Hidden IDs and topology never appear.
      - [ ] Independent mapping and model bases do not overwrite choice history.
    - **Dependencies**: Task: Register topic properties and weights; Task: Add source facts and mapping qualification
- [ ] **Story: Assign and reconsider inferred memberships**
  - [ ] **Task: Produce row and topic candidates**
    - **Description**: Register versioned inputs, same-space ranking, and bounded fallback in `packages/topics/src/assignment/` and `packages/topics/src/tuning.ts`.
    - **Acceptance criteria**:
      - [ ] Tests cover floor, cap, ties, incompatible vectors, empty complete results, and fallback order.
      - [ ] A blank description yields a topic vector input from the name and available people; rename refreshes the vector without resetting assignments.
    - **Dependencies**: Task: Implement topic lifecycle commands; #12 local embeddings; #13 conversation support
  - [ ] **Task: Run the structured topic judge**
    - **Description**: Route the existing task through Fast by default, validate its response, and conditionally publish using the row job and Properties evidence.
    - **Acceptance criteria**:
      - [ ] The scripted rollout yields validated citations and complete provenance. If description is blank, the prompt omits it and uses the remaining permitted input.
      - [ ] Malformed results, blocked routing, and superseded or revoked attempts do not produce a new judgment. Mapping and user choices publish independently.
    - **Dependencies**: Task: Project scoped choices and membership; Task: Produce row and topic candidates; #7 configured AI
  - [ ] **Task: Wire reconsideration and withdrawal**
    - **Description**: Connect changes to durable discovery and assignment work. Gate bases at read and publication time.
    - **Acceptance criteria**:
      - [ ] Message, description/people, mapping, old/new fact, and real access changes reach affected existing rows.
      - [ ] Historical proofs are removed when their mapping is removed. Private bases disappear before recompute without clearing independent bases.
      - [ ] Recovery resumes work without restoring withdrawn evidence.
    - **Dependencies**: Task: Run the structured topic judge; Task: Add source facts and mapping qualification
  - [ ] **Task: Park model dispatch during Slack liveness holds**
    - **Description**: Use `dispatchBlock` with a source-specific hold reason and `wakeSource` on reopening. Keep liveness separate from access and assignment triggers.
    - **Acceptance criteria**:
      - [ ] A hold and reopen with unchanged inputs preserve last-known permitted proofs and explanations. The cycle adds no row jobs or topic transitions and makes zero model calls.
      - [ ] Work due to a genuine input change parks before dispatch and wakes once without re-enqueue on reopen. Real access loss during a hold still withdraws affected evidence immediately.
    - **Dependencies**: Task: Wire reconsideration and withdrawal
- [ ] **Story: Deliver topic merges and the service API**
  - [ ] **Task: Merge topics and resolve aliases**
    - **Description**: Commit aliases, merged labels and mappings, latest override, and carried choice and proof provenance together. Retire B's judgments, and rejudge A without clearing its still-valid judgments.
    - **Acceptance criteria**:
      - [ ] B resolves to A without duplicate signals or candidates; stale destructive requests cannot affect A.
      - [ ] A keeps its description and nonconflicting manual assignments; conflicting choices are retained and rebuilt judgments use A's description.
      - [ ] A valid A-only model basis stays readable while the judge is paused. B-only judgments never carry to A, and access revocation still withdraws a stale A basis immediately.
    - **Dependencies**: Task: Implement topic lifecycle commands; Task: Project scoped choices and membership; Task: Wire reconsideration and withdrawal
  - [ ] **Task: Publish topic signals and change records**
    - **Description**: Implement `topicsFor` and publish transactional transitions and invalidations through the service pipeline.
    - **Acceptance criteria**:
      - [ ] One row returns MCP and Docs; removing Owner returns Low and no labels without removing membership.
      - [ ] Losing the last visible positive basis immediately stops the signal and emits one transition.
      - [ ] A model-only A membership stays in REST and `topicsFor` while merge refresh is paused; an equivalent positive refresh produces no A membership transition in events or the change log.
    - **Dependencies**: Task: Merge topics and resolve aliases; Task: Wire reconsideration and withdrawal
  - [ ] **Task: Expose topic routes and SDK methods**
    - **Description**: Add typed operations, the standalone Slack picker, safe assignment projections, and idempotent mutations.
    - **Acceptance criteria**:
      - [ ] Every endpoint has contract coverage, including stale revisions, replay, authorization, and the distinct picker and topic detail routes.
      - [ ] Contract tests cover omitted, empty, and cleared description, the accepted 4,000-character limit, and rejection of 4,001 characters and null.
      - [ ] Responses and replays never disclose withdrawn details; OpenAPI and compatibility checks pass.
    - **Dependencies**: Task: Publish topic signals and change records
  - [ ] **Task: Verify service walkthroughs and update agent docs**
    - **Description**: Exercise the API and events with scripted fixtures and document the wiring.
    - **Acceptance criteria**:
      - [ ] Walkthroughs cover weights, both assignment paths, project moves, withdrawals, conversation merge/split, topic merge, and multiple topic signals.
      - [ ] The emitted service test distinguishes a no-op gate cycle from actual permission withdrawal and verifies continued REST and signal reads during the hold.
      - [ ] Update `context-agent/wiki/property-schema.md` and `context-agent/wiki/code-map.md`; record durable implementation decisions in `context-agent/decisions/`.
    - **Dependencies**: Task: Expose topic routes and SDK methods; Task: Park model dispatch during Slack liveness holds
- [ ] **Story: Manage topics in Mac Settings**
  - [ ] **Task: Add the Topics panel and editor**
    - **Description**: Extend the existing Settings host with list, detail, creation, and field saves through the SDK and shared UI controls.
    - **Acceptance criteria**:
      - [ ] Component tests cover loading, empty, and error states, name-only create, clearing a description, no implicit Owner, participant selection, and status, labels, and weight edits.
      - [ ] A failed save retains the draft and retries safely; keyboard focus remains usable.
    - **Dependencies**: Task: Verify service walkthroughs and update agent docs; #5 Mac shell
  - [ ] **Task: Add mapping and assignment sections**
    - **Description**: Use the standalone SDK channel picker and add mapping removal and paged read-only assignment explanations.
    - **Acceptance criteria**:
      - [ ] Component tests cover selection, duplicate prevention, removal, and unavailable mappings without cached target details.
      - [ ] The panel distinguishes mapping and model bases, keeps permitted explanations during a Slack liveness hold, and clears a withdrawn explanation before refetch.
    - **Dependencies**: Task: Add the Topics panel and editor
  - [ ] **Task: Add archive, merge, and delete controls**
    - **Description**: Add archive and destructive confirmations; verify the full Settings walkthrough.
    - **Acceptance criteria**:
      - [ ] Component tests cover cancel, retry, merge direction, opening the survivor, and returning to the list on delete without deleting conversations.
      - [ ] The Mac shows both Launch assignment paths, the High-to-Low ownership change, and the surviving description and mapping after merge.
      - [ ] Update the code map for Mac modules; new shared controls have design lab and design-system coverage.
    - **Dependencies**: Task: Add mapping and assignment sections
