---
created: 2026-12-19
last_updated: 2026-12-19
status: approved
issue: 170
specced_by: autocatalyst
---
# Enhancement: Resolve participant membership per reader through joins and splits

## Audit

This audit describes the code and test assertions at `b3254bb`. It does not report a test run.

| Rule in scope | Existing code and coverage | Gap for #170 |
| --- | --- | --- |
| **Issue acceptance: a split preserves the original author and selected account.** | Sources keeps `source_messages.author` as the original `(sourceId, identifier)`; #141 gives that source account a stable local UUID. `packages/sources/src/records/writer.test.ts` checks uniqueness across connections and reuse on later observation. `packages/participants/src/projector.int.test.ts`, “current proof loss splits a visible participant synchronously while retaining separate settings and authors,” checks one stored author after proof access loss. “a newer identical proof advances the fence without replacing the proof or rotating membership” separately checks shared split history after the last proof is withdrawn. | Check all fixture messages and ADR-018 mention UUIDs after both split paths and after access regain. Assert no source-message writes in either path, and check the private split row in the trusted-proof withdrawal case. Do not change message storage or the writer. |
| **Issue acceptance: two readers can see different groupings without learning hidden evidence.** | `topology.ts` builds visible components from allowed accounts and allowed facts independently of shared components. `projector.ts` serves list/detail from visible views and rechecks proof support. The proof-loss case checks that one reader initially sees two IDs and sees one after a grant; it does not compare two concurrent reader fixtures or all response surfaces. `source-directory.int.test.ts` already exercises SDK list/detail, paging and a missing participant, but not hidden identity evidence. | Add the two-reader comparison and assert an unchanged denied-reader baseline, including conversation output and error bodies. Also narrow writer-side invalidation: `#reconcile` currently passes the whole candidate account set to author-change observers on a visible membership delta. A hidden edge can pull an otherwise unchanged account into that set and cause unrelated conversation or view work. |
| **Joining accounts: only trusted proof; contradictions stay unresolved; a relay is not identity.** | `trust.ts` and `joins.ts::resolveIdentity` enforce authority, kind, complete proof bundles, and conflict rules. `joins.test.ts` covers lookalikes, untrusted sources, hidden endpoints, incompatible kinds, authority actor keys, exclusive email ownership for the same assignment, unknown kinds, alternate paths, and transitive disagreement or relay veto. Names, matching email text, shared vendor/operator, and event correlation are not inputs that can establish identity. | Keep these rules. Exercise the point where a valid proof is available to one reader but not the other. Production Slack still has no registered same-actor authority; do not turn Slack profile or directory metadata into one. |
| **What survives a join: attribution, audit history, and the original choices.** | `topology.ts::sharedHistory` writes `participant_joins` and the account, participant and evidence associations. Existing projector tests distinguish shared `join`/`split` from a visibility-only split (only the original `join` remains), check a no-op proof replay, and exercise choice assignment and receipt replay. `ledger.ts` and `choices.ts` retain original anchors and assignments. The projector does not write source activities or messages. | Assert the shared split's before/after IDs, affected accounts and evidence associations alongside unchanged author and mention values. For access loss and regain, assert that shared audit history stays unchanged. |
| **Conflicting choices and choices when a join is not visible.** | `choices.ts::destination` returns `null` if any effective anchor lacks visible membership. `projector.ts` then excludes the choice from both effective values and `needsAssignment`. `resolveChoices` selects the latest label operation per label and the latest eligible importance operation. `joins.test.ts` covers precedence and a joined clear. The projector proof-loss case checks the winning and competing settings, restores VIP and separate importance after loss, and exposes a joined choice for assignment only while both destinations are visible. | Add a newer grant after loss for the same bound reader, without rewriting choices or manually assigning the joined choice. Assert that a pre-join choice follows its account and an unassigned choice spanning both accounts becomes eligible again only on rejoin. Cover the existing suppression when an anchor is hidden; this is a test gap, not a change to choice logic. Personal name/photo choices are not part of this slice. |
| **What a user sees: authorized values and explanations, no hidden joins or IDs.** | `canReadAccount`, `canReadFact`, `viewGraph`, and `Participants.#entry` limit visible accounts, current join summaries and judgment reasons. `allocateComponents` preserves unchanged IDs and restores exact retired sets; `joins.test.ts` covers both. The proof-replay test checks stable membership revision and the proof-loss test checks immediate withdrawal with jobs stopped. `conversationProperties` and `grouping/inputs.ts::readSide` already use the bound viewer's `visibleAuthor` and its support rather than shared participant IDs. | Cover the full denied-reader response and the visible conversation participant count. The public tie-break in `topology.ts::rankings` checks an activity's affected place but not the activity's own narrower `visibility`. A private activity in a readable place can therefore influence which public ID survives an otherwise visible join or split. Fence that ranking input. |
| **Sources and ADR-018: keep observed account identity separate from access and from grouping.** | `CommonRecords.evidence` admits versioned facts with `visibility.viewer` and optional place; existing source and projector tests cover loss, stale replay and idempotent refresh. #141's live test, “places a Slack reply while its author and mentioned account are unknown and gives no human or manager evidence,” covers identity anchors before profile enrichment. Existing Slack bodies are not proof that UUID Markdown mentions already ship: #145 owns translating selections into that format. | Use already-normalized synthetic Markdown with actual #141 account UUIDs to prove preservation. Do not infer a selection from text or a profile link, add access from a UUID, or change how sources deliver identity, access or message facts. |

**History interpretation for owner review:** The brief asks for the split to be recorded in history. This draft applies that requirement to a shared split when the last trusted proof is withdrawn. Under the [parent feature's identity and visibility contract](feature-participants.md#identity-trust-and-visibility), losing access to a still-valid proof splits only that reader's view and creates no shared history row by design. The original `join` remains the only shared history row through loss and regain. Confirm this distinction at human review; this draft does not add a reader-specific history ledger.

**Patch or replacement:** Patch existing writer-side projection and add regression coverage. Keep `resolveIdentity`, the projector, participant view tables, shared history, and choice ledger. No migration or upgrade work. Stop for a decision if the tests require replacing any of them.

## Parent feature

[Participants: identity, relationships, and importance](feature-participants.md) owns trusted identity, authorized views and account-anchored choices. [#141](enhancement-anchor-authors-mentions-and-places-to-source-identities.md) supplies stable account and place UUIDs. Follow [Participants](../concepts/participants.md), [Sources](../concepts/sources.md), and [ADR-018](../adrs/adr-018-account-references.md).

## What

A reader sees two accounts as one participant only while they can see the evidence that establishes the link. When the link no longer holds for that reader, the accounts separate without changing who authored any message or which source account a mention selected. Choices follow the accounts the reader acted on. A reader who never had the evidence sees no sign of a join.

## Why

Readers need to know who said what without inheriting someone else's permissions. A wrong or no-longer-visible grouping should not move a mention or a personal correction to the wrong account. This makes participant membership dependable for #149 and #156 without taking on their read or display work.

## User stories

- A reader without the supporting evidence sees separate participants and can read their permitted conversation without learning of another reader's join.
- A reader whose evidence is withdrawn can still attribute each message and mention to the original source account.
- A reader who regains access sees the joined participant again, with the same account-anchored choices applied under the existing precedence rules.

## Design changes

*(Added by design specs stage — delta on the parent feature.)*

No new UI, components, navigation or rendering. On existing surfaces the reader sees separate entries or one joined entry, and detail shows only its current authorized join summaries. Never show a hidden-join badge, redacted relationship, hidden count, or redirect from a retired or inaccessible ID. On loss, remove unsupported values and explanations in the committing transaction. Use the existing pending and needs-assignment states where applicable; do not add a new assignment flow or change how mention labels render.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `packages/participants/src/topology.ts` — derive the affected visible account set from the views already being changed; fence the existing public ID tie-break against narrower activity visibility.
- `packages/participants/src/projector.ts` — narrow existing membership-change invalidation to that visible delta. Keep the existing property refresh and writer hooks.
- `packages/participants/src/projector.int.test.ts` — extend the SQLite fixture for anchors, history, access transitions, and the fan-out and ranking regressions.
- `apps/service/src/participant-membership.test.ts` (new, in process) — compose real participant and conversation projections under two installation bindings and exercise participant response and error shapes. Extend the existing SDK test in `apps/service/src/sources/source-directory.int.test.ts` only to pin the generic missing-detail response; no new emitted-service case.
- `context-agent/wiki/participants.md` and `context-agent/wiki/code-map.md` — record reader keys, affected-account rules, and the distinction between shared history and visible membership changes.

### Changes

*(Added by tech specs stage — delta on the parent feature.)*

#### Reader and scope decision

A reader is an installation's authenticated local user, not a query parameter. `localViewer` (`'local'`) keys participant views, choices and `source_account_access`. For the bound Slack connection, an account is visible while the binding is allowed unless the local override denies it; an account from another connection needs an explicit local grant. Conversations pass the verified Slack `identity.slackUserId` to `visibleAuthor`, which requires the matching binding and author connection. Facts must match `fact.visibility.viewer` to `localViewer` or the bound Slack user, and any scoped place needs `source_place_access` for the fact's own viewer key. Message place access uses the bound Slack viewer. An account grant, a place grant and an authorized identity proof are distinct.

The two-reader guarantee is across two per-user services/databases under [ADR-003](../adrs/adr-003-service-topology.md) and [ADR-004](../adrs/adr-004-persistence.md). `local` has no cross-installation meaning. The proof fixture deliberately places a private fact in the denied reader's database to test the projector's gate, not to authorize copying hidden facts in production. Simultaneous readers in one service would require a different viewer and authorization model; that is a separate owner decision, not an implied extension of the `viewer` columns. Neither shared audit IDs nor installation-local UUIDs are cross-installation identifiers.

#141 is landed. #170 blocks #149 and #156 and can proceed alongside #145. Exclude manual join/split tools, personal name/photo editing, new trust authorities or source capabilities, batch reference resolution or labeling on read (#149), message-body storage and source message writer work (#147), and Slack translation (#145).

#### Writer-side patch

1. **Use the visible membership delta for invalidation.** Keep candidate discovery, shared reconciliation and private audit unchanged. When `reconcileTopology` already identifies changed or retired views, collect the union of accounts in their active predecessor sets and their changed successor sets. Use the sets already in memory; a changed surviving ID counts as changed even when a particular account retains that ID, and a retired or revoked account must still be represented in the before set. Deduplicate. Use that union, not the shared candidate walk, for the membership-triggered author notifications and reply-behavior withdrawal, including the membership branch that tests whether self changed. Leave standalone binding, directory, account-kind and first-discovery handling in place. Preserve proof-only support refreshes; do not send an author notification just because a proof changed or the shared audit advanced.
2. **Use only authorized activity to select a public ID.** In the existing public rank calculation, consider only activities by candidate accounts with readable affected places. If an activity supplies its own scope, also require the local or bound reader audience and current access to the activity's scoped place using that scope's viewer key. An activity with no explicit scope retains the existing affected-place check. Filter the activity query to candidate actors via the existing `source_activities_actor` index and use existing keyed place-access lookups; do not add a ranking pass, a workspace-wide scan, or any read-time work. Keep private rank, message ordering, creation-order and ID tie-breaks, and exact retired-ID reuse unchanged. An unchanged visible account set keeps its revision; a changed or reactivated view gets a new one.
3. **Keep existing withdrawal and publication boundaries.** A visibility change repairs current proofs, membership and affected properties in the same transaction, before background recomputation. Loss of the last *visible* proof splits that reader's view even if the shared join is still valid. Withdrawal of the last *trusted* proof records one private shared split; another valid proof or path prevents a split, and stale or identical replays do not add history. Existing choices continue to use the same ledger, precedence and eligibility rules. No split, join or access repair writes to source messages, activities or mention targets.

No new endpoint, payload, data model, job, or external I/O. Keep the same not-found response for foreign, retired, inaccessible and nonexistent valid IDs; don't return a membership conflict for a target the reader cannot see. Use existing private diagnostics only. Do not add public events, hints, proofs, raw audit IDs, or logs of names, account IDs, mentions or fact contents.

#### Read and timing guardrails

Do not change `packages/sources` account or message writes (`writer.account()`, `writer.message()`, `source_messages`), service snapshot/view reads, or their 25 ms work budget. If any of those changes proves necessary, stop and ask the owner before proceeding. Keep the writer patch bounded to affected components and indexed support/access lookups. Do not add a publish on first message, per-message participant recomputation, or any trigger that dirties views more often than today.

Keep these existing emitted integration checks and their waits/timeouts intact:

- `apps/service/src/sources/source-live-recovery.int.test.ts`, “receipts the sparse #124 locale change without resetting All”: after `EvRich`, the reply row alone is not readiness. Observe its new author singleton and `viewSettled` in one committed read before issuing the single successful private preview. Keep the later intentional 503 assertion during the held gate. Do not retry the preview to hide the race.
- `apps/service/src/sources/source-generated.int.test.ts`, “unused place metadata and omitted directory resolution are independent zero-call refreshes”: wait for existing directory projection; verify omitted-author resolution does no extra model work and selected-author publication notifies generated work.
- `apps/service/src/sources/source-history-import.int.test.ts`, “emitted service imports the 12-place workspace newest first, resumes the exact held page, and retrieves originals”: preserve both fresh and resumed import phases as the existing check against contention.

#### Testing plan

In both split cases, seed messages by both accounts, with normalized Markdown mentions selecting each account's actual UUID (`accomplice://accounts/<uuid>`). Reuse a fixture helper to snapshot every message's stored ID, original author tuple, resolved source account UUID, exact body, and every mention destination before the join. Check both the snapshot and that no `source_messages` row was inserted, updated, or deleted during the transition. Observe writes in the test fixture so a rewrite to the same value cannot pass on equality alone; also assert no source-message change events. Do not add production instrumentation.

| File and case | Required assertions |
| --- | --- |
| `packages/participants/src/projector.int.test.ts` — **withdraws the last trusted proof without rewriting authors or selected accounts** | After last-proof withdrawal, assert exact equality to the message snapshot and no source-message writes or change events. Check separate participant attribution and one private `split` row with before/after shared IDs, both affected account IDs and links to the retired proof evidence. Replay the withdrawal and assert no duplicate history. |
| `packages/participants/src/projector.int.test.ts` — **splits on proof access loss and rejoins on a newer grant with the same choices** | Keep both accounts and the conversation place readable. Toggle only the proof-place grant for the same bound reader, leaving jobs held across the commits. Assert exact equality to the same message snapshot and no source-message writes or change events immediately after the access-loss split and again after the accepted newer grant rejoins the accounts. Check joined → separate → joined, a stale grant cannot reopen access, and each visible topology transition updates revisions as specified. A pre-join VIP follows only its anchor on split; conflicting importance settings separate and recombine by precedence. A joined choice with two visible anchors needs assignment on split and becomes eligible again on rejoin without a ledger write. In a separate assertion, cover existing suppression when an anchor is hidden. After both the loss and regain commits, assert shared history still contains only the original `join`, with no new shared `split` or `join` row. |
| `packages/participants/src/projector.int.test.ts` — **does not invalidate an author reached only through a hidden edge**; **does not rank a public ID by hidden activity in a readable place** | For the first case, combine a visible A–B change with a hidden candidate edge to C. Assert one existing notification for the changed visible members, none for C, and unchanged C membership/revision and choice results. Also check that a hidden-only join emits no author notification. For ranking, make the only earlier activity private to another reader or an inaccessible scoped place even though its affected place is readable. It must not choose the survivor; a readable counterpart is the positive control. |
| `apps/service/src/participant-membership.test.ts` — **shows a join to the allowed reader and no trace to the denied reader** | Bind two in-memory installations to different Slack IDs. Admit both accounts and identical readable message content in each. Only the allowed reader can read the separately scoped proof place. Take the denied reader's baseline before adding evidence; then assert the allowed reader shows one participant, one authorized proof summary and one conversation participant, while the denied reader still shows two. Compare the denied reader's list pages, detail, counts, IDs, revisions, judgments, explanations and existing conversation properties to its own baseline, not the other installation's random IDs. Feed the real `Participants.visibleAuthor` to the existing `Conversations` composition and use its existing resolution path, not a stub returning expected participants. Check no proof-only IDs, hidden rows, summary placeholders or invalidations appear. Probe an actual private join/audit ID and the other installation's view ID against an unknown valid UUID; detail and mutation must return the same generic `404 not_found` shape as their respective missing-ID controls. A stale revision on a still-visible target remains the existing conflict. |
| `apps/service/src/sources/source-directory.int.test.ts` — **emitted participants refresh the directory and replay VIP corrections through the SDK** | Extend the existing missing-detail check to assert the generic wire status/code/message. Reuse the current request and fixture, without adding a restart or a wait. |

Use commit barriers, held jobs and tiny synthetic fixtures. No new subprocess, provider call, sleep, or verification group. Estimated added test runtime: roughly **1–4 seconds per full CI run**, mostly in-process SQLite setup; not measured and not a test timeout. During implementation run `pnpm verify`, report any groups that could not run and why, and compare test durations against baseline without relaxing deadlines.

#### Alternatives and risks

Filtering shared participants at read time can disclose shared grouping and IDs and adds work to the read path. A new multi-reader service model solves a different problem. Rewriting messages to track the current participant would destroy the historical selection. Keep separate authorized views and source anchors instead. The main regression risks are stale attribution after loss and excessive invalidation through hidden candidates; test both at the writer boundary and keep the existing preview/publication gates. If a leak cannot be fixed within these bounds, bring the evidence to the owner rather than broadening the patch.

## Task list

*(Added by task decomposition stage. Planning only; this list does not authorize implementation.)*

- [ ] **Story: Keep author and choice history intact across a split**
  - [ ] **Task: Pin the shared split and source-anchor contract**
    - **Description**: Extend the existing projector fixture with normalized mentions and a last-proof withdrawal. Add reusable message snapshot and write assertions. Inspect source rows and private audit associations without changing the source writer.
    - **Acceptance criteria**:
      - [ ] `withdraws the last trusted proof without rewriting authors or selected accounts` checks every fixture message and selected account before join and after split, no source-message writes or change events, and exactly one correctly linked private split row.
      - [ ] Alternate proof and replay coverage still passes without loosening assertions.
    - **Dependencies**: None; #141 is landed.
  - [ ] **Task: Verify proof access loss and regain with anchored choices**
    - **Description**: Extend the same SQLite fixture with a proof-place loss and a newer grant for the same viewer. Reuse the message snapshot and write assertions and keep the choice ledger untouched through transitions.
    - **Acceptance criteria**:
      - [ ] `splits on proof access loss and rejoins on a newer grant with the same choices` proves immediate withdrawal, rejects a stale grant, and restores the correct choices on regain.
      - [ ] After the access-loss split and again after rejoin, every stored message ID, author tuple and account UUID, exact body, and mention destination matches the baseline; neither transition writes a source-message row or emits a source-message change event.
      - [ ] Shared history contains only the original `join` after both access transitions.
      - [ ] A joined choice is not applied to either split participant while ambiguous. Test that the existing suppression hides the choice entirely when an anchor is hidden, without changing choice logic.
    - **Dependencies**: Pin the shared split and source-anchor contract.

- [ ] **Story: Keep hidden evidence out of reader-visible membership**
  - [ ] **Task: Narrow membership invalidation and public ranking to visible inputs**
    - **Description**: Collect before/after account members from changed and retired visible views, narrow the current invalidation fan-out, and apply the scoped activity gate in the existing public rank calculation.
    - **Acceptance criteria**:
      - [ ] The hidden-edge fan-out and hidden-activity ranking cases pass with real writer callbacks and a visible positive control.
      - [ ] Scope remains indexed, with no new read query, first-message publish, or increase in view dirtying; source writers, trust policy and the 25 ms read budget are unchanged.
    - **Dependencies**: None.
  - [ ] **Task: Verify the denied reader's response against its no-proof baseline**
    - **Description**: Compose two in-process installations and exercise participant and conversation outputs with one denied and one allowed reader. Pin the existing emitted SDK missing-detail error without launching another service.
    - **Acceptance criteria**:
      - [ ] `shows a join to the allowed reader and no trace to the denied reader` checks list/detail, membership revisions, join summaries, explanations, conversation participants, counts, public and private ID boundaries, and status and error body equivalence.
      - [ ] The allowed reader's joined response and the denied reader's unchanged separate response occur in the same scenario.
    - **Dependencies**: Narrow membership invalidation and public ranking to visible inputs.
  - [ ] **Task: Document the reader boundary and verify the patch**
    - **Description**: Update the participant wiki and code map. Run existing timing regressions and repository verification, and report added test time separately from suite variance.
    - **Acceptance criteria**:
      - [ ] Docs describe both viewer keys, private versus visible splits, and the unchanged account-reference handoff to #149 and #156.
      - [ ] `pnpm verify` results and any unrun groups are reported; named integration waits, timeouts, preview assertions and the view budget remain unchanged.
    - **Dependencies**: Verify proof access loss and regain with anchored choices; Verify the denied reader's response against its no-proof baseline.
