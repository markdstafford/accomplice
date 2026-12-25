---
created: 2026-12-25
last_updated: 2026-12-25
status: complete
issue: 153
specced_by: autocatalyst
---
# Enhancement: Show readable list titles and snippets

**Scope for approval — #153.** A name write records affected row IDs in the same transaction. Small updates patch those rows; an oversized batch may use one existing list refresh. The cost is **one affected-row search per commit with effective name changes**, not one per import. History import writes directory pages of up to 200 accounts per commit, while later profile results commit one account at a time. A few hundred late names can therefore mean a few hundred searches across admitted rows, each inside a writer hold. Measure that workload before accepting the design. If it makes imports or saves clearly slower, stop for the owner rather than add background work, an index, a read gate, or a higher limit. Group DM labels use exact matches to locally stored Slack handles, not message history or a new membership record. No full message renderer in rows, name editing (#155), switch from accounts to people, Settings wording (#215), visible-row-only drawing, new projection store, table, migration, or live protocol.

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) provides ordered lists, configured properties, and an authorized preview. Build on [reader-scoped reference resolution](enhancement-resolve-visible-references-in-batches-for-each-reader.md) (#149) and [#213's scoped updates and recovery](enhancement-keep-conversation-lists-in-date-order-and-in-place.md). #153 blocks #166 and can run alongside #154–#158 and #161 after their prerequisites land.

## What

Show readable titles and configured snippets with AI off. Use the same fallback in live rows, REST rows, preview headings, and topic assignments. Direct messages show whom the place is named for without replacing the conversation title. Places, Participants, and Topics show permitted names instead of counts. A usable generated title or summary still wins in its own slot.

## Why

Readers should not have to open a row to translate a Slack token or distinguish two conversations with one person. Names should become useful as evidence arrives without moving the reader or remaining visible after access is lost.

## User stories

- A reader with AI off can recognize a conversation from the same wording in the list, heading, and topic assignment.
- A reader can distinguish conversations in one DM, see its peer or known group members, and read consecutive messages from one author as a turn.
- A reader can scan authorized property names in the configured order without gaining an unwanted author prefix.
- A reader can keep their selection and reading position when a name or generated title arrives, including after an oversized directory update.

## Design changes

### Browse and open

```mermaid
flowchart LR
    A[Scan the current view] --> B{Usable generated title?}
    B -->|Yes| C[Show generated title]
    B -->|No| D[Show shared excerpt title]
    C --> E[Open the same conversation]
    D --> E
    E --> F[Show title, place, properties, and timeline]
    F -->|Small name update| G[Patch the displayed wording]
    F -->|Oversized update| H[Restore context from a fresh snapshot]
    F -->|Access loss| I[Purge old wording and re-admit only permitted content]
```

- **Title and place are separate.** Use a usable generated title, otherwise the compact excerpt, otherwise `Conversation`. This includes DM and topic rows, even when Summary is not configured. Show the DM label beside the title in list and topic rows, in the preview header, and in the timeline. Reuse the row metadata area and do not repeat a place already shown in Places. A place label is not an author prefix. In a mixed-place conversation, the eligible title message supplies the lead place and each timeline message keeps its own place. If all originals are missing, the first readable non-deleted placement may still supply a separately proved lead place.
- **Summary.** Show usable generated text in a configured Summary row property or preview pin. Otherwise show the excerpt if it differs from the generated title or adds content beyond the fallback title. A longer Summary may repeat its opening words so it can be read on its own. Suppress a duplicate that differs only in layout whitespace, cutoff punctuation, or an ellipsis. None of All, Catch up, or To do shows Summary by default, either in rows or as a preview pin. Do not change those defaults, replace State or checking wording, or change author visibility or property order. Only rows force a single line; preview text can wrap and rendered message bodies keep their layout.
- **Properties.** Show the first two permitted nonempty names in existing value order, then `+N` for further displayable names. Do not count hidden or unnamed values. Omit the chip or pin if no name can be shown. Participants uses the reader's explicit participant name if one exists; otherwise use the same authorized account wording as messages for the participant's existing name account. Do not choose another account to fill a blank. Exclude the verified owner from the displayed Participants names and overflow, not from the underlying reference value. Keep `Participants` whole on one line in the existing shared preview component; don't redesign the layout (#159).
- **Continuity.** Cosmetic patches keep item and occurrence keys, row height, selection, focus, and scroll anchors. Do not animate the row, remount the list or timeline, or reopen the item. Keep #213's anchoring if a reference heading changes group order. If replay requires a snapshot, use existing holdback: hide the old rows and preview, keep the panel open and preserve opaque selection intent and list/reading anchors, then restore the same still-readable item and position from the fresh snapshot and preview. Do not choose its successor or restore cached names. There is no new banner or reload control. Access loss overrides continuity. Ship any new shared style with a design lab example and `context-agent/wiki/design-system.md`.

### Wording and examples for approval

Fixtures use invented data and assume AI is off unless noted. Source examples are normalized before the fallback reads them. Separators in monospace are literal.

| Case | Input or condition | Visible result |
| --- | --- | --- |
| Mention first | Slack `<@UROBIN> can you review?` with a normalized exact-account reference | `@Robin can you review?`; before enrichment or after denial, `@someone can you review?` |
| Channel mention | `Ask in` and a reference to `launch` or `#launch` | `Ask in #launch`; unavailable: `Ask in #channel` |
| Channel place | Readable channel stored as `launch` or `#launch` | `#launch` in the header, timeline, Places, and reference group heading; never `##launch` |
| Labeled link | `[Budget draft](https://example.test/budget?token=secret)` | `Budget draft`; no destination in the excerpt |
| Bare URL | `https://example.test/budget?token=secret` | `example.test`; `Link` if there is no safe host or meaningful label |
| Short inline code | `Run` followed by inline code `check()` | `Run check()`; no backticks |
| Leading code block | A fenced block followed by `Please review the output` | `Please review the output` |
| Code only | A fenced or indented block, or inline code over 32 graphemes, with no other content | `Code` |
| File only | Readable attachment labeled `budget.pdf` in normalized text | `budget.pdf`; no file ID or destination |
| Image only | Image with alt `Release chart`, or no safe alt | `Release chart` or `Image`; no image or destination in the row |
| Emoji only | `👩🏽‍💻` or custom `:shipit:` | `👩🏽‍💻` or `:shipit:` as text; malformed custom fallback: `:emoji:` |
| Quote | `> Review on Friday` | `Review on Friday` |
| List | Items `Review draft` and `Send notes` | `Review draft · Send notes` |
| Table | Header `Name`, `Status`; first data row `Robin`, `Ready` | `Name · Status · Robin · Ready`; no table syntax or layout |
| First original missing | First readable placement lacks its original; next eligible message says `New plan` | `New plan`; skip the first placement |
| All originals missing | The conversation is readable, but all readable placements lack originals | `Conversation`, no fallback snippet; a separately admitted DM place may still be named |
| Missing normalized pair | First eligible message has its original but no normalized pair; a later message says `New plan` | `Conversation`, no fallback snippet; no original text or later prose |
| Empty normalized pair | First eligible message has empty Markdown | `Conversation`, no fallback snippet |
| Deleted or denied first placement | First placement deleted or inaccessible; next eligible message says `New plan` | `New plan`; if no placement remains readable, withhold the row and preview |
| Long text or name | The next word exceeds the 100-grapheme cap, or the first word alone exceeds it | End at the last whole word and add `…`; an oversized first word uses up to 99 whole graphemes and `…` |
| Punctuation at a cut | A fixture cuts after `Friday.`, `Friday,`, `Friday:`, `Friday;`, `Friday?`, `Friday!`, or `Friday ·`; separately after `(Friday),` or `“Friday”,` | `Friday…`, `(Friday)…`, or `“Friday”…` respectively. Uncut `Friday?` and `Friday!` retain their punctuation |
| Shortcode at a cut | A clipped fixture fits `Ready :shipit:` plus the ellipsis, but not the next word; a shorter test limit fits `Ready…` but not the shortcode | `Ready :shipit:…` in the first case and `Ready…` in the second; never show a partial shortcode or remove its closing colon |
| Right-to-left text | `راجع الميزانية` plus a reference to Robin | `راجع الميزانية @Robin` in logical order; automatic direction and presentation isolation where needed |
| Unsafe reference wording | Literal internal address or unsupported internal reference kind | `reference`, `conversation`, or `participant` under the existing destination policy; no raw ID, hidden target, or former denied name |
| Two conversations in one DM | Robin is the peer; first messages are `Review the budget` and `Pick a lunch spot` | Distinct titles `Review the budget` and `Pick a lunch spot`, each beside `Robin`; headings and topic titles differ even without Summary |
| DM peer unknown or denied | DM place is readable but peer label is not | `Direct message` beside the normal title; no place label or link if the place itself is denied |
| Note to self | Proved peer ID equals the bound viewer ID | `Note to self`; no `@` or `#` |
| Group DM with named members | Stored `mpdm-robin--juno--theo--eli-1` resolves to four readable named non-owner accounts | `Robin, Juno +2`; never the machine name or raw handles |
| Partial or unknown group DM | Stored `mpdm-robin--juno--theo-1`; Robin is named, Juno ambiguous and Theo denied. Separately, no handle yields a permitted name | `Robin` with no overflow; `Direct message` if nobody can be named or the machine name is malformed |
| Configured Summary | Generated title `Budget review`; Summary pending; first body `Review the draft by Friday` | `Review the draft by Friday` in the configured Summary slot or pin; Summary stays pending |
| Long title and configured Summary | First body `Please review the launch budget with the finance team before the planning meeting on Friday morning. Send comments in the draft.` | Title `Please review the launch budget with the finance team before the planning meeting on Friday morning…` (100 graphemes). Summary shows the full 128-grapheme excerpt, including the period and `Send comments in the draft.` |
| Named properties | Places launch; Participants Robin and Juno plus two further displayable people; Topics Release | `Places: #launch`, `Participants: Robin, Juno +2`, `Topics: Release` in row chips; the same values beside separate preview labels |
| Rename, refresh, or withdrawal | Title arrives, rename replay exceeds budget, or a grant is lost | No new status wording; show current wording, the applicable neutral fallback, or existing holdback/loading states |

## Technical changes

### Affected files

- `apps/service/src/{attention-live,view-reads,view-rest,view-cohort,reference-resolution,view-writer}.ts` and `apps/service/src/live/{providers,replay}.ts` — stage presentation batches, discover dependent rows at commit, and project existing row events. Do not change `transport.ts` admission, fences, deadlines, or markers.
- `packages/conversations/src/visibility/read-port.ts`, `packages/markdown/src/read-projection.ts` and its text helpers, and local Sources, Participants, Properties, and Topics readers/writers — prove first-message inputs, resolve names, and capture effective changes. No Slack intake or import changes.
- `packages/views/src/projection.ts` and existing preview invalidation hooks — expose a field-only log path and keep #213's heading and immediate withdrawal paths. Do not change the dirty queue or its cleanup.
- `packages/topics/src/{topics,assignment/projection}.ts` and `apps/service/src/{topics-writer,topics-live}.ts` — decorate authorized assignment pages and refresh them on the existing subscription.
- `packages/contract/src/{views,live,topics}.ts`, `apps/mac/src/{live,topics}/`, and shared UI list, preview, and timeline components — carry and draw display fields without per-row requests. Update shared styles and lab only where needed.
- Focused tests, `context-agent/wiki/code-map.md`, `context-agent/decisions/viewer-scoped-reference-resolution.md`, a decision note about direct label publication, and the design-system wiki if styles change.

### Changes

#### Baseline and boundaries

At `a1085fa`, live `titleFor` reads original text via `firstText`; normal and reconstructed REST rows use `conversationViewText`. Both cut at 100 UTF-16 units. `previewFallbackTitle` projects normalized Markdown without names, separately from resolved preview messages. Those conversation paths skip originals that are missing. Slack stores `dm_peer`, but the place reader omits it and `rememberPlace` drops unnamed places; timeline follow-ups require a place. `propertyText` counts references and `Membership.assigned` reads original text. `mapPlace` keeps the group machine name and `mapMember` stores `member.name` as `source_accounts.handle`; the account table guarantees uniqueness by source/native ID, not handle. History backfill writes each `users.list` result in one transaction and the read schema caps the page at 200. The directory profile phase selects one account and commits one `users.profile.get` result; missing name or photo can lead to this path. These are code findings, not a running reproduction or performance result.

Keep the SQLite and authorized API boundaries ([ADR-004](../adrs/adr-004-persistence.md), [ADR-005](../adrs/adr-005-api-and-live-updates.md)). Follow [content](../concepts/content.md), [views](../concepts/views.md), [properties](../concepts/properties.md), [reading](../concepts/reading.md), and ADRs [018](../adrs/adr-018-account-references.md), [021](../adrs/adr-021-consumer-inputs.md), and [024](../adrs/adr-024-markdown-renderer.md). Display names do not change conversation membership, reference identity, row ordering, grouping inputs, attention, or model inputs. Existing reference headings may change name and group order under #213. No migration or backfill. If a migration is proposed for separate review, 0047 is taken; it must avoid the clock and randomness, and 47 must be added to `priorBrowseSchemas` in `apps/service/src/browse-preparation.ts`.

#### One fallback and one place formatter

1. In authoritative member order, select the first readable, non-deleted message with `original_missing = false`. Once chosen, empty or missing normalized Markdown ends the search. If all readable placements lack originals, retain current row and preview admission and use the generic title. Prove the row, reconstructed cohort, or assignment before passing member identities to the shared presenter. Never read original text to fill a fallback.
2. Read normalized UTF-8 prefixes up to the existing 8,000-byte cap. Use `parseDisplayBody` and share reference and destination policy with `projectDisplayBody`; project compact text without rendering or serializing full message Markdown for rows. Keep safe link labels, filenames, image alt, and emoji wording. Keep only the safe host of an unlabeled web autolink. Flatten quotes, list items, and table cells; skip block code, long inline code, HTML, definitions, unsafe tokens, and incomplete clipped constructs. Use `Code` when code is the only displayable content. Never infer a target from literal wording or unanchored source syntax.
3. Resolve exact accounts with the same reader-scoped proof and label precedence as messages. One formatter removes existing leading `#` from channel names and adds exactly one. Callers consume the formatted place without adding a prefix. Denied channel lookups stay `#channel`; DM places get no prefix. Share the formatter across conversation mentions, preview header and timeline, Places, and conversation reference headings. Settings samples and wording are unchanged.
4. Select generated titles under existing proof and freshness rules; otherwise use the excerpt or `Conversation`, never the place label. Prepare the preview heading before optional message work and share label decisions with the first eligible rendered message. If optional work expires, keep its existing omission behavior, not a different name. Generated wording retains its support-withdrawal and destination checks.
5. Cap title at 100 graphemes and Summary at 160 including `…`. Reserve one grapheme for an ellipsis on truncation. Stop at the last whole word or complete display token that fits; only an oversized first ordinary word may be split, and only between graphemes. Treat custom emoji shortcodes as atomic tokens: if one does not fit, omit the whole token, and do not strip a colon that belongs to a complete shortcode. Trim trailing layout whitespace, separators and prose punctuation from a clipped edge, including `. , : ; ? ! ·`; preserve a closing quote or bracket that fits and matches an opening one in the retained text. Trim punctuation outside that closer. Do not shorten a whole word in order to retain punctuation. Leave uncut punctuation alone. Compare retained content tokens for Summary duplicate suppression, not layout whitespace or punctuation removed at the cut.

#### DM labels and property delivery

- Admit the place before reading `dm_peer` or a group machine name. Batch peer keys under exact-account proof and compare peer ID with the verified viewer ID for self. Keep a stable `PreviewPlace.key` for an admitted neutral DM. Existing shown-message, author-key, place-key, date, and time-gap checks decide turns; two unknown authors never join by their label.
- For an admitted `group-dm`, accept a machine name of the form `mpdm-<handle>--<handle>…-<numeric suffix>`, with at least two nonempty handles and letters, digits, `.`, `_`, and `-` in each handle. Bound it to 1 KiB and 32 handles; malformed or oversized input yields the neutral label, not a partial guess. Match exact stored handles in the same source in sets. No case folding, prefix match, or cross-workspace fallback. Check uniqueness before filtering access so a hidden duplicate cannot make an ambiguous match look unique. Skip missing or ambiguous matches, dedupe by account ID, exclude the verified owner by ID, then require the same permit and safe nonempty reader label as for a message author. Preserve stored order, take two names and count only additional permitted named accounts. Never render the machine name or substitute a raw handle. The match is display evidence, not membership proof or authority for a link or action. If existing data cannot support it, stop for the owner rather than using message history.
- A changed machine name, new or removed handle match, changed ambiguity, or new matched account label can change a group place label. Compare effective wording using both old and new handle keys so a newly matched or newly ambiguous place is found. Message appends do not change the label. Account denial, loss of checked name support, and place denial also use immediate purge.
- On existing row and preview-pin property records, add optional `displayLabels: { names: string[]; more: number }` only to set Places, Participants, and Topics. Validate up to two bounded nonblank plain names and a nonnegative overflow. Keep reference values, state, freshness, and identity operations unchanged. Add optional `placeLabel` to row display fields and topic assignments for the separate DM label; use the existing preview place field. Add optional plain `fallbackText` only to Summary, including pending, empty, and set without usable generated wording. Consider it before dropping a non-set display property. Pending stays pending and no synthetic value is set. Apply the 160-grapheme limit and duplicate rule to live, normal REST, reconstructed rows, and pins. No new route, frame, or compatibility layer.

#### Direct rename update in the name transaction

1. Extend #213's capture-before and compare-at-commit pattern from `beforeHeadingWrite`. Watch exact-account names and checked personal overrides, place names and peers, group machine names and handles, and participant and topic names and their proof. Capture once per candidate mutation and compare after derived writes settle. Former values live only in transaction memory. A no-op, irrelevant photo-only change, or raw rename hidden by an unchanged effective label adds no row discovery, field record, heading replacement, or preview refresh for this feature.
2. For a nonempty effective change set, do one set-based discovery **in that commit** for all changed keys. Check only the first eligible normalized prefix for a trusted opaque reference. Extract candidates once per prefix; compare the parsed kind and full ID, not a substring or look-alike. Join admitted lead places, exact peers, and configured Places, Participants, and Topics values by identity. Compare derived group places using old and new handle evidence and labels, then treat changed group labels as changed place IDs. Check generated-value precedence, configured visibility, truncation, and overflow so a masked name does not generate a row patch. Batch checked property and permit reads. Do not search the entire list per changed account or saved view, and do not retain discovery state across commits.
3. Emit one existing identity-only `view-change` with `event: field` per still-admitted affected `(view, item)`, coalesced with ordinary field coverage in that write. Do not reconcile the row or alter placement or readiness. Use `referenceHeadingChanged` for affected headings only, with #213's existing group publication and proof. Use the existing preview invalidation and ID-free notice for references in later messages. Refresh affected loaded assignment data on the existing personal-topics subscription and keep equal rows by address. The name change and row records commit or roll back together. Never log names, handles, or excerpts.
4. Stage admitted replay row refs and feed them to the batch presenter instead of resolving inside each synchronous `viewRow`. Small updates must patch only affected rows and headings. If one mass rename exceeds `renderBatch`'s existing work or byte guard, use its `snapshot-required` response and the existing single fenced refresh for that batch. No partial marker, extra reset, or retry. One transaction advances the visible head once for its row records, so the ungrouped All read in the isolated bulk test can restart at most once from that transaction. Existing scoped group reconciliation and unrelated writes keep their current publication behavior. Separate profile commits can advance the head separately; do not promise one restart or refresh for an entire import or change admission to hide those advances.

#### Access loss and publication races

| Name source | Signal and immediate action |
| --- | --- |
| Exact account mention, author, peer, or group handle match | Account removal or denial, binding loss, or withdrawal of checked personal-label support. Apply existing view fence/holdback and preview purge. After re-admission show only currently permitted labels or the neutral wording. A denied group member is not named or counted. |
| Referenced or containing channel or DM | Place removal, failure of place access, or untrusted Slack binding/gate. Use the existing Sources/View access fence and preview purge; remove the label, link, and derived member names. |
| Participants and Topics | Participant binding, property or support withdrawal; topic access loss, retirement, or lost name proof. Use existing view and preview fences and topic withdrawal or holdback for loaded assignments. |
| First message, normalized pair, or cohort | Withdrawal, tombstone, pair removal, or cohort reproof. Keep #213's immediate hard purge when former text or name proof is lost. A repair with no covering field event invalidates the admitted row. |

When the affected set is not proved, use existing conservative holdback. Purge staged and displayed rows, headings, properties, preview, lingering selection text, and loaded topic data that could carry the name. Keep opaque intent and safe geometry only. Preserve publication permit and revision/access checks at capture, encoding, and final send. A lost grant invalidates staged output; an early purge never advances the checkpoint and a late result cannot restore old wording.

#### Work bounds and measurements

- **Writer work.** One discovery pass per effective name-changing commit. Candidate work scales with admitted rows, eligible placement candidates, configured reference values, and the touched source directory when handle evidence changes—not rows multiplied by changed keys within that commit. Read placements in indexed blocks and inspect at most one 8,000-byte prefix per admitted row; parse only candidates that may contain trusted changed refs. Match handle keys against the source directory in sets, not by scanning accounts once per handle or group. Inspect each relevant place machine name once per commit. Shared lookup calls take at most 32 inputs or keys per batch. Finish all affected-row discovery in the same write; no continuation or cutoff that silently leaves stale names. Over an import, the work is the **sum of these passes over effective commits**. Bulk snapshot recovery limits replay work, not writer discovery.
- **Read work.** Batch proved rows, prefixes, place and property inputs. Dedupe positive and negative keys within a fenced attempt, including distinct handle matches. Page placement candidates before filtering; never guess a later message because a page ran out of work. A plain-prose fast path must give the same wording. Keep the existing 25 ms live guard, 2 s list deadline, and restart limit. No Slack, model, or per-row profile calls.
- **Matched host check.** At about 1,000 and at 1,500 conversations, compare baseline and changed code on the same synthetic store. Measure opening All, saving a message, a single account and channel rename, a mass rename in one transaction, list redraw, and the import processor. For the import case, use several `users.list`-shaped page commits up to 200 accounts each, followed by a few hundred separate single-account profile commits that supply names for previously unnamed referenced accounts. Include no-op and photo-only controls. Feed invented results locally; do not make Slack calls or combine the profile commits into an artificial batch. Offer ordinary message saves during this workload and measure their wait and completion, as well as total import processor time.
- **Report and decision.** At both sizes, report discovery-pass count by commit shape, total and longest writer hold time for page commits and single-profile commits separately, discovery time within the holds, and total processor time and save latency. Also record candidate rows and placement probes, normalized bytes parsed, distinct keys and SQL reads, row/group patches, snapshots, REST restarts, and redraws. Use counts and timings only. One pass per effective commit is expected even in the single-profile tail; no-op controls should do no discovery. If imports or saves become clearly slower, or ordinary reads miss budget, stop for the owner. The test is not permission to alter import batching, add a background mechanism, or raise a limit.

#### Verification

- **Wording and parity:** Test every table case through live and normal REST rows; cover reconstruction, preview heading/message, and topic assignment with the same mention and eligible message. Pin the 100-grapheme Friday title, uncut Summary, balanced closers, trimmed prose `?` and `!`, intact shortcode when it fits and omission when it does not, oversized word, joined emoji and RTL. Verify configured Summary keeps its state and a duplicate is suppressed. Verify distinct DM titles without Summary and stable selection when a generated title arrives.
- **Group handles:** Force exact match, same handle in different sources, a hidden same-source duplicate, unmatched and malformed values, owner exclusion, denial, and stable order and overflow. Make a handle gain or lose a match and introduce and resolve ambiguity. Only affected place consumers change; ordinary message appends do not change the label.
- **Direct publication and import shape:** Force single account and channel renames without a snapshot and unchanged effective writes with no discovery. Assert affected row/group IDs only, no log names, and atomic rollback after field records are staged. Commit hundreds of renames together across an All preparation barrier to exercise at most one refresh per stream and one restart from that transaction. Separately drive several directory page commits then a few hundred single-name commits at both list sizes. Assert discovery-pass counts by commit type and current wording for consumers across the sequence. Use deterministic barriers for intervening saves and collect hold and latency measurements without making elapsed time a unit-test assertion.
- **Privacy and recovery:** Revoke account, channel, and DM access while displayed and after capture but before send; cover participant and topic support loss. Assert immediate purge and current wording or withdrawal, with no stale result after reconnect. Force oversize recovery with an open panel and nonzero list and preview scroll. Restore the same still-readable item and positions from newly admitted data.
- **Browser and host:** Reproduce the AI-off #172 symptom with `tools/reingestion/show-app.mjs` on the synthetic baseline and repeat after the change. Cover DM and group DM rows, headings and turns, code, file-only and long names, and unbroken `Participants` at both densities, both themes, and narrow width. Use invented data and forced hooks or barriers, never timing sleeps, live Slack, or models. Prefer unit and in-process fixtures; integration runs only in existing CI shards capped at 600 s. Add nothing slow, move no shards, raise no budgets. Run `pnpm verify` before implementation signoff where permitted; report unrun groups. Spec authoring did not run the app, measurements, or verification.

#### Alternatives and risks

- Direct set-based discovery is smaller than background discovery or read-admission coordination. Its main risk is repeated writer work across separate late profile commits, even if an isolated mass rename performs well. The mixed import workload is the acceptance check for that risk.
- Stored handles are fallible display hints, not stable account identities or an access grant. Omit unmatched, ambiguous or malformed matches; never substitute message sampling, a new roster, or network calls.
- Full row Markdown, per-row profile fetches, a reverse mention index, #129 motion/redraw redesign, #216 artwork, #159 property layout, search, rendered tables, scroll/sticky-header redesign and formation are out of scope. The owner approved this concept wording; add it to [views](../concepts/views.md) in this change, and make no other concept edits: “When there's no generated title or summary, views show a short excerpt of the message, using only names you're allowed to see. A direct message keeps its own title, with the person's name beside it. A group message is labeled with the people Accomplice can name, which may not be everyone in it.”

## Task list

- [ ] **Story: Read one safe fallback across surfaces**
  - [ ] **Task: Project compact normalized text**
    - **Description**: Share the parser and destination policy with message display and apply token-safe clipping.
    - **Acceptance criteria**:
      - [ ] Wording fixtures pin the 100-grapheme title, uncut Summary, prose punctuation, matching closers, atomic emoji shortcodes, joined Unicode emoji, and RTL without mounting a renderer in rows.
    - **Dependencies**: #149 reference resolution.
  - [ ] **Task: Stage and share eligible title inputs**
    - **Description**: Batch proved first-message prefixes and use one presenter for rows, replacements, headings and topic assignments.
    - **Acceptance criteria**:
      - [ ] Missing originals are skipped, missing normalized pairs never use later or raw text, and all AI-off mention surfaces agree.
      - [ ] Two conversations in one DM retain distinct titles without Summary; a generated title preserves selection.
    - **Dependencies**: Task: Project compact normalized text.
- [ ] **Story: Display authorized place and property names**
  - [ ] **Task: Resolve direct-message place labels**
    - **Description**: Batch exact peers and source-scoped group handle matches; centralize channel spelling and preserve proved neutral DM place keys.
    - **Acceptance criteria**:
      - [ ] Ambiguity, owner exclusion, grants, order and overflow match the wording table, with no raw handle or hidden destination.
      - [ ] Same-author DM turns join by proved keys and channel prefixes appear once.
    - **Dependencies**: #149 reference resolution.
  - [ ] **Task: Carry and draw property presentation fields**
    - **Description**: Add bounded reference display labels and Summary fallback text to existing row and pin records and draw them with shared controls.
    - **Acceptance criteria**:
      - [ ] Live, REST, reconstructed and preview pin records deliver configured fallbacks without changing pending state; usable generated text wins.
      - [ ] Reference values and order are unchanged; `Participants` stays whole and no author prefix or layout jump is introduced.
    - **Dependencies**: Task: Stage and share eligible title inputs; Task: Resolve direct-message place labels.
- [ ] **Story: Publish changes in the existing write and replay paths**
  - [ ] **Task: Capture effective names and keep loss immediate**
    - **Description**: Compare before/after name inputs including old and new handles, and retain existing heading and withdrawal signals.
    - **Acceptance criteria**:
      - [ ] No-op and masked writes trigger no discovery. Forced name-proof loss before send purges the staged wording.
    - **Dependencies**: Task: Resolve direct-message place labels; Task: Carry and draw property presentation fields.
  - [ ] **Task: Record dependent row fields in the same commit**
    - **Description**: Match normalized refs, proved places and configured property identities in sets; emit field IDs directly without reconcile.
    - **Acceptance criteria**:
      - [ ] One effective commit yields one discovery pass, including with many changed keys. Page and single-profile commits are measured separately; no work is carried across commits.
      - [ ] Only affected rows and headings update; names and row records roll back together, with no names in the log.
    - **Dependencies**: Task: Capture effective names and keep loss immediate; Task: Stage and share eligible title inputs.
  - [ ] **Task: Batch replay and verify existing bulk recovery**
    - **Description**: Stage affected replay refs for batched projection; retain head replay, existing guards and #213 context restoration.
    - **Acceptance criteria**:
      - [ ] Small changes patch in place. One isolated bulk commit causes at most one refresh per stream and one All restart attributable to it; restored panel, selection and positions use fresh admitted data.
    - **Dependencies**: Task: Record dependent row fields in the same commit.
- [ ] **Story: Verify the import tradeoff and retain decisions**
  - [ ] **Task: Measure matched page and profile workloads**
    - **Description**: Compare synthetic baseline and changed runs with directory pages followed by hundreds of single-profile commits and intervening saves, at 1,000 and 1,500 conversations.
    - **Acceptance criteria**:
      - [ ] Report discovery counts, total and longest writer holds by commit shape, processor time, message-save wait/completion, and existing open, replay and redraw measures at both sizes. Return clear regressions to the owner without changing budgets.
    - **Dependencies**: Task: Batch replay and verify existing bulk recovery.
  - [ ] **Task: Verify browser continuity and update agent documentation**
    - **Description**: Run the synthetic browser cases and record the final publication, handle evidence and import cost decisions.
    - **Acceptance criteria**:
      - [ ] Report pass, blocked and unrun checks separately; update the code map and replace the unchanged-list-title note. Any shared style change is covered in the lab and wiki; no other human-owned document is edited.
    - **Dependencies**: Task: Measure matched page and profile workloads; Task: Carry and draw property presentation fields.
