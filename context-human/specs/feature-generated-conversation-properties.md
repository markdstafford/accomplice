---
created: 2026-12-01
last_updated: 2026-12-01
status: approved
issue: 15
specced_by: autocatalyst
---
# Generated conversation properties

## What

Give each conversation row six generated property slots: title, running summary, one-line state, mover, outcome, and progress. The summary records what people asked, decided, and left open. State describes where the conversation stands, not its lifecycle state. Outcome describes the aim, not whether it was achieved. If the visible discussion gives no basis for identifying a mover, outcome, or progress, report that absence rather than inventing a value.

Generate the properties from what the viewer can read. A slot is pending until first computed. When new activity makes a result out of date, keep the last result visible and mark it stale if its supporting material is still readable. If permission to read that material changes, withdraw the result and its explanation immediately. A Slack outage, sleep, or reconnect does not hide saved messages or generated results.

## Why

People returning to a conversation should not have to reread the whole thread to find the decision or the next unresolved point. Keeping the last permitted result visible during updates makes busy threads easier to follow. Recording exactly which messages the summary used lets Accomplice explain the result and gives later lifecycle work an honest account of what it covers.

## Personas

- **Priya: product manager** — Catches up on decisions and open questions across the features she owns.
- **Enzo: engineering manager** — Checks where work stands when a thread refers to work in another tool.

## Narratives

### Priya returns to the rollout discussion

After a meeting, Priya opens the rollout conversation. The title identifies the rollout, the outcome says what the team is trying to decide, and the mover identifies who is driving the decision. The summary distinguishes the agreed five-customer start from the still-open question of who will monitor it.

Replies arrive while she is reading. The last summary stays visible with a stale label until the discussion pauses and a new one appears. When Priya loses access to a channel the old summary drew on, that summary disappears at once. The replacement describes only the discussion she can still read.

### Enzo checks a thread that points to Amp

A Slack discussion refers to an Amp thread that Accomplice cannot read. Enzo sees the aim stated in Slack. No one has reported progress, so the progress slot says none was identified. The summary records what the team said about Amp without treating the link as proof of work done.

The team keeps posting without a long pause. Enzo can still get an update during the burst; the system does not wait indefinitely for silence. If a newer message arrives during generation, the result can be useful as a marked-stale account until a refresh catches up.

## User stories

**Priya returns to the rollout discussion**

- Priya can identify the conversation by its title and distinguish its aim from its current state.
- Priya can see who is driving the conversation without mistaking all participants for movers.
- Priya can read what was asked, decided, and left open in the summary.
- Priya can distinguish a pending slot from a computed absence or an out-of-date result.
- Priya can lose access to supporting material without continuing to see results or provenance derived from it.

**Enzo checks a thread that points to Amp**

- Enzo can distinguish reported progress from the outcome the team wants, and tell when no progress is evidenced.
- Enzo can read what Slack participants said about external work without seeing unverified claims presented as facts.
- Enzo can see which message versions a result used, including when a long thread had to be trimmed.
- Enzo can get an update even when activity does not pause.
- Enzo can keep reading the last permitted account while a newer one is pending.

## Goals

- Demonstrate all six slots, freshness, and provenance with `GET /v1/conversations/:address?properties=generated`. The query parameter opts into the extended response on the existing conversation-row route from #13. A plain GET keeps the legacy row shape for existing strict SDK clients.
- With a scripted model and no retry or admission delay, generate once **per task** for ten messages inside one debounce window, and twice per task when a qualifying pause separates the same messages.
- Make an uninterrupted burst eligible for generation after at most ten minutes of debounce, without overlapping calls for the same row and task.
- On access loss, withdraw every affected result, its provenance, and its search projection in the access-change transaction. Access loss means a permission change, not the host or Slack being unreachable. Prove that private text never reaches the model for a viewer who cannot read it.
- Record exactly which message IDs and versions were supplied to each call that produces a result, including the running summary.

## Non-goals

- Asks (#18), outcome evidence and outcome status (#16), and lifecycle transitions.
- Priority based on To do or importance (#19); this feature supplies the hook and uses normal priority.
- Search endpoints, related-item search, new conversation browsing screens, or view configuration.
- Dropping originals or certifying a summary as safe for compaction.
- Prompt or model optimization beyond the initial versioned prompts and existing route defaults; fetching linked external threads.

## Design spec

### Row and preview flow

```mermaid
flowchart TD
  A[Open an authorized conversation] --> B{Property state}
  B -->|Pending| C[Show Pending without a prior value]
  B -->|Set| D[Show the value]
  B -->|Empty mover, outcome, or progress| E[Show absence in the supplied material]
  D --> F{Stale flag}
  E --> F
  F -->|True| G[Keep the permitted result and label it Stale]
  F -->|False| H[Show without a freshness label]
  G -->|Refresh or withdrawal| B
  C -->|First permitted result| B
```

Reserve the title position even before a title is known. Use the existing row-property and preview-property patterns. A pending slot shows `Pending`, not a blank or the previous text. A computed empty slot shows `No mover identified`, `No outcome identified`, or `No progress identified`. These labels describe what the input supports, not what did or did not happen outside it. Use a visible, accessible `Stale` label for either a set or empty stale result; color alone is not a freshness signal. Render generated content as plain text, and resolve mover names through the current authorized participant projection, never from raw IDs or old cached names.

A preview can show `Summary · Stale` above the last permitted summary, then `Summary · Pending` with no text after a withdrawal. A visible continuing row can contain both fresh and stale properties because the two tasks finish separately. Hide the row and preview if the row itself is no longer readable.

The deliverable is the row data and its presentation contract. The current Mac live list is a scratch surface; this issue does not add a production conversation screen or repurpose scratch to display real data. Live consumers read current authorized row data on update, not generated text from the change log. No new visual component or token is required.

## Tech spec

### Introduction and overview

Build on [properties and search (#6)](feature-properties-core.md), [AI configuration (#7)](feature-ai-provider-configuration.md), [conversation rows and visibility (#13)](feature-slack-conversation-formation.md), and [durable jobs (#3)](feature-change-log-durable-jobs-worker.md). Use #13's trusted merge/split events and address resolution, including related private #14 work where applicable. This feature blocks #19's priority integration.

Follow the [conversations](../concepts/conversations.md), [properties](../concepts/properties.md), and [lifecycle](../concepts/lifecycle.md) concepts and [ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md), [ADR-006](../adrs/adr-006-ai-provider-configuration.md), and [ADR-009](../adrs/adr-009-background-work.md). A *row* is the viewer-authorized conversation projection, not a shared conversation ID or an address redirect. *Coverage* lists the message versions actually passed to the model. *Support* also includes other evidence needed to read or explain the result, such as a place, author binding, target, or grouping proof. Coverage is not a claim that all row messages were summarized.

### System design and architecture

```mermaid
sequenceDiagram
  participant S as CommonRecords and row projection
  participant J as Durable jobs
  participant A as Service AI routing
  participant P as Properties and FTS5
  participant H as Conversation HTTP
  S->>J: Enqueue affected row and task in the writer transaction
  S->>P: Mark stale or withdraw in the same transaction
  J->>S: Capture permitted row and recipe evidence
  J->>A: Request routed structured result after admission checks
  A-->>J: Validated result and execution provenance
  J->>P: Guarded commit of task results, support, search, and change log
  H->>P: Read effective results under the existing admission fence
```

`packages/conversations/src/generated/definitions.ts` registers six properties with the existing conversation kind. `generated/recipe.ts` owns input selection and evidence capture; the generated job handlers own batching, freshness guards, and publication. `apps/service` wires the worker to `AiJobs.generateStructured` and supplies a synchronous priority hook that returns normal priority for this release. Do not introduce a reverse dependency from a concept package to the service. Register definitions and handlers before sealing Properties and starting jobs.

Reuse the `@accomplice/ai` task IDs `conversation-properties` (fast) and `conversation-summary` (stronger). These are the persisted route keys for the issue's `conversation_properties` and `conversation_summary`; do not duplicate routes, rename stored keys, or overwrite user choices. The short task returns five fields in one call and publishes them atomically. Summary runs independently; a failure in either task does not clear the other's committed results.

### Detailed design

#### Definitions and storage

| Name | Kind | Meaning | May be empty after generation? |
| --- | --- | --- | --- |
| `title` | Text | Short subject of the conversation | No |
| `summary` | Text | Running account of the ask, decisions, and open points | No |
| `state` | Text | One line on where the conversation stands | No |
| `mover` | Multiple participant references | Who is moving the conversation forward | Yes |
| `outcome` | Text | What the conversation is trying to achieve | Yes |
| `progress` | Text | What has happened toward that outcome | Yes |

All six definitions are model-origin, shared, and non-correctable. Key them by the viewer-row item identity, not the shared conversation ID. Reuse the shared value slots, computation sequence, `property_provenance`, `supporting_material`, and FTS5 catalog from #6. Extend model details with a versioned conversation provenance shape: `promptVersion` and ordered `messagesRead: [{ id, version }]` plus task, provider, model, profile ID, and profile revision. Reuse Properties' `computedAt` for validated-result time. Keep existing model details readable. Link each message in coverage to versioned source support for invalidation. Record coverage from the exact request, not from timestamps or the current row at read time.

Separate the rule projection's dirty-cache visibility ref from the stable viewer-row visibility ref. The rule cache currently uses access loss for invalidation even on ordinary edits; it must not withdraw still-authorized generated results. Advance a generated-input freshness marker on visible changes, including changes outside the trimmed selection, but not on hidden-only writes or ordinary access confirmation renewals. Capture real supporting access epochs independently of that marker. Reuse material clocks keyed by row for freshness and the existing shared slots for the task's last accepted sequence. Do not add a second generated-value store.

Add a registration-scoped model batch writer in Properties. In a guarded job transaction, it validates all member results and references, accepts captured evidence with unchanged access epochs even if content versions changed for a stale result, and writes slots, provenance, support, FTS5 projections, and `property.changed` entries together. It must not silently recapture old inputs. Conversations also uses Properties for stale marking and withdrawal, not direct table writes. Reverse support identifies results that consumed lost material. `searchText` returns authorized current viewer-row refs. Index set values for the five text properties; pending and empty slots must not match. Remove an old index entry when a result becomes empty. Stale text may match only while its support is readable. Retired rows cannot match through old entries or an address redirect.

#### Recipe, prompts, and validation

1. In one writer-owned read snapshot, resolve the current row and source gate for the installation viewer. Select readable places, visible participant IDs and kinds, and live readable messages with author and original time in #13's deterministic order. Use the authorized author projection; represent unknown authors as unattributed. Do not load hidden message bodies, retired cohorts, deleted text, inaccessible author joins, or target content behind a link. Capture evidence for message content, row and grouping visibility, included places and participants, and reference targets. Access evidence and exact message coverage serve different purposes; do not treat extra support as text sent to the model.
2. Enforce a bounded input token budget using a deterministic conservative estimator. Reserve room for instructions, structured schema, repair suffix, and output. Test the fully serialized request, not just message bodies. Keep all messages if they fit. Otherwise reserve room for the start and the most recent end, keep whole messages where possible without duplicates, and emit chronological order with an omission marker. Bound oversized individual messages before packing, mark excerpts as partial, and record the ID and version of each message used even if excerpted. Bound place and participant metadata under the same budget. Only participant IDs supplied in the recipe qualify as movers. If no readable message content is available, do not call AI or manufacture an empty result; keep an uncomputed or withdrawn slot pending until a relevant change.
3. Give each task a versioned prompt. Treat source text as data, not instructions. The summary prompt directs the model to distinguish what was asked, decided, and left open, and to state when the supplied messages do not establish one of those points. Do not infer a decision from silence or invent progress. For unreadable linked work, summarize only what the supplied discussion says about it, with attribution; a link does not establish what happened at its target. The short prompt asks for a factual title and one-line state of the visible exchange even if there is no work to report. It directs the model to return `null` for outcome or progress when the input does not establish it, and `[]` when the input does not identify a mover.
4. Request strict structured output with Zod. Summary requires `{ summary }` with bounded nonblank text. Short output requires every key in `{ title, state, mover, outcome, progress }`. `title` and `state` require bounded nonblank single-line text. `outcome` and `progress` each require bounded nonblank text or explicit `null`; `mover` requires an array of unique participant IDs from the captured recipe, or `[]`. Map the explicit absences to `empty` with model provenance. Missing keys, blank strings, `null` in any other field, and unknown mover IDs are invalid, not absence. Use a provider-compatible structural schema and local checks for constraints the provider cannot express. Validate inside the AI attempt so bad output is recorded and can use the existing bounded repair/retry path. A failed or partial batch publishes nothing.

For example, on a visible exchange consisting only of greetings, the short task can return title `Greetings`, state `Participants exchanged greetings`, mover `[]`, outcome `null`, and progress `null`. The API reports three computed empty slots, not pending ones. This is a mapping fixture, not proof that a model will generate those specific words.

#### Freshness, jobs, and access changes

- Define two durable obligation types keyed by viewer-row identity and task. Payloads contain the opaque row identity only. Reconcile affected rows from before/after topology in the source writer transaction, without waiting for a GET. New, edited, or deleted visible messages, membership and visibility changes, relevant place or author evidence changes, and merges or splits update markers and enqueue or retire obligations in that transaction. Use #13's affected scopes rather than a full installation scan per edit. Coalesce equivalent work; a new row gets both obligations.
- Put defaults in `packages/conversations/src/tuning.ts`: `pauseMs = 60_000`, `maxWaitMs = 600_000`. A window becomes eligible at `min(lastTrigger + pauseMs, firstTrigger + maxWaitMs)`. Edits move the pause, not the cap. After a claim, later changes open or update one successor window. The per-key gate holds it until the running call settles, even if the lease expires. Maximum wait bounds postponement by activity, not provider admission, rate limits, setup, retries, or call duration. Use the service priority hook at enqueue without placing model work in the live ingestion class.
- Recheck current row identity, attempt ownership, supporting access epochs, and the source gate before dispatch, including after admission waits and before every repair or retry. Park existing work while the gate is held or expired. Reopening wakes only those parked jobs; it does not enqueue new generation. Record every dispatched call in the existing AI usage ledger, including invalid outputs and results that will not publish. Missing configuration parks the job on the per-route `needs setup` reason; a route change uses AI's durable wakeup. An uncomputed or withdrawn slot remains pending. A still-authorized prior result keeps its current freshness status; setup does not create a computed absence or withdraw an existing result.
- Publish through `commitIfCurrent`. If the attempt lost its lease, the row retired, any supporting access was lost or its epoch changed, or an equal or newer result already committed for the row/task, publish nothing. A loss followed by gain does not restore an earlier result. If access and ownership hold but the visible-input marker or captured versions changed, publish stale if the batch displaces nothing newer, and preserve or enqueue a successor in the same transaction. Otherwise publish fresh. A stale mover must still be readable and must have been in the captured row; a fresh mover must also belong to the current row. Do not follow address redirects when publishing.
- On merge or split, the continuing row keeps its prior permitted results marked stale, including when still-readable messages move out of it. A new split identity starts pending. Do not copy results into new identities or from retired identities into a survivor. Removed membership alone changes freshness; deletion of a consumed message body withdraws its dependents through the CommonRecords deletion hook. If topology changes because supporting access was lost, withdrawal wins over stale retention.
- In the access-change transaction withdraw affected results and readable provenance, remove their FTS5 projections, record the changes, and retain only opaque recovery hints. A gain schedules fresh work; it does not restore old content. The Slack source gate indicates whether the connection is live, not whether stored content is permitted. During a hold, API and search still return last-known permitted messages and generated properties; the existing source health state shows that Slack is reconnecting. Enforce the gate and its deadline at AI admission. A revocation that occurs while offline takes effect at the first validation after wake. Follow-up review: [#61](https://github.com/markdstafford/accomplice/issues/61).
- Seed existing current rows on upgrade in bounded, restartable batches through idempotent startup reconciliation and the existing job store. Seed authorized current rows missing results and obligations without replacing pending, newer, or blocked work or resetting deadlines. Do not seed from retired addresses or wait for a GET. Keep older rule and AI data readable; migration of rule-cache support must fail closed until reconciled. Dispatch only once the row's seed and visibility prerequisites hold.

#### API and live change contract

`GET /v1/conversations/:address?properties=generated` adds all six slots under `row.properties` in `packages/contract/src/conversations.ts`. Regenerate OpenAPI and expose the query through the typed SDK. Requests without the query retain the legacy shape because the existing SDK rejects unknown fields. New conversation consumers and the acceptance demo request the extended projection. Validate responses against the requested projection. A new SDK using the legacy projection still works against an older service. Existing rule properties and the `choices` payload do not change.

| State | Applies to | Payload | Freshness |
| --- | --- | --- | --- |
| `pending` | All six slots | No `value` or `provenance` | `stale: false` |
| `set` | All six slots | Nonblank text or nonempty `{ itemKind: 'participant', itemId }` list; model provenance | `stale: boolean` |
| `empty` | `mover`, `outcome`, `progress` only | No `value`; model provenance for the computed absence | `stale: boolean` |

All six slot keys are required in the extended row. `stale` is a flag, not a fourth state. A withdrawn slot is indistinguishable from a never-computed slot. Model provenance includes origin, task, provider, model, profile ID and revision, prompt version, computation time, ordered covered message IDs and versions, and readable support needed to explain the result. Do not serialize internal keys, collection clocks, access epochs, recovery hints, denied refs, credentials, or prompts.

Keep installation bearer authorization, address validation, `no-store`, and current row/choices/not-found semantics. Missing and inaccessible addresses still share the same 404. Malformed request parameters, unauthorized requests, and unavailable storage use existing errors. A bad AI response or unconfigured route is not an HTTP error for an otherwise readable row. Keep the existing publication permit and recheck permissions so a response prepared before withdrawal cannot be admitted afterward.

Emit identifier-only `property.changed` entries in the transaction for each meaningful result, provenance, freshness, or withdrawal change. Supply a withdrawal or safe resnapshot signal when a live consumer could retain denied data, and require the consumer to discard it before reading the current projection. Feed the existing live projection path when a conversation provider is present. Do not add a saved view or replay generated text through SSE.

### Security, privacy, and compliance

Authorize recipe material at capture, provider admission, and commit. Authorize effective results again at API and search publication. Order checks against writer commits using existing fences. A provider call admitted before revocation cannot be recalled; if it finishes after loss, its result cannot be persisted or exposed. Never dispatch a repair with revoked inputs. Treat provenance as sensitive and keep prompts, source text, and provider error bodies out of jobs and logs. Use the configured route and existing credential controls, bound search parameters, and render model text as plain text. Withdrawal governs readable data and current index entries, not forensic erasure from backups or SQLite free pages.

### Observability

Use job events and per-task/profile-revision usage. Track attempts, repairs, setup blocks, admission and queue latency, stale arrivals, superseded results, and access discards with fixed outcome codes, not source or provider content. Queue age and exhausted attempts help diagnose stuck work; a setup block or access discard is not an operational failure. No new alerting infrastructure is required.

### Testing plan

- Unit-test ordering, deterministic trimming, oversized messages, visible-only inputs, exact coverage, and full request budget accounting. Test task and row key isolation, malformed or partial output, duplicate or out-of-row movers, and explicit absences. Use a greetings fixture to verify that valid `null` outcome and progress and `[]` mover become provenance-bearing empty slots, while missing keys, blank strings, and disallowed nulls fail validation.
- Capture the serialized `conversation-summary` request with the scripted model. Snapshot the versioned prompt and verify that it calls for the ask, decisions, and open points, requires grounding solely in supplied messages, and forbids unsupported claims about linked content. Assert that default resolution uses the stronger profile. In the Amp fixture, assert that only the authorized Slack messages and their reference are sent, and no request is made to fetch Amp content. A scripted response verifies transport, validation, and persistence, not summary quality. Separately review actual output on synthetic decision, no-decision, and link-only examples with an approved configured model outside CI. Compare each summary to the supplied messages for omitted asks or open points and invented decisions or external facts.
- Use a fake clock and held response to prove one generation per task after ten messages in a burst, two when split by a qualifying pause, and eligibility at maximum wait during continuous activity. Changes during the held call create a successor without overlap. Verify stale-on-arrival publication and pending refresh, and reject expired or superseded results.
- Exercise same-transaction stale marking, source deletion, access withdrawal, and FTS5 removal, including set-to-empty replacement. Test early edits and edits to omitted messages, hidden places, loss during a held call followed by regain, and merge/split continuity. Verify that hidden text never reaches the provider and withdrawn results and provenance do not escape through API or search. A hold and reopening without input changes preserve all saved slots and create no generation jobs. Reads during the hold retain messages and results; AI waits until the gate opens.
- Through the emitted `apps/service` with fake Slack, a controlled work clock, and a scripted model, read `GET /v1/conversations/:address?properties=generated` from initial pending through fresh, stale, withdrawal, and refresh. Assert exact coverage and usage, setup blocking and wakeup, change-log entries, the legacy plain GET with the old decoder, and unchanged choices/not-found behavior. Restart during a pending window to verify recovery without duplicates. Use synthetic records, bounded waits, and single-writer fixtures.

### Alternatives considered

One computer per property fits the default Properties API but makes five fast calls per short refresh and can mix revisions within the batch. One task for all six is simpler to schedule but sends every estimate to the stronger profile or downgrades the running summary. Two tasks preserve routing and let the five short properties share a recipe and commit. Generating on read would simplify seeding but would miss unread rows and tie user latency to model availability.

### Risks

- **Confusing a dirty rule cache with lost access:** Ordinary edits would withdraw results instead of marking them stale. Test rule refresh and generated retention together, including a split without permission loss.
- **Mistaking trimmed coverage for a complete record:** Persist exact coverage and leave compaction decisions to lifecycle.
- **Breaking strict legacy decoders:** Keep the plain response unchanged and test both projections. Document the query in the SDK and the acceptance demo.
- **Model claims exceeding supplied evidence:** Test the prompt and transmitted data in CI and review actual model output on synthetic fixtures outside CI; neither output validation nor a scripted fake measures factual quality.
- **Large imports or busy threads:** Bound seeding and recipe size, keep remote calls out of writer transactions, and reuse provider admission limits and per-key serialization.

## Task list

The first story is the first landing slice. The later stories add summary, verify access withdrawal and search end to end, and expose the API. The first slice already enforces authorization; deferring end-to-end tests does not defer that invariant. This task list is planning output only.

- [ ] **Story: Generate and refresh the short properties**
  - [ ] **Task: Register generated definitions and provenance**
    - **Description**: Register the six definitions in `generated/definitions.ts` and extend model provenance without breaking existing records.
    - **Acceptance criteria**:
      - [ ] All six definitions are shared, model-origin, non-correctable, and keyed by viewer row; mover is a multiple participant reference.
      - [ ] Provenance round-trips prompt version, ordered message IDs and versions, computation time, and pinned model route details.
    - **Dependencies**: Properties and conversations prerequisites (#6, #13).
  - [ ] **Task: Build the visible-input recipe and short output validator**
    - **Description**: Build `generated/recipe.ts` with a deterministic budget and implement the versioned short prompt and Zod schema.
    - **Acceptance criteria**:
      - [ ] Tests prove ordering, exact coverage, bounded head/tail trimming, and exclusion of hidden and deleted bodies.
      - [ ] Missing keys, blank text, disallowed nulls, and duplicate or out-of-row mover IDs fail validation and do not publish a partial batch.
      - [ ] A greetings fixture with `null` outcome and progress and `[]` mover maps all three to `empty` with model provenance. Title and state are `set`.
    - **Dependencies**: Task: Register generated definitions and provenance.
  - [ ] **Task: Reconcile viewer-row freshness and access**
    - **Description**: Separate rule-cache invalidation from row access and wire durable triggers, targeted withdrawal, and bounded startup reconciliation.
    - **Acceptance criteria**:
      - [ ] Membership, message writes, visibility changes, merges, and splits enqueue affected keys without a GET. Hidden-only changes do not retrigger an unchanged recipe.
      - [ ] Authorized continuing rows retain stale results and new split identities start pending. Loss of consumed material withdraws results in the source transaction.
      - [ ] Restart reconciliation preserves newer or blocked work and debounce deadlines.
    - **Dependencies**: Task: Register generated definitions and provenance; change log and jobs (#3).
  - [ ] **Task: Route and conditionally commit the short batch**
    - **Description**: Run one fast-task job per row using service priority and AI admission, and publish the batch through a registration-scoped Properties writer.
    - **Acceptance criteria**:
      - [ ] Key and fake-clock tests prove the pause, cap, one-versus-two burst counts, and one successor without overlap during an active call.
      - [ ] A changed-input result commits stale with a refresh pending only if still authorized and not superseded. A lost lease, lost access, or newer accepted result prevents publication.
      - [ ] Setup blocks without creating an empty result; repairs, failures, and successful calls record usage against the task and actual profile revision.
    - **Dependencies**: Task: Build the visible-input recipe and short output validator; Task: Reconcile viewer-row freshness and access; AI configuration (#7).
- [ ] **Story: Preserve the running summary and its search evidence**
  - [ ] **Task: Add the stronger summary task**
    - **Description**: Reuse the recipe and scheduler for `conversation-summary`, with its own Zod output, versioned prompt, and durable obligation.
    - **Acceptance criteria**:
      - [ ] The test captures the serialized request and verifies default stronger-profile resolution and a versioned prompt that distinguishes asks, decisions, and open points and requires grounding in supplied messages.
      - [ ] The Amp fixture sends only readable Slack input, including the reference, and fetches no Amp content. The summary records exactly the supplied message versions.
      - [ ] A failure in either task leaves the other's committed results intact. Actual summary quality is checked separately on synthetic examples outside CI, not inferred from the fake response.
    - **Dependencies**: Task: Route and conditionally commit the short batch.
  - [ ] **Task: Verify search and access withdrawal**
    - **Description**: Reuse the Properties FTS5 catalog and verify generated text against current access and recorded support.
    - **Acceptance criteria**:
      - [ ] Set text slots index transactionally. Pending, empty, and withdrawn slots cannot match. A permitted stale result can match; replacing set text with an empty result removes its old match.
      - [ ] Revoking a message the summary used removes the old payload, provenance, and search match in the access transaction. Loss mid-call prevents publication, even after regain.
      - [ ] For a row spanning public and private places, the public-only viewer gets public-only results and the fake model receives no private text. Deleting a consumed body cannot leave an old search match.
    - **Dependencies**: Task: Add the stronger summary task; Task: Reconcile viewer-row freshness and access.
- [ ] **Story: Expose generated results to conversation consumers**
  - [ ] **Task: Extend the row contract and change delivery**
    - **Description**: Expose the generated projection and authorized provenance through the existing GET and publish identifier-only change-log invalidations.
    - **Acceptance criteria**:
      - [ ] `?properties=generated` returns all six slots. Pending never includes prior payload or provenance. Only mover, outcome, and progress accept `empty`, with provenance and a stale flag but no value.
      - [ ] Plain GET remains compatible with the strict legacy decoder; choices and not-found behavior are unchanged. Responses are `no-store` and pass current authorization checks.
      - [ ] Each effective change records a log entry, and withdrawal signals cannot replay old generated text.
    - **Dependencies**: Task: Verify search and access withdrawal.
  - [ ] **Task: Prove the Slack-to-API flow**
    - **Description**: Drive fake Slack, a controlled clock, and scripted AI through the emitted service and its writer.
    - **Acceptance criteria**:
      - [ ] Ten stored thread messages produce one generation per task after the final pause; the same ten with a qualifying pause produce two per task. The generated GET returns states and exact provenance with matching change-log entries.
      - [ ] Setup and restart preserve work. A revoked summary returns pending immediately, then returns a new result from the remaining readable inputs.
    - **Dependencies**: Task: Extend the row contract and change delivery.
  - [ ] **Task: Document the property registry and generated flow**
    - **Description**: Update `context-agent/wiki/property-schema.md` and `context-agent/wiki/code-map.md`, and record the row freshness/access distinction and extended API projection with the conversation notes.
    - **Acceptance criteria**:
      - [ ] The registry lists all six definitions, identifies which slots may be empty, and distinguishes outcome from #16's outcome status.
      - [ ] The code map links the recipe, jobs, writer composition, Properties and search, contract, and integration tests. The API notes give the exact demo request and explain the legacy projection.
    - **Dependencies**: Task: Extend the row contract and change delivery.
