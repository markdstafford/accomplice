---
created: 2026-12-21
last_updated: 2026-12-21
status: approved
issue: 171
specced_by: autocatalyst
---
# Enhancement: Apply edits, recovery and deletion to both stored bodies

## Parent feature

[Slack history backfill](feature-slack-history-backfill.md) and [Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md) share the writer that accepts Slack revisions. This enhancement builds on [#147: Store original and normalized bodies together on ingestion](enhancement-store-original-and-normalized-bodies-together-on-ingestion.md) and uses the exact-original recovery flow in [Conversation lifecycle](feature-conversation-lifecycle.md).

## What

When Accomplice accepts an edit or restores a missing Slack message, the stored original, normalized Markdown, and translation evidence describe the same content. An accepted deletion removes both bodies and the evidence without letting a late copy bring them back. If a write fails, the last committed state stays intact. Nothing changes about which body readers use today.

## Why

A stored original and its translation must agree before later work can safely use normalized content. A late history page must not undo a live deletion, and a fetch that started while a message was visible must not restore it after access is lost. #171 depends on #147 (PR #189, `719ed70`) and blocks #149, #150, #151, #152, #167, and #172.

## User stories

- Priya can receive an edit without leaving an older translation alongside the edited message.
- Enzo can catch up after a gap without bringing back a deleted message from a late live event or history page.
- Curtis can recover a missing message that is still available to him without treating a failed, stale, or unauthorized fetch as a recovery.

## Design changes

No interface, rendering, or view-read changes. Missing-original outcomes keep their current meaning: an explicit deletion is final, lost access still withholds content, and an inconclusive fetch is not a successful recovery. An inferred deletion can still be corrected by later authoritative positive evidence under the existing ordering rules; it is not treated as a confirmed source deletion.

## Technical changes

### Affected files

- `packages/sources/src/records/writer.ts` — extend the existing post-acceptance body decision for recovery and body-bearing edits on older rows. Keep `message()`, `reconcileMessage()`, and their ordering and transaction boundaries.
- `packages/source-slack/src/originals.ts` — ensure exact recovery reports success only when the existing write path restores the original. Keep `packages/lifecycle/src/fidelity/recovery.ts` as the owner of recovery eligibility, retry, and disposition publication.
- `packages/sources/src/records/writer.test.ts`, `apps/service/src/sources/{exact-originals,live-mapping,live-retention}.test.ts`, and the existing `source-{live,live-gap,history-originals,reconciliation}.int.test.ts` suites — exercise the audited paths with synthetic data. Reuse focused fixtures rather than expanding the deep reconciliation workload.
- `context-agent/wiki/code-map.md` — record the recovery write boundary and the distinction between a stored-body clear and an access withdrawal with the implementation change.

### Changes

#### Scope and contract

Follow [Sources](../concepts/sources.md), [Content](../concepts/content.md), [Lifecycle](../concepts/lifecycle.md), [ADR-020](../adrs/adr-020-normalization-at-ingestion.md), and the [design decisions in PR #139](https://github.com/markdstafford/accomplice/pull/139). The **body pair** is the original in `source_messages` and its normalized Markdown in `source_message_bodies`; the latter row also holds the bounded parsed original and the evidence for its translation. The evidence revision identifies the accepted body write, not necessarily the latest observation or reaction on the message.

**No existing mechanism is replaced.** There is no schema, migration, public API, or view change. Stop and ask if the patch would require replacing ordering or acceptance, changing a view read, or deciding which body a reader sees.

Out of scope: clean reingestion, old-message backfill, and database-size measurement (#172); reference resolution or any other view read (#149); the emoji catalog or changes to emoji translation (separate issue); changes to `packages/markdown` or translator output rules; general replay of normalization fixes; data resets or compatibility machinery; and CI workflow, shard, budget, or timeout changes.

#### Audit of current write paths

Paths that already keep the pair consistent get tests, not a second write path.

| Path | Existing code | Do both bodies already change together? | Gap or proof needed |
| --- | --- | --- | --- |
| Live edit | `source-slack/src/live/intake.ts` `#apply` → `mapMessage` → `CommonRecords.message(..., false)` | Yes for a paired row: the writer translates the effective accepted body in the original's transaction. | Test the replacement, including partial fields. On a pre-#147 row a newer body-bearing edit with unchanged legacy text and filenames can be skipped by the normalization gate. |
| Live delete | Live `#apply` → mapped `deleted` revision → `message()` | Yes. It scrubs the original and explicitly deletes the normalized row and evidence; the message identity remains. | Test-only: verify the clear, delete-first ordering, and rollback. |
| History and gap-page edit | `source-slack/src/backfill.ts` and `catch-up/recovery.ts` page writes → `message()` | Yes for a paired row. | Test through a history entry point; the same older-row edit gap belongs in the common writer. |
| Scheduled reconciliation edit or omission fill | `source-slack/src/catch-up/reconciliation.ts` → `reconcileMessage()` → `message()` | Yes for paired bodies. Newer edits go to the writer; an equal provider revision can fill a missing field but cannot replace supplied content. | Test newer and older edits, admitted omission fills, and no translation for link-only or unchanged observations. The older-row edit gap is the same as for live. |
| Explicit provider tombstone | `map/index.ts` maps `tombstone` and `message_deleted` to `deleted`; backfill, eligible gap pages, and originals pass it to `message()` | Yes on paths that accept it. Scheduled reconciliation and targeted positive-only refresh reject tombstones via `positiveSlackRead`. | Test the clear on an accepting path and no clear on positive-only reconciliation. Do not infer deletion from a plain miss. |
| Inferred deletion | `catch-up/recovery.ts` absence processing compares candidate material version and observation, then calls `message()` with `inferred-deleted` | Yes. Both bodies and evidence are removed while the message identity remains. | Test-only: check the clear after a complete eligible scan and preserve the pair for a restricted scan or changed candidate. |
| Revival of inferred deletion | `reconcileMessage()` or an authoritative history/positive read → `message()` | Yes when the existing comparison accepts a later body-bearing observation; the writer writes a fresh pair, not the removed evidence. | Test-only: reject stale observations and non-authoritative live delivery; accept later authoritative content and verify new evidence. |
| Late or duplicate delivery after edit or delete | Live receipts, `compareMessageVersion()`, and `reconcileMessage()` | Yes. Older edits cannot replace newer content; explicit deletes are terminal; reconciliation only fills omissions on an equal revision. | Test both directions across live and reconciliation, including a distinct event ID so receipt deduplication cannot mask an ordering failure. |
| Recovery of a missing original | `lifecycle/src/fidelity/recovery.ts` `stillNeeded` → `source-slack/src/originals.ts` `fetchExactOriginal()` / `#write` → `message()` | Yes for an ordinary accepted text recovery. A supported body with no legacy text or attachment-name delta can leave `originalMissing` set and the normalized row absent; an exact hit can be reported recovered without proving an original was restored. | Patch admission of the body after existing ordering, and tie exact success to the write outcome. Test access and deletion races plus missing and bodyless results. |
| Other originals requests | `originals.ts` `fetchOriginals()` by ID or time range → shared `#write` → `message()` | Accepted body writes already use the same transaction. | Keep the common writer fix shared; preserve the general request and coverage behavior. No new retrieval path. |
| Loss of place visibility | Slack membership or access checks → `CommonRecords.access()` in `writer.ts` | Neither body is cleared. Access and dependent material are withdrawn; the stored pair is unchanged. | Test unchanged original, Markdown, and evidence, and rejection of an in-flight exact restore. Do not add a clear. |
| Retention | Slack receipt pruning in `live/intake.ts`, service maintenance in `apps/service/src/jobs.ts`, and provider `retention_policy` handling in `source-slack/src/read.ts` | None clears stored message content. Provider retention limits coverage; lifecycle summarizing eligibility does not run a production body-clear job. | Test that provider retention and receipt pruning leave an existing pair untouched. Do not add local summarizing or retention machinery. |
| Legacy body mutation without translation input | `CommonRecords.message()` detects an accepted legacy text or attachment-name change without `body` | It removes the normalized row and evidence rather than keeping a stale translation; an omitted body with no legacy change preserves the pair. `originalMissing: true` is an input for a structural identity, not a production scrub path. | Test the fallback clear and the no-change case. No other production body clear that retains the row was found. The foreign key only covers removal of the message row itself. |

#### Apply the patch after the existing acceptance decision

1. Let the current source, place, and ordering checks decide which observation and fields are accepted. Keep the edit-time comparison, explicit-delete precedence, inferred-delete authority and observation checks, and reconciliation omission rules. A reaction, rejected delivery, or accepted metadata-only change does not update the body or its evidence. Treat explicitly supplied empty content as a body, not as omission.
2. In `message()`, use the effective admitted fields for both forms. Keep existing partial-field semantics: a file-only update preserves admitted text and formatting; newly admitted content does not inherit superseded formatting. Keep the existing parsed-body comparison for already paired rows. If there is no normalized row, admit a fresh pair when an accepted body restores a missing original or accompanies a newer provider edit, even if its legacy text and filenames match. Do not create a pair for an unchanged old row, a metadata-only update, or an edit with no supplied body. A pre-#147 original with no normalized row remains a valid state until an eligible body write.
3. For an accepted authoritative recovery, use the presence of an admitted parsed body, not a legacy text or filename delta, to restore the original and clear `originalMissing`. Write the normalized Markdown, its accepted body revision, parsed original, and translation context and evidence in the same transaction. A bodyless response is not a restoration. Leave already-correct deletes and legacy clears on the existing normalized-row delete branch; do not translate a clear. If any part fails, roll back the original, normalized row, evidence, and associated publication. A retry must recheck admission.

#### Keep exact recovery fenced at the write

`Recovery` prepares the current missing-original need and captures the binding, access epoch, material version, job attempt, and authorized owner evidence. Slack fetches the exact identity outside the write. Before staging any body, keep the existing in-transaction `#access` and `stillNeeded` checks for current binding and access, matching epoch, current attempt, and still-needed material. Keep the common writer's ordering as the final check. An explicit deletion that commits first cannot be revived; if recovery commits first, a subsequent accepted deletion clears the restored pair. An inferred tombstone remains repairable only when the existing authoritative positive path accepts a later observation. A fetch does not create a qualifying post or edit.

Derive exact success from the admitted write and the current winner, not from the presence of a matching wire row or a returned message ID alone. Use the writer's existing staged state for any internal write outcome the exact path needs; do not add a read per candidate or expose the normalized body or missing-state internals in a public record. A rejected, bodyless, or failed response does not settle a still-missing item as recovered. Keep existing `deleted`, `not_visible`, held, and unknown/retry handling and Lifecycle's publication guards. If an independent accepted write has already filled the original, Lifecycle can settle that from current storage without letting the obsolete fetch write again.

#### Privacy, observability, and cost

Keep translation evidence under the original's access rules. Reuse existing write-failure and recovery dispositions; do not log original text, normalized content, evidence, or credentials. No new telemetry is required.

Translate once per accepted body change on a successful attempt, never per read or unchanged reconciliation pass. Add no per-item database or provider reads; reuse the current lookups, place context, and transaction-local identity cache. Expect no material change to the solo `source-reconciliation-deep.int.test.ts` shard: #147 runs were 290 s and 383 s against a 600 s budget. Compare the next hosted timing and the existing read-count test; diagnose a regression in the write path, not by changing the shard, budget, or timeouts.

Do not normalize on read or in a follow-up job: the former repeats work and changes the read path, and the latter opens a window where the bodies disagree. Do not rely on the foreign key to clear a tombstoned message: its parent row remains. The main risks are translating an unchanged legacy observation, accepting a stale recovery result, or testing a fault before the original was staged; the tests below distinguish all three.

#### Pull request CI proof

Use synthetic fixtures in the existing pull request unit and integration groups. Inspect the original and normalized row together in a committed snapshot, including the row's deletion/missing state and the normalized evidence's accepted revision and parsed original. Use commit and transport barriers rather than sleeps; no new product reader or Mac-only acceptance checks.

| Named test | Proof |
| --- | --- |
| `replaces both bodies and evidence on accepted live and history edits` | Drive live and history/reconciliation writes. Check accepted content, replacement evidence, omission versus explicit empty input, and preservation on a reaction or metadata-only update. Cover old rows with no normalized body: an unchanged pass leaves it absent, and a newer body-bearing edit with unchanged legacy text or filenames writes a fresh pair once. |
| `late live and reconciliation deliveries cannot revive either body after deletion` | Test live edits followed by stale or equal reconciliation rows, reconciliation edits followed by stale and duplicate live rows, and late original/edited observations from both paths after a live or accepted history delete. Include delete-first. Assert the winning edit stays intact or the terminal tombstone retains neither body nor evidence, with no translation for rejected input. |
| `clears both bodies for tombstones and revives only inferred deletions` | Extend existing history-originals and live-gap cases. Assert row-preserving clears for explicit and inferred deletion, no clear for a tombstone on positive-only reconciliation or a restricted absence scan, and a fresh matching pair only on later authoritative repair of the inferred deletion. |
| `recovers both bodies only while the original is current and visible` | Extend `exact-originals.test.ts` with an older missing row, a supported blocks-only original, and a bodyless match. Prove success writes the pair and clears the missing flag, while a bodyless result does neither. Pause the response and commit an explicit delete, a superseding body write, or access revocation (including revoke-and-regain) before releasing it. The stale fetch cannot write or report its old original recovered; the supported current disposition wins. Keep the existing hold/retry behavior and activity clock. |
| `rolls back the body pair after staging an edit, deletion, or recovery` | Reuse the writer rollback fixture for insert/update of `source_message_bodies` and add a delete trigger for its removal. Each fault verifies that the staged original is already changed, scrubbed, or restored before raising. A fresh committed read sees the prior original, normalized row or absence, full prior evidence, and revision/fidelity state. Recovery remains missing, not falsely successful. Removing the fault permits a retry under the current guards. |
| `preserves stored bodies on visibility loss and retention` | Compare the pair before and after place visibility withdrawal, a provider retention limit, and receipt pruning. Verify the grant/coverage/receipt state really changed, both bodies and evidence did not, and withdrawal still blocks restoration. |
| `drops stale normalization on an accepted legacy body change without replacement input` | Verify the message row survives, its admitted original changes, and the normalized row and evidence are absent. A bodyless update with no legacy change leaves both intact. |
| `places a reply before missing labels are enriched` | Reuse `source-live.int.test.ts`: keep enrichment held and assert thread identity and accepted pair without a label lookup gating the commit. |
| `reconciliation adds no per-item reads or repeat translations` | Reuse `live-mapping.test.ts`: count mixed accepted edits, omission fills, stale or unchanged observations, and repeat pages. Only accepted body changes translate; no new per-item reads or provider calls. Keep the deep case on its current shard. |

Draft verification: `pnpm verify` did not start its check groups because the pinned pnpm 12.23.0 executable failed to launch (`ENOEXEC`). No checks are reported as passed.

## Task list

This list is for planning and human review only. It does not authorize implementation.

- [ ] **Story: Keep both stored forms on the accepted Slack revision**
  - [ ] **Task: Fix body admission after revision acceptance**
    - **Description**: Extend the existing body decision in `message()` to handle a body-bearing newer edit on an older row and a supported authoritative restoration without a legacy text or filename delta. Keep ordering and partial-field handling intact.
    - **Acceptance criteria**:
      - [ ] `replaces both bodies and evidence on accepted live and history edits` proves the committed pair, partial-field behavior, explicit emptiness, and older-row rules.
      - [ ] One translation per accepted body change; none for a stale or duplicate delivery, a reaction, an unchanged legacy row, or a clear.
    - **Dependencies**: #147.
  - [ ] **Task: Prove terminal deletes, inferred revival, and row-preserving clears**
    - **Description**: Extend existing live, history, reconciliation, gap, and retention fixtures without adding clear or ordering code for paths that already meet the contract.
    - **Acceptance criteria**:
      - [ ] `late live and reconciliation deliveries cannot revive either body after deletion` and `clears both bodies for tombstones and revives only inferred deletions` pass in pull request CI.
      - [ ] `preserves stored bodies on visibility loss and retention` and `drops stale normalization on an accepted legacy body change without replacement input` distinguish an actual clear from an access or maintenance change.
    - **Dependencies**: Task: Fix body admission after revision acceptance.
- [ ] **Story: Restore only an original that is still needed and allowed**
  - [ ] **Task: Tie exact recovery success to the fenced write**
    - **Description**: Keep the Lifecycle and Slack access and freshness checks in place. Use the common writer's accepted state to decide whether the exact fetch restored an original; keep existing outcomes and activity rules.
    - **Acceptance criteria**:
      - [ ] `recovers both bodies only while the original is current and visible` covers successful restore, omission, a superseding write, place epoch changes, and recovery racing a deletion.
      - [ ] No recovery-specific storage writer, public record change, or new per-item read is introduced.
    - **Dependencies**: Task: Fix body admission after revision acceptance.
  - [ ] **Task: Prove rollback at the body boundary**
    - **Description**: Inject transaction-local faults after the original is staged for edit, delete, and exact recovery; compare committed snapshots before failure and after retry.
    - **Acceptance criteria**:
      - [ ] `rolls back the body pair after staging an edit, deletion, or recovery` passes in pull request CI and proves the previous state including evidence is intact on all three paths.
      - [ ] A failed exact recovery does not report a still-missing original as recovered.
    - **Dependencies**: Task: Tie exact recovery success to the fenced write.
- [ ] **Story: Verify the patch on existing CI paths**
  - [ ] **Task: Verify cost and record the recovery boundary**
    - **Description**: Reuse the held-enrichment and reconciliation read-count tests, compare existing hosted deep-test timings, update the agent code map, and run `pnpm verify` before reporting implementation complete.
    - **Acceptance criteria**:
      - [ ] `places a reply before missing labels are enriched` and `reconciliation adds no per-item reads or repeat translations` pass in pull request CI, along with the named acceptance cases.
      - [ ] The deep test passes on its unchanged shard within the existing 600 s budget; review the timing against the #147 baseline without changing CI configuration.
      - [ ] The code map explains where recovery writes and where access withdrawal does not clear storage. Report any verification group that cannot run and why.
    - **Dependencies**: Task: Prove terminal deletes, inferred revival, and row-preserving clears; Task: Prove rollback at the body boundary.
