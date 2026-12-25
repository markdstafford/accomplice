---
created: 2026-12-25
last_updated: 2026-12-25
status: draft
issue: 153
specced_by: autocatalyst
---
# Enhancement: Show readable list titles and snippets

**Scope for approval — #153.** Use existing normalized bodies, local identity evidence, view reconciliation, and stream events. No full message renderer in rows, name editing (#155), switch from accounts to people, Settings wording (#215), visible-row-only drawing, new projection store, table, migration, or live protocol. A batch of real name changes can require one bounded sweep of admitted rows because mentions have no reverse index. The sweep yields publication to a fixed set of list and preview reads already in progress so it does not repeatedly invalidate them. A group DM label uses early observed speakers, not a roster; speakers outside the sample may stay unnamed, and ordinary later appends do not rotate the label. Keep caught-up markers at the admitted log head. If the design cannot meet current budgets, stop for an owner decision rather than raise a limit, change the protocol, or leave stale names.

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) provides ordered conversation lists, configured properties, and an authorized preview attached to the selected item. Build on [reader-scoped reference resolution](enhancement-resolve-visible-references-in-batches-for-each-reader.md) (#149) and retain #213's scoped group replacement, preview freshness, and selection guarantees. #153 blocks #166 and can run alongside #154–#158 and #161 after their prerequisites land.

## What

Show readable titles and, where configured, snippets with AI off. Use the same title fallback in live rows, REST rows, the preview heading, and topic assignments. Direct messages show both what the conversation is about and whom the place is named for. Places, Participants, and Topics show names instead of counts. A usable generated title or summary still wins in its own slot.

## Why

Readers should not have to open a row to translate a Slack token or tell two conversations with the same person apart. Names should become more useful as evidence arrives without moving the reader or remaining visible after access is lost.

## User stories

- A reader with AI off can recognize a conversation from the same wording in its row, heading, and topic assignment.
- A reader can distinguish two conversations in one DM, identify the peer or observed speakers, and read consecutive messages from one author as a turn.
- A reader can scan permitted names in the configured property order without gaining an unwanted author prefix.
- A reader can open All or a conversation during a directory rename burst, and keep their position when a profile, place name, or generated title arrives.

## Design changes

### Browse and open

```mermaid
flowchart LR
    A[Scan the current view] --> B{Usable generated title?}
    B -->|Yes| C[Show generated title]
    B -->|No| D[Show shared excerpt title]
    C --> E[Open the selected conversation]
    D --> E
    E --> F[Show title, place, properties, and timeline]
    F -->|Name arrives or changes| G[Refresh wording in place]
    F -->|Access is lost| H[Purge old wording and show only current authorized content]
```

- **Title and place are separate.** Use a usable generated title, otherwise the compact excerpt, otherwise `Conversation`. This rule includes DMs and topic assignments and does not depend on Summary being configured. Show the DM place label beside the title in list and topic rows, in the preview place header, and in the timeline. Reuse the row metadata area; do not repeat a label already displayed in Places. The qualifier never replaces the title and is not an author prefix. For a mixed-place conversation, the eligible title message supplies the lead place, and each timeline message uses its own. If all originals are missing, the first readable non-deleted placement may still supply a separately proved place label.
- **Summary.** Show usable generated text in a configured Summary property or pin. Otherwise show the compact excerpt only if it adds words beyond the fallback title or differs from a generated title. A longer excerpt may repeat the opening words of a shortened fallback title: keep the excerpt readable on its own rather than show an isolated sentence fragment. Suppress the excerpt if the only difference is an ellipsis. Do not add Summary to views that omit it, replace State or checking wording, or change author visibility or property order. Row text uses the existing one-line treatment; preview text can wrap. Stored bodies and rendered messages retain their whitespace and layout.
- **Properties.** Show up to two permitted nonempty names in existing value order and `+N` for further displayable names. Do not count hidden or unnamed values. Omit a chip or pin if nothing is displayable. Participants uses the reader's explicit participant name if one exists; otherwise use the same authorized account wording as messages for that participant's existing name account. Do not choose another account to fill a blank. Exclude the verified owner from the Participants display and overflow, not from the property's reference value. Keep `Participants` whole on one line in the existing shared component without redesigning the preview property layout (#159).
- **Continuity.** Patch stable row and occurrence keys. Text changes do not animate or remount the list or timeline, change row height, reopen the item, or steal focus. Preserve #213's anchoring if a group heading changes order. Access withdrawal overrides continuity. Use shared tokens and controls. Ship any new shared text rule with a design lab example and `context-agent/wiki/design-system.md`.

### Wording and examples for approval

Fixtures use invented data and assume AI is off unless noted. A Slack example describes fixture input; the fallback reads only its normalized pair. Separators in monospace are literal.

| Case | Input or condition | Visible result |
| --- | --- | --- |
| Mention first | Slack `<@UROBIN> can you review?` with a normalized exact-account reference | `@Robin can you review?`; before enrichment or after denial, `@someone can you review?` |
| Channel mention | `Ask in` and a reference to `launch` or `#launch` | `Ask in #launch`; when unavailable, `Ask in #channel` |
| Channel place | Readable channel stored as `launch` or `#launch` | `#launch` in header, timeline, Places, and reference group heading; never `##launch` |
| Labeled link | `[Budget draft](https://example.test/budget?token=secret)` | `Budget draft`; no destination in the excerpt |
| Bare URL | `https://example.test/budget?token=secret` | `example.test`; `Link` if there is no safe web host or meaningful label |
| Short inline code | `Run` followed by inline code `check()` | `Run check()`; no backticks |
| Leading code block | Fenced code followed by `Please review the output` | `Please review the output` |
| Code only | A fenced or indented block, or inline code over 32 graphemes, with no other content | `Code` |
| File only | Readable attachment labeled `budget.pdf` in normalized text | `budget.pdf`; no destination or file ID |
| Image only | Image with alt `Release chart`, or no safe alt | `Release chart` or `Image`; no image or destination in the row |
| Emoji only | `👩🏽‍💻` or custom `:shipit:` | `👩🏽‍💻` or `:shipit:` as text; malformed custom fallback: `:emoji:` |
| Quote | `> Review on Friday` | `Review on Friday` |
| List | Items `Review draft` and `Send notes` | `Review draft · Send notes` |
| Table | Header `Name`, `Status`; first data row `Robin`, `Ready` | `Name · Status · Robin · Ready`; no table syntax or layout |
| First original missing | First readable placement lacks an original; next eligible message says `New plan` | `New plan`; the first placement is not a title input |
| All originals missing | Conversation is readable but all readable placements lack originals | `Conversation`, no fallback snippet; a separately admitted DM place can still be named |
| Missing normalized pair | First eligible message has its original but no normalized pair; a later message says `New plan` | `Conversation`, no fallback snippet; no raw text or later prose |
| Empty normalized pair | First eligible message has empty Markdown | `Conversation`, no fallback snippet |
| Deleted or denied first placement | First placement deleted or inaccessible; next eligible message says `New plan` | `New plan`; if none remains readable, withhold the row and preview |
| Long text or name | The next word exceeds the 100-grapheme cap, or the first word alone exceeds it | End at the last whole word and add `…`; an oversized first word uses up to 99 whole graphemes and `…` |
| Right-to-left text | `راجع الميزانية` plus a reference to Robin | `راجع الميزانية @Robin` in logical order, with automatic text direction and presentation isolation for inserted labels where needed |
| Unsafe reference wording | Literal internal address or unsupported internal reference kind | `reference`, `conversation`, or `participant` per existing destination policy; never a raw ID, hidden target, or former denied name |
| Two conversations in one DM | Robin is the peer; first messages are `Review the budget` and `Pick a lunch spot` | Distinct titles `Review the budget` and `Pick a lunch spot`, each with place label `Robin`. Headings and topic titles differ without Summary |
| DM peer unknown or denied | DM place is readable but its peer label is not | `Direct message` beside the normal title. No label or link if the place itself is denied |
| Note to self | Proved peer ID equals the bound viewer ID | Place label `Note to self`; no `@` or `#` |
| Group DM | Sample includes Robin, Juno, and two further readable named non-owner speakers | `Robin, Juno +2`; with only Robin named, `Robin`; with none, `Group direct message`. Never show `mpdm-…` or a roster count |
| Group DM gets later messages | More than 32 later messages arrive, all by the owner | Keep the same place label; a later append cannot evict a sampled speaker |
| Configured Summary | Generated title `Budget review`; Summary pending; first body `Review the draft by Friday` | `Review the draft by Friday` in the Summary row slot or preview pin; Summary stays pending |
| Long title and configured Summary | No generated text; first body `Please review the launch budget with the finance team before the planning meeting on Friday morning. Send comments in the draft.` | Title `Please review the launch budget with the finance team before the planning meeting on Friday morning.…`; configured Summary repeats that opening and continues `Send comments in the draft.` Without new words, omit the fallback Summary |
| Named properties | Places launch; Participants Robin and Juno plus two more displayable people; Topics Release | `Places: #launch`, `Participants: Robin, Juno +2`, `Topics: Release` in row chips; same values beside separate preview labels |
| Update or withdrawal | Generated title arrives or access is lost | No new status wording; show the new title, applicable neutral wording, or existing holdback/loading states |

## Technical changes

### Affected files

- `apps/service/src/{attention-live,view-reads,view-rest,view-cohort,reference-resolution,view-writer}.ts` and `apps/service/src/live/{providers,replay,transport}.ts` — stage shared presentation inputs, batch resolution, pace publication against live admission and REST preparation, and retain existing fences.
- `packages/conversations/src/visibility/read-port.ts` and `packages/markdown/src/read-projection.ts` and its text helpers — select eligible messages and DM evidence in sets; project compact normalized text.
- `packages/views/src/projection.ts`, existing preview invalidation hooks, and Sources, Participants, Properties, and Topics name owners — capture effective changes, carry presentation-only sweep work in the existing queue, and signal proof loss. Do not change Slack intake or import.
- `packages/topics/src/{topics,assignment/projection}.ts` and `apps/service/src/{topics-writer,topics-live}.ts` — decorate authorized assignment pages and refresh them on the existing subscription.
- `packages/contract/src/{views,live,topics}.ts`, `apps/mac/src/{live,topics}/`, and shared UI list, preview, and timeline components — carry and display presentation fields without per-row fetches. Update shared styles and lab where needed.
- Focused tests, `context-agent/wiki/code-map.md`, `context-agent/decisions/viewer-scoped-reference-resolution.md`, a decision note about label refresh, and the design-system wiki if styling changes.

### Changes

#### Baseline and architecture

Source inspection at `a1085fa` confirms that live `titleFor` reads `firstText` and REST and reconstructed rows use `conversationViewText`; both cut at 100 UTF-16 units. `previewFallbackTitle` projects normalized Markdown without names, separately from resolved preview messages. Those conversation paths skip originals that are missing. Slack stores `dm_peer`, but the place reader omits it; `rememberPlace` drops unnamed places and timeline follow-ups require a place. Group DM metadata does not establish a roster, `propertyText` prints reference counts, and `Membership.assigned` reads original text. `transport.ts` checks log head as part of the REST fence during preparation and again under the send permit. A changed head can restart preparation at most twice within the same request deadline. These are code findings, not a running reproduction or measured baseline.

Keep the storage and authorized API boundaries in [ADR-004](../adrs/adr-004-persistence.md) and [ADR-005](../adrs/adr-005-api-and-live-updates.md). Follow [content](../concepts/content.md), [views](../concepts/views.md), [properties](../concepts/properties.md), [reading](../concepts/reading.md), and ADRs [018](../adrs/adr-018-account-references.md), [021](../adrs/adr-021-consumer-inputs.md), and [024](../adrs/adr-024-markdown-renderer.md). Display labels are not authority or inputs to models, formation, or view operations. No migration or backfill. If a migration proves necessary, return to review; 0047 is taken, any approved migration must avoid clock and random values, and 47 must be added to `priorBrowseSchemas` in `apps/service/src/browse-preparation.ts`.

```mermaid
sequenceDiagram
    participant R as Live or REST read
    participant P as Shared presenter
    participant D as Authorized SQLite read
    participant M as Mac client
    R->>D: Prove placements, reconstructed cohort, or assignment
    R->>P: Stage proved rows and configured fields
    P->>D: Read normalized prefixes and resolve distinct keys
    P-->>R: Return title, place, and display values
    R->>M: Publish under current grant and marker checks
    M->>M: Patch stable item and occurrence keys
```

#### One fallback and one place formatter

1. In authoritative member order choose the first readable, non-deleted message with `original_missing = false`. Once chosen, an empty or absent normalized pair ends the search. If every readable placement lacks an original, keep existing row/preview admission and use the generic title. Prove the normal row, reconstructed cohort, or topic membership before passing member identities to the presenter. Use this one rule for live, normal REST, reconstructed rows, preview, and topic assignment. Never read original text to fill a fallback.
2. Read normalized UTF-8 prefixes up to the existing 8,000-byte cap. Use `parseDisplayBody` and share the trusted reference and destination rules with `projectDisplayBody`. Add compact text projection over the same parsed tree, without serializing full display Markdown for a row. Keep safe link labels, filenames, image alt, and emoji text; keep only the safe web host of an unlabeled autolink. Flatten quote text, list items, and table cells; discard block code, long inline code, HTML, definitions, unsafe tokens, and incomplete clipped constructs. Use `Code` when code is the only displayable content. No target inference from labels or unanchored syntax. Literal authored prose is not a directory reference.
3. Resolve exact accounts with the same reader-scoped proof and label precedence as the messages. A shared formatter removes any existing leading `#` from channel names and adds exactly one. A mention consumes that wording without adding another. A denied place reference stays `#channel`; DM place names get no prefix. Use the formatter for conversation mentions, header and timeline places, Places, and reference group headings. Do not change Settings samples or wording.
4. Select a usable generated title under existing property proof and freshness rules; otherwise use the excerpt or `Conversation`, never the place label. Prepare heading inputs before optional preview message work and share label decisions with the first eligible message when rendered. If optional projection expires, use existing omission behavior, not a different resolution. Use existing support-withdrawal and destination safety rules for generated content; don't rewrite literal names by matching their spelling.
5. Use word boundaries and grapheme-safe caps of 100 for the title and 160 for the snippet, including `…`. Only split a word that is too long to fit as the first word, and then only between whole graphemes. Only rows force one-line layout. Preserve meaningful boundaries for preview wrapping; share compact words, punctuation, and truncation decisions across surfaces. To suppress a duplicate fallback Summary, compare retained content before a projector-added ellipsis, ignoring layout whitespace. When both fields come from the same excerpt, require at least one additional word or display token, such as an emoji, in Summary. Use no synthetic tail-only fragment.

#### DM evidence and property delivery

- Admit the DM place before reading `dm_peer`; batch peer keys with exact-account lookups in the same binding. Compare the peer ID with the verified viewer ID to detect self. Keep a stable `PreviewPlace.key` for an admitted DM with neutral wording. The existing shown-message, place-key, author-key, date, and time-gap rules decide turns. Two unknown authors never join by label.
- For group DMs, read at most the earliest 32 stored source-message slots for each distinct admitted source/place. Use the existing source/place/time index with a stable storage tie-break whose query plan does not scan past the bounded slice. Limit slots before dropping owner, tombstones, missing originals, or denied accounts. Keep a tombstone's slot but do not name its author from that slot. Dedupe proved speakers by account ID, order them by first appearance in the slice, show two readable names, and count only additional readable names from that sample. Do not use later slots to fill gaps, infer a roster from mentions, parse `mpdm-…`, or ask Slack.
- Check an append against the indexed slice boundary once per touched place, at most 32 slots. An append after a full slice does not start a sweep. An insertion into the slice or a change to early author evidence can change the label; compare that place's formatted before/after display once in the write transaction. Queue only the changed place key. The sweep finds its lead, Places, mention, and group heading consumers; access loss also purges immediately. No per-message history rescan.
- Add optional `displayLabels: { names: string[]; more: number }` only to set Places, Participants, and Topics records on existing row and preview wires. Validate up to two bounded nonblank plain names and nonnegative overflow. Keep reference `value`, state, freshness, and identity-based operations unchanged. Keep reference group IDs and existing name-based heading order. Resolve only configured properties. Use optional `placeLabel` in row display fields and on topic assignments for the DM qualifier; use the existing place field in the preview.
- Add optional plain `fallbackText` only to Summary property records in the shared row and preview-pin wire shape, including pending, empty, and set with unusable generated wording. The service supplies it only when no generated Summary can be shown and the excerpt passes the distinct-content rule. The client considers it before discarding non-set display properties. A usable generated Summary wins; pending remains pending and no synthetic `value` is set. Validate the 160-grapheme cap. Apply the same rules to live, normal REST, reconstructed rows, and pins. No new endpoint, frame type, or compatibility layer.

#### Rename discovery and view readiness

1. Extend #213's `beforeHeadingWrite` capture and commit comparison to exact-account labels (including checked personal overrides and support), place names and peers, group sample labels, participant names and proof, and owned topic names and admission. Compare effective display once per changed input after derived writes, in batches. Equivalent values and irrelevant metadata schedule no presentation work. Use `referenceHeadingChanged` for the affected reference bucket, including a DM bucket whose derived name changes. Normal heading work does not wait for the sweep.
2. Store presentation work in `view_dirty_refs` under reserved `@labels:` keys with `opened = false`. Two numbered target buckets distinguish the frozen active wave from incoming keys; an active cursor key encodes the bucket and last row address, or a start sentinel. At page commit replace the cursor key and record the page's changes atomically. At completion remove only that wave's keys and activate any pending bucket. Use a separate job key in existing writer job machinery; rollback or a stale lease cannot commit events or advance the cursor. Store no labels, excerpts, or rendered rows.
3. Exclude `@labels:` from ordinary dirty rows, lag counts, and structural/group cleanup; replace clear-all deletion with deletion scoped to the ordinary entries applied. The sweep does not touch `input`, `applied`, or `ready`. Ordinary writes can settle, stream and send current names while a sweep is in progress, without clearing or rewinding it. Births and repairs behind the cursor use the ordinary field path. Access fences and genuine unready views retain their current behavior.
4. Keyset-page admitted Browse addresses at up to 32 per page, once per frozen target set, not per target or view. Stage the shared presenter's dependencies: normalized first-message refs, configured property refs, displayed places, and peer or sampled speaker accounts. Match canonical dirty keys, including inputs that currently yield neutral wording. Only a dependency that can affect an actual display slot merits a row invalidation; respect generated-value precedence, hidden properties, truncation, and overflow. Compare before/after display where available, keeping former wording transient and never using it as authority. If restart loses former values, restrict recovery to those dependency matches and ignore byte-identical patches on the client. For a changed group sample the dirty key is the place, not every sampled person or conversation.

#### Publish bounded slices without invalidating in-progress reads

- Use existing identity-only `field` invalidations and batch admitted row refs before replay projection; coalesce by view and item. Replace only affected group headings or buckets under existing proof. Use existing selected-preview invalidation, including the no-name notice when a later message may hold the changed reference. Refresh loaded topic assignment data through the existing personal-topics subscription and retain equal rows by address. Names never enter the log, job payload, or diagnostics. Field-only updates do not move items.
- Pace the producer at one log-writing slice at a time, up to 32 row addresses and fewer where view fan-out or encoding requires it. Yield after commit so affected attached streams get their existing post-commit replay turn. Use in-process admission completion or close, not client acknowledgment, polling, or a sleep. Backpressure and disconnection use existing recovery; they do not pin a slice. Keep successful replay to the admitted committed head with one existing caught-up marker there. No earlier acknowledgment or altered preview-refetch semantics.
- **Protect a fixed cohort of REST reads before each next log-writing slice.** The bounded-read transport registers each list and preview request from its first preparation admission through assembly and final send, using its existing request identity, abort signal, and absolute deadline. Just before the presentation publisher can commit a slice, freeze the currently preparing requests under the same admission ordering used for the commit. If any are active, defer the **cosmetic head advance** outside the publication permit until that fixed set has submitted, failed, closed, or reached its original deadline. A request still waiting for its first readiness admission and with no captured read is not holding a fence. A protected request's existing restart does not extend protection. Do not consume a page cursor or log an empty wake to defer it.
- **Guarantee a sweep turn between cohorts.** Requests arriving after the set freezes can still prepare; they cannot add to the set or delay its release. Once it drains, give the pending slice its commit turn before freezing another set. A late request whose attempt overlaps that one head advance may use its existing restart and is eligible for the next set if still preparing. Each deferral is bounded by the last original deadline in a fixed set from the existing 16-request preparation pool: no more than the existing 2 s request window, no new timer window, and no renewal on new arrivals. Release on the existing deadline/abort or completion signal; hold no reader or writer permit while waiting. Page continuations remain event-driven, not timed retries.
- Only the sweep's presentation-only log commits yield this way. Structural, access, and ordinary message writes keep priority and may still invalidate a read. Keep `sameFence` checks for head, revision, publication, coverage, and importing, and keep readiness checks before capture and send. Do not skip log positions, restamp a prepared response, or relax access checks. If healthy-stream bursts or protected reads cannot fit the existing guards, return to review rather than changing marker semantics or raising limits.

#### Access loss and publication races

| Name source | Signal and immediate action |
| --- | --- |
| Exact account mention, author, DM peer, sampled speaker | Source-account removal/denial, binding loss, or withdrawal of checked personal-label support. Use existing preview purge and view access fence/holdback immediately, not the sweep. Re-admit only current authorized wording or the neutral fallback. |
| Referenced or containing channel or DM | Place removal, viewer place-access loss, or untrusted Slack binding/gate. Use the existing Sources/View access fence and preview purge. Remove the place label, target, and speaker names; a denied place is not merely unnamed. |
| Participants and Topics | Participant binding, property, or support withdrawal; topic access loss, retirement, or lost name proof. Signal the existing view and preview fences and the topic subscription's withdrawal or holdback where assignments are affected. |
| First message, normalized pair, or early speaker evidence | Message/cohort withdrawal, tombstone, or pair removal. Preserve #213's hard purge for lost proof. Repairs without an existing field notification also invalidate the admitted row. |

If no affected set is proved at withdrawal, use existing conservative holdback. Purge staged and displayed rows, headings, properties, preview, lingering selection text, and loaded topic pages that could carry the name. Retain only opaque selection intent and geometry. Check access at capture, encoding, and final send using existing publication fences. No older result restores purged wording, and an early purge does not advance the checkpoint.

#### Bounds, measurements, and verification

- Stage up to 32 row inputs per window and query at most 32 keys per lookup namespace per query. Deduplicate positive and negative keys across windows of a fenced attempt; do not reuse resolved names across attempts. Load the early group sample once per distinct admitted place per attempt. Batch prefix and placement reads; bound candidate pages before applying permission filters. Use an equivalent fast path only for demonstrably plain prose. No Slack, model, or per-row profile calls.
- Keep the 25 ms live work guard including proof and encoding, the 2 s list read deadline, and existing restart count. Measure on the same synthetic host store before/after at about 1,000 conversations: opening All, opening during a rename wave, saving a message, a directory rename burst, import processor time, and redraw. Include the 1,500-row list case and two sizes with identical repeated keys. Record lookup queries and keys, pages and patch counts, reader/writer work, sweep deferral and settling time, response time and restarts. No names or content in measurements. Clearly slower is a defect, not a reason to widen budgets.
- **Wording and parity:** Test every wording example through live and normal REST rows; also cover reconstructed selection, titles and pending Summary. Test the same mention in live, REST, reconstruction, preview heading/message, and topic assignment. Assert distinct DM titles without Summary, Unicode boundaries, no raw token or hidden target, one channel prefix, owner exclusion, participant/account distinction, and generated-title precedence without a selection move. Check a configured longer Summary with extra words and a near-duplicate with only a truncation difference.
- **Queue and renames:** Force an account rename, a channel rename, equivalent and shadowed writes, and hundreds of account names in a burst. Assert affected rows and groups only, no names in the log, no healthy-stream snapshot or unrelated redraw. Count lookup work at two sizes. Park a nonfinal sweep page, open All and save a message; prove the cursor survives and the save streams. Force rollback, lease loss, birth behind the cursor, an append that would evict a speaker under a newest-32 rule, and a historical insert or withdrawal affecting the early slice.
- **Active-read contention:** With a real rename wave ready to publish, start All and preview reads, stop them after capture and again before send, and release the sweep slices at each barrier. Verify the pending cosmetics cannot advance the head during the fixed cohort; release the reads and assert both submit current authorized content within the existing deadline with zero sweep-induced restarts in the protected cohort. Start a late request after the cohort freezes and prove it cannot delay that slice; under repeated arrivals the sweep advances between cohorts and the late request uses at most one cosmetic restart before becoming eligible for protection. Use a controlled clock and cancellation to show a stalled protected read releases the gate at its original deadline. Separately commit a structural change and a denial during protection: they must advance normally and still invalidate or purge the staged response. Assert head-only markers and current group proof between slices and on reconnect. No timing sleeps or new retries.
- **Browser and host:** Reproduce the AI-off #172 symptom on baseline and repeat the synthetic rehearsal with `tools/reingestion/show-app.mjs`. Cover DM and group DM rows, headings and turns, code, file-only, long names, and unbroken `Participants` in both densities, themes, and narrow width. Check keyboard focus, nonzero scroll, selection and reading position during updates and denial. Use invented data and no live Slack or models. Prefer unit and focused in-process coverage. Integration runs only in existing CI shards capped at 600 s; add nothing slow, move no shards, raise no budgets. Run `pnpm verify` before implementation signoff where permitted and report unrun groups separately. Spec authoring did not run the app, measurements, or verification.

#### Alternatives and risks

- Reject full row rendering and profile fetches; they add costs and authorization paths the compact projection does not need.
- Reject a persisted reverse index or resolved-label store for this slice. Measure the bounded sweep first and return to the owner if it misses budget.
- Reject the newest-speaker window and Slack machine names. One churns during ordinary messages; neither proves membership. An early slice trades coverage for stability.
- Reject ignoring cosmetic head changes in the REST fence, extending the request deadline, or sending partial caught-up markers. A bounded producer yield keeps admission and marker meaning intact.
- Out of scope: #129 animation and redraw redesign, #216 artwork, #159 preview property layout, search, rendered tables, scroll and sticky-header changes, and formation. Proposed concept wording only: “Views display reader-resolved excerpts when generated text is unavailable. A direct message keeps its conversation title and adds a separate place label. A group direct message may name observed speakers, not a roster.”

## Task list

- [ ] **Story: Read one safe fallback across surfaces**
  - [ ] **Task: Project compact normalized text**
    - **Description**: Add the shared compact display projection, destination safety, and Unicode bounds.
    - **Acceptance criteria**:
      - [ ] Wording fixtures pin exact outcomes for markup, links, files, emoji, RTL, and clipping without rendering Markdown in rows.
    - **Dependencies**: #149 reference resolution.
  - [ ] **Task: Stage first eligible message inputs**
    - **Description**: Batch proved first-message, normalized prefix, and place inputs for ordinary and reconstructed rows, previews, and assignments.
    - **Acceptance criteria**:
      - [ ] Deleted, denied and original-missing placements are skipped; missing or empty normalized pairs on eligible messages do not trigger legacy or later-body reads.
      - [ ] All-missing readable conversations remain admitted and repeated keys are batched.
    - **Dependencies**: Task: Project compact normalized text.
  - [ ] **Task: Share title selection across reads**
    - **Description**: Apply generated precedence and compact fallback in every required surface, keeping a separate DM qualifier.
    - **Acceptance criteria**:
      - [ ] The AI-off mention matches across all surfaces. Two conversations in the same DM retain distinct titles without Summary.
      - [ ] Generated title replacement preserves the item, selection and place qualifier.
    - **Dependencies**: Task: Stage first eligible message inputs; Task: Name proved places and direct messages.
- [ ] **Story: Present names without changing identity values**
  - [ ] **Task: Name proved places and direct messages**
    - **Description**: Batch peer and early speaker evidence, centralize channel spelling, and keep proved neutral DM place keys.
    - **Acceptance criteria**:
      - [ ] All DM wording cases and channel prefixes match the table. DM turns join by proved identity. No hidden target or machine name appears.
      - [ ] A later append does not rotate the sample or start a sweep; a changed early sample queues its exact place.
    - **Dependencies**: #149 reference resolution.
  - [ ] **Task: Carry property presentation metadata**
    - **Description**: Add bounded `displayLabels` and Summary-only `fallbackText` to existing row and pin records.
    - **Acceptance criteria**:
      - [ ] Live, normal and reconstructed REST rows and preview pins display configured fallback Summary without changing pending state; generated text wins and duplicate fallback text is omitted unless it adds content.
      - [ ] Authorized properties show two names and overflow, exclude the owner from Participants display, and keep reference values and operations unchanged.
    - **Dependencies**: Task: Stage first eligible message inputs; Task: Name proved places and direct messages.
  - [ ] **Task: Keep text updates in place**
    - **Description**: Draw the named properties and separate qualifiers in stable shared UI slots; add lab coverage for shared style changes.
    - **Acceptance criteria**:
      - [ ] Browser updates preserve selection, row height, focus and reading position. `Participants` remains whole and author visibility remains configured.
    - **Dependencies**: Task: Share title selection across reads; Task: Carry property presentation metadata; Task: Publish bounded changes to head.
- [ ] **Story: Refresh changed names without blocking unrelated work**
  - [ ] **Task: Capture effective name changes and proof loss**
    - **Description**: Extend name-owner capture and scoped group hooks; route genuine proof loss through existing immediate purge and fence paths.
    - **Acceptance criteria**:
      - [ ] Equivalent and rolled-back writes create no refresh work or name-bearing log records. Forced loss after capture cannot publish old wording.
    - **Dependencies**: Task: Name proved places and direct messages; Task: Carry property presentation metadata.
  - [ ] **Task: Sweep presentation work independently**
    - **Description**: Use namespaced dirty-target buckets and a durable cursor in existing dirty keys, separate from structural readiness and cleanup.
    - **Acceptance criteria**:
      - [ ] Park a sweep and prove All opens and a message save streams without erasing its cursor. A coalesced wave scans once and survives rollback and lease loss without storing names.
    - **Dependencies**: Task: Capture effective name changes and proof loss; Task: Share title selection across reads.
  - [ ] **Task: Publish bounded changes to head**
    - **Description**: Batch affected row replay and pace log-writing slices at existing publication signals. Before each slice, defer to a fixed cohort of in-progress list and preview reads within their original deadlines, then give the slice its turn.
    - **Acceptance criteria**:
      - [ ] Healthy streams handle a directory burst without a snapshot, whole-list redraw, or partial caught-up marker.
      - [ ] Forced sweep publication during All and preview preparation does not exhaust either read's restart or time budget. Late arrivals, deadline, and cancellation cannot starve the sweep.
      - [ ] Structural and access changes still invalidate during protection, and replay never publishes stale names or partial groups.
    - **Dependencies**: Task: Sweep presentation work independently.
- [ ] **Story: Verify and document the slice**
  - [ ] **Task: Compare matched work on synthetic fixtures**
    - **Description**: Run focused verification, browser matrix, and matched operator measurements under existing limits.
    - **Acceptance criteria**:
      - [ ] Report counts at both list sizes, burst behavior, list and preview contention, import/save/open costs, and redraw. Report verification groups and any limits honestly.
    - **Dependencies**: Task: Keep text updates in place; Task: Publish bounded changes to head.
  - [ ] **Task: Update agent documentation**
    - **Description**: Document scoped label refresh, read protection, and replay limits; update the code map and reader-resolution decision.
    - **Acceptance criteria**:
      - [ ] Remove the obsolete claim that list titles are unchanged. Document shared styling in the lab and wiki if changed; edit no other human-owned artifact.
    - **Dependencies**: Task: Keep text updates in place; Task: Publish bounded changes to head.
