---
created: 2026-11-29
last_updated: 2026-11-29
status: complete
issue: 6
specced_by: autocatalyst
---
# Properties core: values, provenance, freshness, and withdrawal

## What

Accomplice gains a common way to define properties on any kind of item. Each property says what it can hold, where it comes from, and whether it is shared or personal. A value can be not yet known, confirmed empty, or set. Accomplice can keep a permitted result marked stale while it refreshes and keep a user's correction beside the result without replacing it.

This is a service foundation. It ships no conversation, participant, or topic properties and adds no client features. A test-only item kind demonstrates the contract.

## Why

A missing answer and a confirmed absence mean different things. So do an answer that needs refreshing and one the user is no longer allowed to see. Concepts need to make those distinctions consistently, explain where each result came from, and avoid losing follow-up work when the service stops.

## Personas

- **Priya: product manager** — Needs judgments she can trust and correct while the underlying discussions keep changing.
- **Enzo: engineering manager** — Needs summaries and explanations to reflect only material he can currently see.

## Narratives

### A judgment changes during a busy discussion

Several edits arrive in quick succession. Priya can still read the last permitted summary, marked stale. Once the edits pause, Accomplice generates one new summary rather than one for every edit. If another edit arrives during generation, the result can still be useful, but it is marked stale and a refresh remains due.

Priya has corrected a separate judgment on the item. Her choice still wins when the computed judgment changes, and the permitted computed judgment remains available for an explanation. If she temporarily loses access to the item she selected in the correction, the correction is hidden, not dropped. Clearing it herself returns control to the permitted computed state.

### Access changes while work is in flight

Enzo loses access to a message behind a summary. The summary and a rule judgment derived from it become pending together. A search for wording unique to the withdrawn summary no longer returns the item, and a generation that already read the removed message cannot publish it.

The service can compute again using what Enzo can still see. If he later regains access, Accomplice computes from current material rather than restoring the withdrawn derivation. If the service stops just after recording a change, its follow-up work is still queued after restart.

## User stories

**A judgment changes during a busy discussion**

- Priya can distinguish an unanswered property from one that has been confirmed empty.
- Priya can keep using a permitted stale structured value where the property allows it.
- Priya can get a refresh after a burst of edits without waiting indefinitely during continuous activity.
- Priya can keep a correction across recomputations and temporary access changes without exposing it while it is inaccessible.
- Priya can remove her correction and fall back to the permitted computed state.

**Access changes while work is in flight**

- Enzo can stop seeing a result as soon as access to material behind it is lost.
- Enzo can stop seeing judgments that depend on a withdrawn result, not just the first result in the chain.
- Enzo can search without matching withdrawn content, even if an old index entry survives.
- Enzo can regain a derived result through fresh computation, not restoration of the old content.
- Enzo can rely on follow-up work to survive a service restart.

## Goals

- Exercise all seven property kinds on one test-only item kind, including validation, the complete operations matrix, and multi-value grouping.
- With a fake clock, coalesce ten edits inside one debounce window into one model regeneration. An edit to a read input during generation produces `committed-stale` with exactly one refresh pending; an older computation cannot displace a later commit.
- Withdraw a model result and its dependent rule result in one revocation transaction, record a withdrawal event for each, and leave regeneration queued. An attempt that read the revoked input publishes no property effects.
- Keep both a correction and a computed result. Hide and re-expose the correction as its own permissions change, without rewriting the user's choice or restoring withdrawn derived content.
- Reject inaccessible search matches at query time even if an index row survives, and prove that downstream work survives a crash immediately after the value commit.

## Non-goals

- Concrete conversation, participant, topic, lifecycle, or attention properties (#11, #13, #15, #16, #17, #18); production AI routing and provenance acquisition (#7); source ingestion and permission detection (#9, #10).
- Property HTTP or streaming contracts, view execution, pinned previews (#21), or search UI.
- Correction lapse policy, proposed rule changes, user-defined properties, value history, embeddings, or shared-server tenancy.

## High-level requirements

- Current permissions take precedence over freshness, correction precedence, explanations, and indexing in both shared and personal storage.
- Write each value change and the work it triggers in the same transaction. Reuse the existing worker, queue, and change log.
- Concepts own property definitions, computations, and correction lapse. The properties package enforces the common rules and does not import downstream concepts.

## Design spec

Backend only. No screens, interactions, or visual components change. Future consumers receive distinct pending, empty, and set states, with staleness separate. A pending item may appear in a dedicated grouping bucket without being treated as a usable grouping value. This feature does not prescribe how those states look in a client.

## Tech spec

### Introduction and overview

Implement [Properties](../concepts/properties.md) in the per-user SQLite/Drizzle service from [ADR-004](../adrs/adr-004-persistence.md). Use [ADR-009](../adrs/adr-009-background-work.md) and the [change log and durable jobs feature (#3)](feature-change-log-durable-jobs-worker.md) for atomic enqueue and conditional publication. Follow [Visibility](../spec.md#visibility) and [Durability and recovery](../spec.md#durability-and-recovery). This feature blocks #9, #11, and #12; #7 will supply real model metadata.

A **material reference** is an opaque input identifier. A **value version** identifies every committed revision, including freshness changes. A property's **content version** identifies the effective input a computer can consume; a stale flag alone does not change it. An **access epoch** detects revocation even if access is regained before a job finishes. A **computation sequence** orders job triggers independently of these versions and wall-clock time.

### System design and architecture

```mermaid
flowchart LR
  Client[Mac client: unchanged] --> HTTP[Service API: unchanged]
  subgraph Writer[Service writer thread]
    Compose[Service composition] --> Owners[Concept owners and test fixtures]
    Compose --> P[Properties registry, reads, and writes]
    Owners --> P
    P --> J[Existing jobs and guards]
    J --> C[Registered computers]
    C --> P
    P --> S[Store transactions and change log]
    J --> S
    S --> DB[(Per-user SQLite and FTS5)]
  end
```

Replace the placeholder in `packages/properties` with definition and kind helpers, value storage and reads, material tracking, computer bindings, and indexing. The store migration glob already discovers package schemas; store does not import properties at runtime. `apps/service` composes registrations and cross-concept reactions on the writer thread before `jobs.start()`. Production registers no test item kinds or computers and adds no IPC operations.

```mermaid
sequenceDiagram
  participant O as Concept owner
  participant P as Properties / writer
  participant J as Jobs
  participant C as Computer
  O->>P: Report a material edit in the owner transaction
  P->>J: Enqueue keyed refresh with stale flag and event
  J->>C: Claim with computation sequence
  C->>P: Capture permitted inputs and evidence
  Note over C,P: Compute outside the write transaction
  O->>P: Report a newer edit or lost access
  C->>J: commitIfCurrent with captured evidence
  alt Lost access or superseded
    J-->>C: Reject without property effects
  else Still permitted
    J->>P: Commit result, provenance, index, event and follow-up
    J-->>C: Current, or stale with refresh pending
  end
```

### Detailed design

#### Definitions, kinds, and view helpers

Register item kinds, including referenced target kinds, before calling `defineProperty({ itemKind, name, kind, origin, scope, ... })`. Definitions are immutable after composition. Reject duplicates, unknown item or target kinds, repeated choice values or label declarations, and invalid options. Origins are `source | rule | model | user`; scopes are `shared | personal`. Use `correctable` on personal, non-user-origin properties. `staleUsableForViewOps` defaults to true for structured kinds; it cannot enable view operations for text.

| Kind | Zod schema for `set` | Filter | Sort | Group | Search |
| --- | --- | --- | --- | --- | --- |
| `choice` | Member of the declared ordered set | Yes | Declaration order | Yes | No |
| `labels` | Nonempty distinct members of the declared set | Yes | No | One per label | No |
| `flag` | Boolean | Yes | Yes | Yes | No |
| `reference` | Ref of the declared target kind; one ref or a nonempty distinct list as declared | By item | No | By item | By item name |
| `date` | Integer UTC epoch milliseconds in the supported date range | By range | Yes | By period | No |
| `number` | Finite JSON number | By range | Yes | By range | No |
| `text` | String | No | No | No | Yes |

Validate all persisted values. `false` and `0` are `set`; `empty` is explicit and has no value JSON. Use `empty` rather than an empty multi-value list. `operationsFor(definition)` returns capability modes as listed above. `usableFor(value, definition, operation)` returns false for unsupported operations, pending, and stale values that opt out. A usable empty value is an absence, not a scalar. Group helpers return every applicable membership, `empty` for usable confirmed-empty results, or `not-yet-known` for pending and stale opt-outs on groupable kinds. Non-groupable kinds have no grouping result.

#### Storage and migration

Define schemas under `packages/properties/src/schema/`. Use `TEXT` for identifiers and enums, checked `0/1` integers for flags, `INTEGER` for versions and UTC millisecond times, and validated JSON text. One database serves one user. Route each definition to one table and carry scope in keys that span tables.

| Relation | Keys, fields, and constraints |
| --- | --- |
| `property_values_shared`, `property_values_personal` | Key `(item_kind, item_id, property_name)`; `state`, `pending_reason`, `value_json`, `stale`, `value_version`, nullable `computed_at`, nullable `computation_seq`. State is `pending`, `empty`, or `set`; a pending reason is `never-computed` or `withdrawn`, present only for pending. Only set has value JSON; pending is not stale. Start committed value versions at 1. Keep the last committed computation sequence on withdrawal. |
| Authored slots | On personal rows, nullable `user_value_json`, `user_set_at`, and `user_note` hold a correction and its metadata; `user_set_at` identifies its presence. A user-origin definition uses the base slot. Store an access-suppression flag for each supported authored slot, default false. Suppression is visibility metadata, not a change to the authored choice, note, or time. |
| `property_provenance` | Key `(scope, property_ref, value_version, slot)` with `base` or `correction`; origin, validated origin details, and nullable `computed_at`. Source: source ID, record reference, last reported time. Rule: rule ID and version. Model: task, provider, model, profile ID and profile revision. User: set time and optional note. A withdrawn derived base has no readable prior origin details or computation time. |
| `supporting_material` | Foreign key to the matching provenance row; key adds material reference, role, observed version, and access epoch. Roles are `direct`, `inherited-access`, and `withdrawn-hint`. Index by material ref. A property read records both its exact `value_version` and the `content_version` used for freshness; an external read records its reported version. Inherited edges preserve access to the exact snapshot used. Hints are for recovery only, not readable provenance. |
| `material_state` | Key `material_ref`; nullable `current_version` until reported, `deleted`, `accessible`, `access_epoch`, and a property-only `content_version`. A property ref's `current_version` mirrors `value_version`. Hold tombstones and access fences even when no published value refers to them. |
| `property_text_fts` | FTS5 virtual table with searchable text and unindexed scope, property ref, value version, and projection kind. Maintain one current projection per scope/property. A companion relation holds optional name evidence keyed by projection identity and material ref, with reverse lookup. |

The common synchronous writer replaces current slot rows, updates clocks, maintains FTS, and emits events. Copy forward unchanged slot data and prune superseded versions; this is not a history feature. Withdrawal discards affected derived JSON and readable provenance, retaining only opaque recovery hints. It keeps suppressed authored JSON and provenance private and unindexed. Enforce cross-table slot and scope rules in the writer. Add forward migrations under `packages/store/migrations`, using SQL for FTS5 where needed. There is no backfill. Verify both an empty database and an upgrade with #3's durable rows intact.

#### Identifiers, writes, and reads

- Use one delimiter-safe builder for `property:<itemKind>:<itemId>:<name>`, the material ref and job key. Validate components and assembled job key against #3's bounds. Use stable type names `property.<itemKind>.<name>` with unambiguous lowercase components and validate the length. Treat external namespaced refs, such as `slack:message:<id>` and `rule:<ruleId>`, as opaque. Owners supply reported item visibility references for items and reference targets; do not add a generic item table.
- `writeSourceValue(tx, ...)` writes source-origin `empty` or `set` results with current authorized evidence and source provenance. Reject wrong-origin or stale-evidence writes. The source owner republishes from current records; properties does not fetch records. `setUserValue` and `clearUserValue` are the only ways to set, replace, or clear authored content. On a user-origin definition they write the base or clear it to confirmed empty. On a correctable property they write or remove the correction only. The owner calls `clearUserValue` when the correction lapses. Clearing a suppressed correction requires access to its owning item, not access to the old selected target.
- `readValue(tx, itemRef, name)` returns effective `{ state, pendingReason?, value?, stale, provenance }`. A permitted item with no result reads `pending/never-computed`. A permitted correction wins and is not stale because the base is stale. A still-present but inaccessible correction reads `pending/withdrawn` with no value or readable provenance; do not silently fall back to the computed value. A separately requested computed explanation independently checks base access and never exposes hidden correction content or withdrawn lineage. An independent permitted correction can still win over a withdrawn base. If the owning item is denied, expose neither slot.
- For a stored authored slot, check its own current item and target access and its suppression flag; do not require its original authoring epoch to match forever. A correction does not inherit the base's inputs. For derived values, check both current permissions and captured epochs, including the inherited evidence of exactly what was read. A read with denied or missing evidence fails closed even if cleanup has not run. Ordinary content version drift alone does not hide a permitted stale result.
- A computer reads effective state and payload through this package, not raw tables, timing, provenance notes, or the stale flag. Capture exact value version, content version, and access evidence in the same snapshot as the data. When consuming a permitted authored slot, capture current epochs, not its original authoring epochs. A computed value that used a user choice before revocation is therefore fenced even if the choice becomes visible again later.

#### Material updates, freshness, and withdrawal

`materialChanged(tx, ref, version)`, `materialDeleted(tx, ref)`, `materialAccessLost(tx, refs)`, and `materialAccessGained(tx, refs)` are synchronous owner APIs. External content versions are monotonic safe integers per ref; older or duplicate versions are ignored. Owners report both a version and current access before use. Content updates do not grant access. Deletion is terminal for the material identity in this slice; a recreated record has a new identity. Delete and access calls are unversioned authoritative transitions. Repeated calls in the same state are no-ops; callers must filter out-of-order source reports before calling. Advance the access epoch on loss or deletion, even with no published dependents; gain never rolls it back.

**One-hop freshness.** A new input version finds current direct computed dependencies by reverse lookup. Mark set or empty bases stale if not already stale, write an event for the flag transition, and enqueue each applicable refresh on every newer input version, even if already stale. This lets the debounce follow the latest edit. For property inputs, both this lookup's trigger and the commit guard use `content_version`. Advance it when the effective state, payload, or consumed input lineage changes on publication or authored set/clear or visibility change. Compare direct evidence by input content version and access evidence by refs and epochs, not by exact property row revisions. A hidden base update, timestamp/note-only change, or stale-only flag flip still gets its required `value_version` and event but does not change the effective content version. Do not walk the dependency graph on an edit or use a generic change-log subscriber to repeat material invalidation. Reject a new cycle in the active direct property dependency graph before publication.

**Loss or deletion.** Update material access first. Find affected live slots through direct and inherited evidence, then walk reverse property edges with a worklist and a visited set. Clear affected derived slots to `pending/withdrawn`; suppress affected authored slots without changing their content, provenance, or authoring time. Recheck both slots if necessary. Bump the affected property's access epoch and follow its reverse edges even if an independent correction remains visible. Refresh or remove affected FTS projections so withdrawn content and names are absent. Write one `withdrawal: true` event per changed property, enqueue applicable recomputations, and commit all effects together. Apply to both scopes. Deletion follows this withdrawal path, not stale-only invalidation.

**Gain.** For nondeleted material, grant current access, then check affected live supports and withdrawal hints. Mark still-present affected computed bases stale and enqueue; withdrawn derived bases stay pending and enqueue without restoring old JSON. Replace hints on successful recomputation. For a suppressed authored slot, clear suppression only once all its own current item and target checks pass and the slot is still present. Re-expose the unchanged choice and update projections and the value-change event in the same transaction. This is a visibility change, not a new user write. Any withdrawn derivation of the choice still needs fresh computation. Deleted targets, a second denied input, or an explicit clear prevent reappearance. Duplicate gains are no-ops.

**Initial work and dynamic inputs.** Owners may enqueue initial rule/model jobs. If new material did not appear in the previous read set, report a versioned collection or policy reference, or enqueue explicitly in the owner transaction. Do the same for first-generation visibility changes with no committed support graph. A job that read the subsequently revoked input is still fenced. Source owners may attach a durable refresh through the change handler; user-origin values and corrections are not automatically regenerated. An access failure is not evidence of an empty result.

#### Computers and conditional publication

`registerComputer({ itemKind, name, compute, priority?, priorityClass? })` binds one computer to a rule or model definition. The computer receives `itemRef`, an abort signal, and a scoped read context. Authorized reads record every material ref, observed version, and epoch, including the target item's visibility, rules, policy, collections, and referenced targets. Denied reads throw a fixed access error before exposing content. Memoize repeat reads within an attempt or reject inconsistent repeats. Close the context before publication. The computer returns validated `empty` or `set` and origin metadata, not a direct write. Future providers use `ctx.call` outside the write transaction; tests use synthetic data.

Register one durable job type per computer. Payloads carry identifiers only, and keys are exactly `property:<itemKind>:<itemId>:<name>`. Add an opt-in deterministic `keyFor(parsedPayload)` policy to #3 so per-definition types can use these keys without changing the default type-prefix rule. Validate exact keys at enqueue and recovery, reserve the `property:` namespace for this family, and reject a mismatch before merging with another type's obligation. Expose the claimed row's existing `lastTriggerSeq` as immutable job context metadata. Neither extension needs a jobs schema change.

The owning concept chooses a rule computer's fixed job class through `priorityClass`: `user-visible` by default, or `live` explicitly for immediate rule work. Both classes use zero debounce for rules. Model computers use `user-visible` with tunable debounce and maximum wait, initially 2 and 15 seconds respectively in the properties tuning module. Reject unsupported class selections. Registration `priority` sets the default base priority; an enqueue can raise the base priority within #3's bounds and merge rules, but cannot change the class. To do and high-importance refreshes use `user-visible` scheduling except for rules explicitly registered `live`; the owner can boost those items against peers within their class. Maximum wait caps postponement by debounce, not admission, retry, or lease delays. Retry only replayable computation with bounded attempts.

Publish only through `ctx.commitIfCurrent`, with #3's lease check followed by these read-only guards:

1. `accessIntact`: the owning item and all direct and inherited reads remain accessible, not deleted, and on their captured access epochs. Fence the target property's access epoch as well. Loss followed by gain is still rejection for the old attempt.
2. `notSuperseded`: the claimed trigger sequence is not older than the last committed computation sequence. Staleness or correction changes do not advance this computation sequence.
3. `inputsUnchanged`: every direct external version and direct property **content** version still matches. An exact property `value_version` change alone does not invalidate an input. Inherited evidence is for access, not recursive version invalidation.

`committed-current` writes a nonstale result. `committed-stale` writes a permitted stale result and #3 keeps or creates exactly one pending successor in the same commit. Rejection writes no value, event, or index projection and does not remove a pending successor; jobs may record the attempt outcome. Validate and write all property effects in the callback. Do not add a second stale retry path.

#### Events and search

Register strict `property.changed` with item kind and ID in the subject and property name in `data`. Use the existing `withdrawal` flag. Every actual value-version change writes an event in the same transaction, including a stale transition, set/clear, suppression, and restored visibility. Payloads contain identifiers only, never value text, notes, provenance, or raw support refs. No-op reports and rejected commits emit no property event. `onValueChanged(itemKind, name, handler)` calls synchronous handlers with the same transaction and identifiers after the mutation is finalized. Handlers can enqueue, but cannot recursively write properties or do external work. An index, handler, or enqueue failure rolls back the transaction.

Index effective `set` text, including permitted stale text. Do not index hidden computed text, hidden corrections, pending or empty values, or explanations. Provide a reference-name projection seam: a later concept supplies names with access and version evidence, and refreshes projections transactionally with name changes. Remove affected name projections on revocation, even if only the name evidence was affected. Do not fall back to raw IDs as searchable names. There is no production name provider in this issue.

`searchText(tx, query, { itemKind })` uses parameterized FTS matching. Require the current value version and appropriate projection kind, and verify effective access with `readValue` before returning deduplicated item refs. Check current name versions and permission evidence as well for name matches. Return no snippets or scores from rejected rows. Blank queries return no results; malformed queries produce a fixed validation error. A surviving index entry cannot expose withdrawn content or a suppressed correction.

### Security, privacy, and compliance

No new HTTP authorization boundary. Apply current permissions independently to effective reads, explanations, compute reads, publication, and search. Only the service writer updates these tables. Validate data before writing, bind SQL parameters, and use the existing private database location. Treat values, notes, and evidence as sensitive. Withdrawal removes derived content from the live value and index; it is not forensic erasure of SQLite pages, WAL files, or backups. Suppressed authored content remains private in storage and unavailable through property consumers until permitted again.

### Observability

Use `property.changed` for durable facts and existing private job events for publication, stale, rejection, retry, or dead outcomes. Diagnostics use fixed codes and safe identifiers. Measure queue delay, stale publication frequency, and withdrawal fan-out in tests or private diagnostics. No telemetry backend or alerting service is added.

### Testing plan

Use Vitest unit tests for registration, Zod validation, identity encoding, and the capability and usability matrices. Use SQLite integration tests with one property of each kind on a test-only item, a fake clock, and barrier-controlled computers. Assert persisted values, provenance, support, index rows, log entries, queue state, and outcomes, not just call counts. Test the older-sequence guard with a seeded newer commit or guard fixture rather than bypassing the production key gate. Run the one-hop test with both a committed rule dependent and a rule attempt that read the model just before its stale flag flips; neither result becomes stale solely because of that flip. Then publish new model content or lineage and check both dependent invalidation and the in-flight version guard.

Test loss and gain for a correction with multiple required refs, an independent computed base, and a derived consumer. Check pending-withdrawn reads and no search or explanation of the correction while hidden; keep its exact payload, note and timestamp; restore only after all checks pass; never restore old derived data. Cover clear while hidden, permanent deletion, and a revoke/gain race against a computer. Exercise rollback and a surviving FTS row. Use the #3 emitted-service crash fixture pattern: hold claims, wait for post-commit acknowledgement, kill the process, reopen the database, find the downstream job still pending, then let it finish. No client E2E is needed.

### Alternatives considered

- **Clear on every edit.** Simpler, but loses useful permitted values and causes unnecessary changes in views. Keep stale retention for edits and immediate withdrawal for access loss.
- **Use the row version for freshness.** Simpler, but a stale-only flip would leave a committed dependent fresh and make an in-flight dependent stale. Use the content version for both paths, keeping the exact row version for provenance and indexing.
- **Clear corrections on revocation.** This silently ends user choices and bypasses owner lapse policy. Suppress visibility and fence derived consumers instead.
- **Use one `property` job type.** Fits the current key prefix but forces a common per-type scheduling policy. Keep per-definition types and add only the needed key and sequence hooks.

### Risks

- A large withdrawal can hold the single writer. Index reverse lookups, visit affected properties once, and test fan-in. Do not split one withdrawal across commits.
- Missing dependency capture can leak or miss a refresh. Keep reads behind the scoped context, require collection references for changing membership, and preserve access evidence for the exact consumed snapshot.
- Permission and deletion calls rely on authoritative owner ordering. Document this for #9/#10 and test that duplicate notifications and older content reports do not revive tombstones or grant access.
- If delivery splits, first land definitions, storage with provenance and supports, read/usability helpers, user values, and atomic events. Then land material state processing, jobs/guards, withdrawal, and FTS. Keep early computed fixtures isolated and do not enable production derived values before access checks and withdrawal are complete.

## Task list

- [ ] **Story: Define and read typed properties**
  - [ ] **Task: Register definitions and validate kinds**
    - **Description**: Build the registry, key builder, Zod schemas, and operation capability table.
    - **Acceptance criteria**:
      - [ ] Tests cover all seven kinds, every operation mode, wrong types, and the text restriction.
      - [ ] Registration rejects duplicate definitions, repeated values, unknown item or target kinds, and invalid options or identifiers.
    - **Dependencies**: None
  - [ ] **Task: Migrate property storage**
    - **Description**: Add shared/personal values, provenance, support, and material tables, including independent exact and content versions and authored suppression metadata.
    - **Acceptance criteria**:
      - [ ] Fresh and #3 upgrade databases migrate with keys, state checks, and reverse indexes; existing log and job rows survive.
      - [ ] Current rows correlate the correct scope, slot, versions, provenance, and support without keeping superseded payload history.
    - **Dependencies**: Register definitions and validate kinds; #3
  - [ ] **Task: Write source and user values atomically**
    - **Description**: Implement source writes, authored set/clear, revision updates, identifiers-only change entries, and same-transaction enqueue-only reactions.
    - **Acceptance criteria**:
      - [ ] Invalid or unauthorized writes change nothing. A permitted correction wins across recomputations; clearing it exposes only the permitted base.
      - [ ] Each actual mutation records an event; a failing reaction rolls back value, provenance, event, and job writes.
    - **Dependencies**: Migrate property storage
  - [ ] **Task: Read values, provenance, and grouping states**
    - **Description**: Implement guarded effective and computed reads, `usableFor`, and group helpers.
    - **Acceptance criteria**:
      - [ ] Reads distinguish both pending reasons, empty, and set. Table-driven usability tests cover stale opt-outs and unsupported operations. Multi-value grouping returns every membership and the correct absence bucket.
      - [ ] Denied support without cleanup still returns `pending/withdrawn`. A permitted correction does not disclose denied base provenance, and a denied correction is neither exposed nor silently replaced by the base.
    - **Dependencies**: Write source and user values atomically
- [ ] **Story: Refresh computed values without replacing newer work**
  - [ ] **Task: Extend the jobs key and sequence contracts**
    - **Description**: Add opt-in exact key validation and expose the immutable claimed trigger sequence.
    - **Acceptance criteria**:
      - [ ] Canonical keys work for per-definition types; payload/key mismatches, reserved-prefix misuse, and cross-type merges fail.
      - [ ] Existing type-prefix and recovery tests pass; a successor does not alter an older claim's sequence.
    - **Dependencies**: #3
  - [ ] **Task: Record material versions and one-hop staleness**
    - **Description**: Implement the edit API, reverse lookup, content clock, and a transaction-scoped refresh dispatch seam.
    - **Acceptance criteria**:
      - [ ] Older and duplicate edits do nothing; each new edit updates the direct refresh obligation, but only a stale flag transition records a stale event.
      - [ ] A model stale-only update advances its value version, not its content version, and leaves an already committed rule dependent unchanged. A change in effective content or consumed lineage invalidates that dependent.
    - **Dependencies**: Write source and user values atomically
  - [ ] **Task: Bind computers and fence publication**
    - **Description**: Register rule/model jobs, capture permitted evidence, use all three guards, and publish through the common writer.
    - **Acceptance criteria**:
      - [ ] Fake model output stores all required provenance. Invalid or inaccessible inputs or outputs publish nothing.
      - [ ] Ten edits coalesce; continuous edits reach maximum wait; rule jobs have zero debounce. Tests assert default `user-visible`, explicit rule `live`, invalid class rejection, and enqueue boost ordering without class changes.
      - [ ] An edit during generation commits stale with one successor. An older computation cannot displace a later commit. A rule running across a model's stale-only flip commits current with no refresh from that flip; a real content-version change fails its freshness guard.
    - **Dependencies**: Read values, provenance, and grouping states; Extend the jobs key and sequence contracts; Record material versions and one-hop staleness
- [ ] **Story: Withdraw inaccessible results and protect search**
  - [ ] **Task: Propagate withdrawal and reconcile access gain**
    - **Description**: Implement access epochs, deletion, the transactional reverse walk, authored suppression, recovery hints, and gain handling.
    - **Acceptance criteria**:
      - [ ] A model-to-rule chain across shared and personal tables becomes `pending/withdrawn` in one transaction with both withdrawal events and refreshes. Fan-in emits once per changed property.
      - [ ] A job spanning revocation, including revoke then gain, publishes nothing. Old downstream lineage remains protected after an upstream replacement. Gain recomputes withdrawn derivations instead of restoring them.
      - [ ] Loss suppresses a correction without changing its stored choice, note, or time. Partial gain keeps it hidden; full gain re-exposes the exact correction without reusing withdrawn derivations. Clear while hidden and terminal deletion prevent reappearance.
    - **Dependencies**: Bind computers and fence publication
  - [ ] **Task: Maintain and guard full-text projections**
    - **Description**: Add the FTS5 migration, projections, optional reference-name seam, and guarded search.
    - **Acceptance criteria**:
      - [ ] Set text and permitted test-supplied names match; hidden computed text, suppressed corrections, and denied names never match. Full gain can rebuild a permitted correction projection without restoring any derived payload.
      - [ ] Withdrawal removes affected projections in the same transaction. An intentionally surviving row cannot match a withdrawn value or superseded version.
    - **Dependencies**: Propagate withdrawal and reconcile access gain
- [ ] **Story: Prove recovery and document the owner contract**
  - [ ] **Task: Prove service composition and crash recovery**
    - **Description**: Wire the registry in the writer composition and extend the emitted-service fixture with a downstream change handler.
    - **Acceptance criteria**:
      - [ ] Kill after a committed value change and before a downstream claim. On restart the job is still pending and completes after claims resume.
      - [ ] The test fixture exercises all seven kinds. Production exposes no fixture registration, new property IPC operation, or client API.
    - **Dependencies**: Maintain and guard full-text projections
  - [ ] **Task: Document property contracts and wiring**
    - **Description**: Update the code map; add the property definition page and owner guide. Record durable implementation decisions in `context-agent/decisions/` as needed.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/property-schema.md` explains its purpose and contains an empty table for item kind, name, kind, origin, scope, correctable, and stale usable.
      - [ ] `context-agent/wiki/code-map.md` covers definitions, storage, material state, computers and guards, withdrawal, reads, events, and FTS. `context-agent/wiki/properties.md` explains definitions, computer registration and priority, version and access reporting, correction suppression, and transaction-scoped reactions.
    - **Dependencies**: Prove service composition and crash recovery
