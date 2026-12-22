---
created: 2026-12-22
last_updated: 2026-12-22
status: draft
issue: 149
specced_by: autocatalyst
---
# Enhancement: Resolve visible references in batches for each reader

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) lets a reader select a conversation and read its authorized messages without leaving the list. This enhancement changes how its preview reads messages and refreshes references, not how views select or order conversations.

## What

Show current names for message authors and references without waiting for Slack. Use readable fallbacks for missing names and remove a destination when the reader loses access. Keep message entries in the preview even when there is not enough time to resolve all their bodies.

## Why

Messages can arrive before their names, and a reader can lose access to a channel mentioned in an otherwise readable message. Resolving locally at read time avoids waiting for profiles or copying names and permissions into stored messages. One path gives the preview and later reading surfaces the same rules.

## User stories

- Priya can read a message before Accomplice knows the name behind every mention.
- Priya can see her chosen name for Alex without changing which account a message names.
- Curtis can keep reading a permitted message after losing access to a channel it mentions, without seeing that channel's name or destination.
- Curtis can leave a preview open and see an edit or newly available name without reselecting the conversation.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

The first consumer is the **message list in the selected built-in conversation preview**, served by `GET /v1/items/:id/preview?view=<built-in-view-id>`. It already proves access to the conversation and refreshes on live invalidation. Use the existing `PreviewMessage` author and plain-text slots. Do not add inline navigation, tooltips, a Markdown renderer, or a new layout.

`Ask @Alex in #rollout :shipit:` can become `Ask @Alex Chen in #rollout :shipit:` after a personal rename. If only the referenced place is withdrawn, the next result reads `Ask @Alex Chen in #channel :shipit:` with no destination for `#channel`. Hide the old preview on invalidation, then use the existing loading or withdrawal state while rechecking access.

Keep every readable entry in its existing chronological order for ordinary conversations. Resolve the newest eligible bodies first so recent replies do not always lose out to old messages. A body left unprocessed by the enrichment budget still has an entry and timestamp with “Message not shown in this preview.” Only the separate safety ceiling for exceptionally large conversations can omit entries: scan the newest 1,024 candidate placements, then show the admitted entries in chronological order with “Only part of this conversation is shown in the preview.” Do not show a count or imply that the unseen placements are readable. Keep the existing Open in Slack action when its destination is authorized; do not add a paging control here.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `apps/service/src/reference-resolution.ts` (new), `view-rest.ts`, `view-cohort.ts`, and `live/{providers,transport}.ts` — separate authorized entry enumeration from optional enrichment, run the shared batch, and admit the response under the existing fence.
- `packages/markdown/src/{index,references,plain-text}.ts` and a read projection helper — reuse the dialect and destination policy to produce safe text and display Markdown.
- `packages/participants/src/{projector,topology,index}.ts`, `packages/properties/src/`, and `packages/conversations/src/visibility/read-port.ts` — add bounded set reads with the existing account, personal label, and place rules, and a reverse-ordinal candidate page for unusually large previews. Read emoji through the existing Sources schema.
- `packages/store/migrations/`, schema and migration metadata, `packages/store/src/{database,view-read-fence}.ts`, and `apps/service/src/database-worker.ts` — fence newly consumed inputs and record scoped invalidation notices without changing source writer admission or stored body content.
- `apps/service/src/{attention-live.ts,live/replay.ts}`, `packages/contract/src/{views,live}.ts` and the generated API contract, and `apps/mac/src/live/{use-live-view.ts,reducer.ts,item-actions.tsx}` — deliver notices and consume additive preview fields without changing SDK marker semantics.
- The test files below; `context-agent/wiki/code-map.md` and `context-agent/decisions/viewer-scoped-reference-resolution.md` — record the implemented entry points, enumeration and enrichment limits, fence, and preview-only metadata safety rule.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Scope and prerequisites

Follow [Content](../concepts/content.md), [Participants](../concepts/participants.md), [Sources](../concepts/sources.md), and ADRs [005](../adrs/adr-005-api-and-live-updates.md), [018](../adrs/adr-018-account-references.md), [020](../adrs/adr-020-normalization-at-ingestion.md), and [024](../adrs/adr-024-markdown-renderer.md). Build on merged #170, #147/#171, #191, and #152. #149 blocks #153, #154, #155, #157, and #158. It does not extend #150–#152 or run #172.

Do not implement list titles or snippets, rendering, name or photo editing, reading-mode layout, emoji artwork fetching or storage, file serving, a profile directory, saved resolved copies, reusable caches, backfill, legacy translation, source writer changes, or generation changes. Keep the 25 ms turn guard, 2 s request deadline, retry policy, and CI limits. Stop for review if the patch cannot fit within those constraints.

#### Resolver and preview contract

The resolver takes a trusted reader binding and ordered, proof-checked `{ key, markdown, sourceAuthor?, containingPlace? }` inputs. The caller establishes both normalized provenance and current visibility. Legacy text and pasted addresses do not establish provenance. One message, a page of values, and a selected conversation use the same resolver. It returns ordered `{ key, text, markdown: string | null, author: { label, target? } | null }`. The Markdown is a new display projection, not storage, quoting, or generation input.

Preserve `previewBody.messages[]` fields `id`, `at`, `text`, and `author`. Add optional `resolvedMarkdown: string | null` per entry and optional `messagesLimited: true` on the preview. The built-in route always supplies `resolvedMarkdown`; it sets `messagesLimited` only when the independent candidate scan has an unexamined tail, never merely because entries contain fallbacks. Update the strict contract and in-tree consumers together; no compatibility machinery or new endpoint or error code is required.

| Admitted message state | Response |
| --- | --- |
| Normalized body resolved | Existing `id` and `at`, safe `text`, safe `resolvedMarkdown`, and a safe author label or `null`. |
| Stored empty normalized body | Existing `id` and `at`; empty `text` and `resolvedMarkdown`; ordinary author policy if resolved, otherwise `null`. Recognize this state even outside the enrichment window. |
| No normalized pair | Existing `id` and `at`; `text: "Message unavailable until reimport."`, `author: null`, `resolvedMarkdown: null`. Never read legacy text for this entry. |
| Individual body exceeds a measured input or output size limit | Existing `id` and `at`; `text: "Message too long to preview."`, `resolvedMarkdown: null`, and an already authorized author label or `null`. |
| Body outside the enrichment budget or rejected by the complexity guard | Existing `id` and `at`; `text: "Message not shown in this preview."`, `resolvedMarkdown: null`, and an already authorized author label or `null`. Do not claim the body is too long. |

Keep existing omission or not-found behavior for deleted, inaccessible, and source-original-missing messages. A normalized pair does not grant access. The preview never returns an ID or timestamp for a denied message. A readable entry lacking a normalized pair is not one of these omissions.

Keep title selection, pins, source-link selection, and property proofs as they are; prioritizing recent message bodies does not change how preview metadata picks its source. For generated Markdown already emitted in **this preview's** title or pins, remove only unsafe destinations, definitions, titles, and address spellings at serialization, retaining safe visible wording. Use neutral reference wording if a stored label is itself unsafe. If bounded sanitization cannot finish, use the existing neutral title or unset pin. Do not resolve names there, generate snippets, change saved values, or touch the list path. Record this rule separately so #153 does not duplicate it.

#153 consumes `text` from a batch of proof-checked title/snippet inputs and owns presentation. #154 consumes `markdown` and `author`; it treats typed internal destinations as actions, not browser URLs, and rechecks access at navigation. #160 consumes resolver entries with original message keys and the time/place envelope; this preview is not its conversation-loading API. No later consumer is added here.

#### Collect, authorize, and project

1. Keep the exact Browse row/cohort proof. Enumerate bounded pages of placements before filtering, preserving the existing reader, source, containing-place, deletion, and original-availability checks. Read a message key, time, and body state (absent, empty, or present) for the cheap entry; do not copy the Markdown or original evidence in this scan. On the optional body read, reapply the containing-message checks, join the normalized pair by exact message ID, and collect the exact `source_messages.author` tuple.
2. Parse each eligible body once with the shared remark dialect; reuse `collectReferenceCandidates`, `parseReferenceAddress`, the destination classifier, and body-local definition handling. Deduplicate the exact account, place, and emoji keys across the request; map native author tuples to their exact opaque account keys before batching labels. A literal, code example, malformed address, or indirect internal reference is not an admitted target.
3. Batch indexed, parameterized keys, not calls to single-record helpers. Share `accountReferenceLabel`'s exact-account permit: connected matching source and native reader, current binding/health, and neither a local nor native deny. Apply the eligible `personalReferenceLabel` before the trimmed source name using existing slot visibility, version, and support checks. Share the opaque-ID form of `currentConversationPlace`: exact source and place, current reader access, nonremoved, known type. Never substitute a different account's name or destination after a join, split, or withdrawal.
4. Replace missing, denied, and unnamed mentions with the same `@someone` or `#channel` text. An unresolved supplied author on an enriched entry reads `Unknown author`; an absent author is `null`. Do not return the stored label, target ID, URL, tooltip, or failure reason for a denied or unknown target. Rebuild the Markdown; permit raw `accomplice://accounts/...` and `accomplice://places/...` only for canonical occurrences with a current exact grant and name. Drop rejected links, definitions and titles, and neutralize internal address spellings in visible labels, text, and code so they do not leak denied IDs or turn back into links. Unsupported internal conversation and participant refs use neutral wording here.
5. The stored emoji form is `![:shortcode:](accomplice://emoji/<id>)`. Batch-read `source_emoji` by exact ID. Match the verified workspace, or the readable containing source/place, and the expected shortcode. Return the valid `:shortcode:` alt on a miss, denial, or absent artwork, or `:emoji:` for invalid alt. Do not emit the emoji ID or internal image address. The read adapter currently supplies no picture; when a later catalog adds permitted artwork to that same record, a reread can emit the safe image and original alt. Test this with an injected record projection, not a fetch or schema expansion.
6. A stored file is a filename or description, a regular external link (possibly to the containing message), or an image destination. Keep the original safe external target and readable wording; otherwise keep wording alone. Use existing destination rules and deduplicate exact external destinations for classification if useful. No file lookup, serving, credentials, or invented internal address is needed.

#### Bound the message manifest separately from enrichment

After the existing exact conversation proof, enumerate candidate placements in descending existing ordinal order using the indexed projection, or traverse the already proved reconstructed cohort from its end. Read at most 32 candidates per quantum and four quanta per reader turn, with the access and availability checks above. Keep every admitted entry through the entire scan, reverse the result into existing display order, and make no additional count query. For more than 1,024 candidates, use an indexed one-row lookahead to detect an unexamined tail and set `messagesLimited`; denied candidates consume scan work but never produce entries. At exactly 1,024 with no tail, omit the flag. A 240-message conversation therefore returns every entry even if none of its bodies can be resolved. Validate the chosen prefix of work against the exact conversation proof; do not replace that proof with a stored placement or make an unproved selection a successful preview.

Stage the cheap entry for every admitted message **before** optional enrichment. Keep absent and empty classifications in this stage so a cutoff does not turn an old message into the wrong fallback. Emit ordinary protocol-shaped entries, not a single substitute row. Bounded per-page fragments let final encoding choose a completed enriched entry instead of its staged fallback without reserializing the full conversation. Use the existing fixed-block `RestBody` assembly; do not stream partial JSON. Cap placeholder staging at 128 entries or 32 KiB of JSON per turn, whichever comes first, and assembly at two 64 KiB blocks per turn. Where an optional field cannot be proved or sanitized within its work allowance, use its existing neutral state.

#### Bound enrichment and reserve finishing time

The 12-body limit is an **enrichment** limit, not an entry limit. Consider the newest 12 nonempty normalized bodies among admitted entries, newest first, while keeping display order unchanged. Across this work allow at most 24 KiB of source Markdown, 96 reference occurrences, and 64 distinct resolver keys. Do not start another body that would exceed the aggregate budget; leave its staged entry in place. Bodies with no pair or an empty pair do not consume a parse slot. Oversized bodies in the enrichment window keep their individual fallback.

| Phase | Atomic quantum | Per reader turn |
| --- | --- | --- |
| Load | One indexed query for up to four admitted bodies; classify size in SQLite before materializing bytes. | Four bodies of at most 2,048 UTF-8 bytes each, 8 KiB total. |
| Parse and collect | Parse one complete body, or visit up to 32 occurrences separately. Apply a bounded structural preflight and cap each body's candidate occurrences at 32. | Two bodies, 4 KiB, and at most 32 newly collected distinct keys. |
| Look up | One indexed batch in one namespace with a fixed statement count. | Up to 32 distinct keys. Cap fetched labels at 256 characters. |
| Project and encode | Rewrite up to 32 occurrences or stage one completed entry with `encodeJson`. | Up to 32 rewrites and two enriched entries, at most 4 KiB of projected text plus Markdown per entry. |

Multiple atomic quanta may share a turn; stop at the phase ceiling or existing 12 ms soft CPU target. Check the fixed 25 ms guard after each quantum. Release the committed scope and permit before a real event-loop yield and FIFO reentry. Keep no live statement between turns. Stop optional enrichment after 28 enrichment turns or 1.2 s from request start, whichever comes first. If proof and cheap staging already consumed that window, skip enrichment. Use ledgered staged entries for all unfinished bodies and reserve the remaining 800 ms of the existing deadline for final staging, assembly, FIFO wait, and admission. Hitting a content limit returns a readable **200**; genuine proof failure, permit timeout, or inability to admit safely at the deadline still uses the current error path.

Planning estimate for an ordinary 240-placement conversation: two candidate scan turns and two cheap staging turns if a turn reaches its count ceiling, plus up to roughly 25 enrichment turns and several assembly/admission turns. At 12–18 ms of reader CPU per busy turn, 32 turns are roughly 384–576 ms of CPU, excluding the existing proof and FIFO wait. This is a sizing estimate, not a latency promise. At the safety ceiling, plan for eight scan turns and at least eight cheap staging turns, plus assembly and admission; do not assume there will be time for enrichment. Record the actual turn count, wall time and wait on hosted runners, including large and busy fixtures. ADR-024's 22.7 ms median for 240 remark extractions on a fast machine is evidence not to parse a page in one turn; hosted runners may be 2–3× slower. If measurements show too little headroom, trim optional enrichment first. Do not shrink ordinary entry enumeration to compensate for parser cost or loosen any deadline.

#### Fence the inputs actually used

Keep migrations 0033/0035 and the existing global checks for database identity, source access, properties, routing, and publication. Extend the revision for any newly consumed account/label inputs not already covered, including participant binding access and consumed slot clocks, gates, or support. Add insert/delete/value-changing update coverage for the `source_emoji` fields read. Rollback and identical updates do not invalidate.

Do not add body writes to the global revision. Record only the body state used by each emitted entry: absent, empty, or nonempty for cheap entries; exact bytes or the over-limit class where the projection consumed those inputs. In final committed admission under the permit, verify state with a bounded indexed set comparison for at most 1,024 entry IDs; verify byte equality for at most 12 enriched bodies and at most 24 KiB. Compare by message key, never by unbounded body scans or lengths alone for content used. Test the lookup plan and reader CPU of this atomic check at the ceiling. A mismatch invalidates the attempt even at an unchanged log head; discard the prepared result and follow the existing retry path. A formatting-only edit to an unprocessed nonempty body cannot change that entry's fallback; an absent-to-present or empty-to-nonempty transition can. No response bytes go out before the last check.

For this route only, a log head advance can pass without restart if the retained suffix since the private checked-head watermark contains only private targeted body notices, at most 32 rows and 32 affected message keys in total, and bounded indexed checks prove that none affects the exact selected conversation or reconstructed cohort. All other fence fields must still match. Advance the private watermark only; the response can retain its start marker because it crossed no notice for this selection. A missing/pruned range, oversized suffix, non-body event, selected-cohort notice, or uncertified mapping restarts normally. Keep these negative controls in `view-rest.test.ts`. Do not weaken directory or snapshot fences or treat ordinary ingestion that changes placement or access as unrelated body traffic.

#### Refresh the result already on screen

Keep existing item `preview-invalidated`, topology, and withdrawal handling. Normal message changes already use those paths when they cover the selected preview. They can miss a Markdown-only edit, a reference to a different place, a changed emoji record, or a rename of a mentioned account that never authored a message in the conversation.

- **Body changes:** Collect changed body keys transactionally on insert, delete, and value-changing Markdown updates. Reuse a certified same-commit item invalidation or withdrawal when it covers the message. Otherwise record private targeted body notices, deduplicating and batching at most 32 IDs per record. Derive public item invalidation from current proved reader-visible placement, never from a source message ID on the wire. If mapping is unsafe, use existing holdback instead of guessing. No broad notice for a body write; identical or evidence-only changes do not produce a notice. The private changed keys are transaction bookkeeping, not a dependency index or resolved copy.
- **Reference inputs:** Coalesce one replayable notice per relevant transaction using a private preview-input revision. Eligible inputs are account/place name, eligibility or access changes, the exact personal label and permit inputs, source authority, and emoji records. Do not include body updates, unrelated properties, identical updates, or rollbacks. An identity change may conservatively invalidate only the shown preview even when it is not mentioned in that preview; do not add a reverse mention index.

Publish the broad notice as an ID-free `preview-content-invalidated` frame on built-in streams only. Keep targeted notices in the item invalidation path. Purge affected open content ahead of ordinary replay when reconciliation is pending; notices do not acknowledge a checkpoint. `caught-up` still advances it, and reconnect and unsafe replay use existing holdback. The client discards the old result and targets, aborts its fetch, and refetches only the shown affected selection when ready. Check session/selection and `itemReadIsCurrent` against the latest applicable item, broad, or withdrawal position. Duplicate notices are idempotent; a different item's notice does not change the selected preview stamp. Resolve every read locally without a reusable cache.

#### Measurement and tests

Compare one row with a 240-row synthetic batch repeating the same references through the shared resolver, separately from preview enrichment. Assert zero network and model calls and identical namespace statement counts for identical distinct keys, with growth only in fixed batches of distinct keys. Count membership, body, witness, and encoding work separately. Measure preview fixtures with 240 entries and at the 1,024-candidate ceiling, with unrelated body writes injected at barriers. Report aggregate CPU total and maximum per reader turn, elapsed time, FIFO wait, turns, retries, statement counts, and fallback counts; do not log names, IDs, URLs, or bodies. Use a controlled clock for guard assertions, not tight real-time CI assertions.

| Test file | CI group | Proof |
| --- | --- | --- |
| `packages/markdown/src/markdown.test.ts` | `static-unit` | Safe display Markdown and text, denied/unknown equivalence, escaping and definitions, external file destinations, and emoji alt. |
| `apps/service/src/reference-resolution.test.ts` (new) | `static-unit` | One row vs. 240 repeated rows; namespace batching; current permits; rename and join/split without account substitution; emoji scope and later eligible artwork. |
| `packages/store/src/view-read-fence.test.ts` | `static-unit` | Relevant same-head body state, bytes, emoji and permit changes, plus identical updates and rollback; unrelated body writes leave the global revision alone. |
| `apps/service/src/view-rest.test.ts` | `static-unit` | A 240-message preview preserves all readable IDs, timestamps and order with partial or zero enrichment; newest 12 eligible bodies are prioritized, and a newest reply can refresh. Check 1,024 vs. 1,025 candidates, authorized entries in the newest window, no hidden IDs/counts, and distinct empty, missing, over-limit and unprocessed wording. Repeated unrelated body writes and certified notice-only advances do not restart the read. Selected changes discard stale bytes; non-body, missing-range, oversized and uncertified head advances restart. |
| `apps/service/src/live/transport.test.ts` | `static-unit` | Fake CPU and wall clocks cover multiple quanta per turn, the optional cutoff preserving every staged entry, reserved final work, the unchanged hard guard, and final admission. |
| `apps/service/src/live/replay.test.ts` | `static-unit` | Body-only gaps use scoped notices; ordinary unrelated ingestion emits no broad notice; mention-only rename and access loss trigger a coalesced purge without checkpoint advancement. Evidence-only writes, unrelated properties, and rollbacks produce no broad notice. |
| `apps/mac/src/live/use-live-view.test.ts` and `apps/mac/src/app.test.tsx` | `static-unit` | Refresh on enrichment, rename, recent edit and withdrawal, reject late replies, keep placeholders in order, and show the limit note only for an unexamined tail. Unrelated item notices do not refetch. |

Add no integration files and do not touch `source-reconciliation-deep.int.test.ts`, shard assignments, or timeouts. Make no live Slack or model calls. During implementation run `pnpm verify` and report which groups actually ran and why any could not run.

#### Alternatives and risks

An enrichment-only prefix would silently remove recent replies; staging cheap entries separately preserves the timeline without putting every body through remark. A global body revision or broad body notice makes unrelated ingestion compete with the selected read. Exact body witnesses and the narrow, fail-closed head exception avoid that without bypassing access checks. Profile the manifest and final witness query at the ceiling; neither proof nor independent entry enumeration is optional work that can be skipped to buy parsing time.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Resolve a reader's batch locally**
  - [ ] **Task: Add set-based reference checks**
    - **Description**: Share current exact-account, personal-label and place permissions and read emoji by exact ID and occurrence scope.
    - **Acceptance criteria**:
      - [ ] Batch and single-record permits agree across reader/source mismatch, denial and withdrawn label slots.
      - [ ] Renames and membership changes never substitute another account; matching shortcodes do not authorize a different emoji.
    - **Dependencies**: #170, #171 and #191 (merged).
  - [ ] **Task: Project safe text and Markdown**
    - **Description**: Parse and collect normalized candidates once, deduplicate exact keys, and rebuild only safe display output.
    - **Acceptance criteria**:
      - [ ] Missing and denied references serialize identically with no leaked label, ID, URL, tooltip, or reason.
      - [ ] Permitted external file destinations are unchanged and emoji fallback or eligible artwork does not require a body rewrite.
    - **Dependencies**: Task: Add set-based reference checks.
- [ ] **Story: Retain readable entries within the existing read budget**
  - [ ] **Task: Fence the inputs used by the preview**
    - **Description**: Check the entry body states, selected enriched bytes, and existing authorization and publication proofs before submission. Certify only bounded unrelated notice suffixes.
    - **Acceptance criteria**:
      - [ ] Relevant same-head updates discard stale results; repeated unrelated body writes do not restart the preview.
      - [ ] Non-body changes, missing ranges, and uncertified or excessive suffixes use the original restart path.
    - **Dependencies**: Task: Publish scoped preview notices.
  - [ ] **Task: Stage all admitted entries before enriching bodies**
    - **Description**: Enumerate and stage cheap entries separately from the newest-body enrichment budget. Use bounded quanta and stop optional work with time reserved for final admission.
    - **Acceptance criteria**:
      - [ ] An ordinary long preview preserves every admitted message in order even with no enrichment. Only the exceptional scan ceiling sets the limited flag, and its window and order are deterministic.
      - [ ] Missing, empty, oversized, and unprocessed messages return their specified states without reading legacy text.
      - [ ] Count and fake-clock tests prove fixed-batch work, readable fallback, and unchanged admission and CPU limits.
    - **Dependencies**: Task: Fence the inputs used by the preview; Task: Project safe text and Markdown.
- [ ] **Story: Keep the open preview current**
  - [ ] **Task: Publish scoped preview notices**
    - **Description**: Reuse current item events, close body-only gaps with private targeted notices, and coalesce reference-input notices separately.
    - **Acceptance criteria**:
      - [ ] Unrelated body changes, evidence-only writes, unrelated properties, and rollbacks do not broadcast a broad notice.
      - [ ] A missed body edit invalidates the permitted affected conversation without exposing source message IDs. A mention-only rename or access loss invalidates open content without resetting the checkpoint.
    - **Dependencies**: None.
  - [ ] **Task: Purge and refetch the shown result**
    - **Description**: Reuse preview UI and marker checks to drop withdrawn content, show staged entries, and admit fresh responses for the current selection only.
    - **Acceptance criteria**:
      - [ ] Renames, recent edits, and withdrawals refresh the active preview; unrelated notices do not refetch it and late responses cannot restore a withdrawn target.
    - **Dependencies**: Task: Publish scoped preview notices; Task: Stage all admitted entries before enriching bodies.
  - [ ] **Task: Record the read path and verify the patch**
    - **Description**: Update `context-agent/wiki/code-map.md` and write `context-agent/decisions/viewer-scoped-reference-resolution.md` in the repository decision format. Record host measurements and verification results.
    - **Acceptance criteria**:
      - [ ] The docs explain enumeration versus enrichment, notice scoping, final checks, and the preview-only destination rule distinct from #153.
      - [ ] Report measured hosted work and actual verification results without relaxing any deadline or CI limit.
    - **Dependencies**: Task: Purge and refetch the shown result.
