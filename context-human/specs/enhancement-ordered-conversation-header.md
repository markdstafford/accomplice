---
created: 2027-01-01
last_updated: 2027-01-01
status: complete
issue: 159
specced_by: autocatalyst
---
# Enhancement: Use each view’s ordered properties at the top of a conversation

**Scope check:** This slice needs no database migration, concept change, or ADR change. It does not build Done & muted or its defaults (#146), change which message opens first (#163), or build a shared reading and triage page (#165). If any of those becomes necessary, stop and bring the change back to review.

**Safety rules**

The owner uses this Mac and the installed Accomplice app every day, and the Mac CI runner is this same Mac. These rules apply to every agent, test and script.

1. Don't stop, restart, update, profile or read the data of the installed app. Don't touch its service, port 43127, any Keychain, login items, launch jobs, ~/Library/Application Support/Accomplice*, or ~/accomplice-installed.
2. Use temporary folders, spare ports and made-up data. Never stop a process this run did not start.
3. Run one test file at a time, with no full integration run.
4. Make no live model calls. Put no Slack data, names, tokens or workspace emoji names in code, tests, logs, screenshots or GitHub.

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) lets a view choose its preview properties. [Grouped views, sidebar pins, and triage](feature-grouped-views-pins-and-triage.md) reuses the preview in a fixed triage queue. This enhancement changes the open conversation and its settings, not the list or queue rules. It follows [Reading](../concepts/reading.md), [Views](../concepts/views.md), [Properties](../concepts/properties.md), and [UX](../concepts/ux.md).

## What

The view’s order and dividing line decide what leads and what sits under **Details**. To do starts with the most important open ask and the state; Catch up and All start with the state. As you read on, the title, actions and any above-line ask stay in reach. List preview and triage use the same header. A design lab fixture shows how it works in reading mode without building that mode.

## Why

You should be able to tell what someone wants from you and where the conversation stands without hunting through messages. You should also be able to check other facts without changing what a different view shows or losing your place deeper in the conversation.

## User stories

- A reader can see the full wording of the leading ask and the state, and keep the ask and actions in reach while reading a long conversation.
- A reader can change the order and line for one view, then reopen it without changing another view or its rows.
- A reader can see what Details reveals when they open it, and keep their place if something changes above the message they are reading.
- A reader can distinguish unfinished work from an out-of-date result. They stop seeing old wording as soon as the app learns that access was withdrawn.

## Design changes

### Opening and editing

```mermaid
flowchart TD
    A[Open a conversation in a view] --> B{Preview is admitted}
    B -->|No| C[Show the existing waiting or error state]
    B -->|Yes| D[Show title and ordered header]
    D --> E[Open Details to see supporting facts]
    D --> F[Scroll with title, actions and any above-line ask in reach]
    D --> G[Open View settings and choose Shown when open]
    G --> H[Move a property or the divider]
    H --> I[Save the order and line for this view]
    I --> D
```

Rename **Pinned preview properties** to **Shown when open**. Keep **Shown on rows** separate. Put a labeled **Details** divider at any gap in the ordered list, including before the first entry or after the last. Give the divider and entries keyboard move controls, and preserve focus on the moved control. Pointer reordering uses the same list. Moving the divider changes only the split. Moving an entry keeps the divider at the same numbered gap, so the entry can cross it. Removing an entry above the line moves the line up by one; removing one below leaves it in place. Add new entries at the end, below the divider. Do not show a divider against a filtered order: search can find or add a property, but clear the search before moving entries or the divider. Keep the existing save, failure and retry controls. Apply confirmed changes without reopening the conversation.

List a saved Title entry in its real position as **Title (always shown at the top)**, and count it when placing the divider. Keep the entry in storage, with no remove control or duplicate add option. If it was never in the order, show it as a note outside the list. In either case the title appears once, as the heading.

Below the editable order, list **Included in Details by default** for unlisted Why, Places, Participants and Topics, in that order. They appear in Details only when they have something the reader can see. This fixed set gives old views useful Details without changing saved choices, and gives the removed place heading a home beyond the timeline. It applies whether or not a fold has been saved. **Add to order** puts a default into the editable list so it can move above the line or take a different place below it. **Return to default** removes the explicit entry without hiding the fallback. Other unlisted properties stay available to add but do not appear automatically. Label **Also asked** as automatic, not a reorderable property.

### The header at the opening position

The owner chose this layout on December 31, 2026. A To do example:

```text
Release checklist for the sample build        [Actions]
✧ Confirm which package should go out first.
Waiting for your reply
Details ▸
[first message]
```

1. Put the title and actions on the same row, aligned to the title’s first line. Let a long title wrap in full. Keep existing action names, scope checks, shortcuts and narrow list More behavior. Triage keeps its Open in source button, queue rail, decisions and progress. Remove the separate place label in both modes, including from triage’s fixed pre-scroll row. That row becomes a single, end-aligned **1 of N** status line at its natural height, with shared spacing and no empty place slot or minimum height inherited from the old heading. It stays outside the scroll area. The timeline still names each place, and Places can show it as a property.
2. After the title, walk the above-line order. Skip Title, empty and inaccessible entries. The first entry with something to show gets a full-width lead row. A ready generated ask uses a 14 px spark in the accent text color and normal text color at weight 500. Mark it as generated for assistive technology. Never give the description the tint, outline or highlight of the original ask message. State leads in the same style, with the same spark and generated label, and no **State:** prefix. Every other ready property keeps its catalog label even when it leads: for example, **Message count: 12**, not **12**. Pending wording has its own style below.
3. Other above-line facts follow in order in muted text. Wrap between facts where possible; do not scroll them sideways. Keep labels such as **Participants** intact and let values wrap. If the ask follows another lead, show it in its ordered place on a separate line with its spark and full wording. Do not put ask and state on one line, shorten the ask here, or add a dialog to read it. Leave out the facts area if nothing remains.
4. Put **Details** on its own row directly before the content it reveals. Start collapsed on a new conversation. Preserve open or closed state through same-conversation refreshes and confirmed view edits. Omit the control and section if there is nothing to show. Show explicitly ordered below-line entries first, then the unlisted defaults in their stated order, then **Also asked**. The old attention headline is **Why**, once, in its explicit slot or under Details by default. If Top ask is ordered, exclude its ask ID from Also asked, even if Top ask is below the line. If Top ask is not ordered, put all open asks under Also asked, most important first. Deduplicate by ID, not wording. Handled asks do not become open asks. Message order and original-message highlights stay unchanged.
5. Put the existing link failure notice after the Details disclosure and all expanded Details content, immediately before the messages. If Details is absent, put the notice between the header and the messages. The notice does not create a Details section. Its appearance and dismissal count as passive height changes.

### Unfinished, stale and named values

Show **Accomplice hasn't finished reading this.** once, in the first eligible pending generated slot in display order. It leads only if that slot is above the line and no earlier entry has something to show. Otherwise it stays in its slot among the facts or in Details. Use muted text, normal weight, no label and no spark. With Top ask then State, a ready ask leads and an unfinished state follows; an unfinished ask leads and a ready state follows. With a confirmed empty ask and State next, State leads. A denied or unproved value does not show the unfinished sentence.

Keep authorized stale wording with **May be out of date**. The marker can move onto its own line but must not break. Give Places, Participants and Topics up to two permitted names in the existing value order, plus `+N` for remaining distinct entries with permitted names. Never count an inaccessible entry or fall back to raw IDs or a count by itself. Use neutral wording such as **someone** for an unresolved person mention, not its raw handle, supplied label or link.

### Scrolling, disclosure and focus

At the top, the full title and ask are in the normal scroll flow. Once the title scrolls away, keep a compact first line with title and actions and, only if an authorized ask is above the line, a second line with that ask. Keep it even if another property led. Only the compact display uses ellipses. Keep an unbroken stale marker beside a stale compact ask; the description gives up space first. Do not pull an ask out of Details. State, Details and messages scroll normally. In a short window only the compact lines stay, not the full title or ask. Keep one active heading and action set so compacting does not duplicate focus targets or lose focus.

Use different anchors for a deliberate Details toggle and a passive change. The unobscured viewport starts below the compact header when it is shown.

| Position before the change | Deliberate Details toggle | Passive change, including a late value, resize or link failure notice |
| --- | --- | --- |
| Scroll position zero, even if a message is visible | Keep the top at zero; let the messages move. On expansion, if the first line of detail falls below the viewport, scroll only as far as needed to reveal it with the toggle still in view. | Keep zero. The header stays at the top, even if a visible message moves. |
| Partway down, with the Details control visible | Keep the control at its prior viewport offset where possible. On expansion, move only enough to show the toggle and the first line of detail if they would not both be visible. On collapse, keep focus on the toggle and allow normal scroll-bound clamping. Do not compensate by anchoring a message. | Keep the first visible message at its prior offset if there is one. If no message is visible, keep the first visible header row or Details control in place, without scrolling ahead to a message. |
| Scrolled past the header and Details control | There is no duplicate or sticky toggle. Scroll back, or let keyboard focus reveal the actual control before activation, then use the rule for its visible position. | Keep the first visible message at its prior offset. Do not jump to Details just because its contents change, even if it is expanded. |

If a very short viewport cannot fit the toggle and the first line together, keep the focused toggle visible and put the detail immediately after it in the same scroll flow; the next downward scroll reveals it. On expansion from a normal viewport where both fit, both must be visible. Passive message anchoring applies only while the same message is still admitted and scroll bounds allow. If the anchor disappears, use the nearest surviving authorized message. Do not restore any anchor from a withdrawn conversation. Reveal a focused timeline target below the compact header, and keep the existing narrow-action focus fallback.

## Technical changes

### Affected files

- `packages/contract/src/views.ts`, `packages/contract/openapi/v1.json` and contract/SDK tests — add the optional fold and check old replies and settings publication.
- `packages/views/src/{catalog,model,projection}.ts` — validate and save the merged definition; put explicit folds on newly inserted shipped views only.
- `apps/service/src/{view-rest,view-reads,conversation-presentation,reference-resolution,display-names}.ts` and `packages/attention/src/{asks/view-read,judgments}.ts` — supply allowed wording, freshness and ask IDs in the existing preview read. Leave row reads unchanged.
- `apps/mac/src/live/{view-settings,item-actions,conversation-timeline,scroll-anchor}.tsx` — edit the split, assemble the shared header, and handle the disclosure, message and focus anchors in the existing scrollers.
- `apps/mac/src/live/triage-mode.tsx`, `packages/ui/src/components/triage.tsx` and `packages/ui/styles/shell.css` — remove the place prop and old heading layout, keep the compact progress status, and leave the queue and decisions alone. Update `packages/ui/src/lab/grouped-views-specimen.tsx` and `packages/ui/src/components/live-view.test.tsx` for the changed triage panel.
- `packages/ui/src/components/live-view.tsx`, shared styles and the design lab — provide the common header, disclosure and list, triage and reading fixtures. Keep UI components free of service calls and use shared controls and tokens.
- `context-agent/wiki/{design-system,code-map,reading-contracts}.md` — update the shared design rules and the view, preview and scroll wiring with implementation. Add no one-off client style and edit no other `context-human/` document.

### Changes

#### Scope and prerequisites

The renderer from [#154](enhancement-render-safe-read-only-markdown.md) and private per-description format from [#173](enhancement-normalize-generated-asks-and-attention-reasons-and-validate-their-references.md) are prerequisites. The checkout has both; neither proves that arbitrary header text is Markdown. This slice keeps existing generators, ranking, initial message selection and timeline behavior. It blocks #165 and can run alongside #160 after the prerequisites land. Done & muted has no current view key. Whichever of R2 and #146 lands second sets that view’s insert-only default with Topics, Participants and Last activity above the line. Do not add it here.

#### Save the split without rewriting old views

Add optional integer `previewFold` to the shared definition and patch. It counts stored entries before the line. Validate zero through the merged `pinnedPreviewProperties.length`, inclusive, in the writer before changing the definition or publishing settings. `PATCH /v1/views/:viewId` keeps authentication, action receipts, `200` with the saved definition, `404` for a missing view and `400 invalid_request` for bad input. Keep catalog, uniqueness and length checks. An order-only patch can retain a valid stored fold; a patch that shortens the list past that fold must send a valid replacement in the same request.

Store the field in `definition_json`. Extend the strict `savedDefinition` read and check the same bound on saved definitions. A missing fold means the full saved order is above the line. The fixed Details defaults and automatic Also asked are display rules, not edits to that order. Reads, startup and unrelated view edits do not populate a missing fold. The first successful **Shown when open** edit sends order and fold together. For shipped views inserted for the first time, use fold 2 for To do’s `topAsk, state` and 1 for Catch up and All’s `state`. Keep the existing insert-on-conflict-do-nothing behavior. No read repair or backfill.

Use the existing settings publication for the edited view. Split by the confirmed definition, not by pin response order. A fold-only change requires neither a property refetch nor a placement rebuild. Reuse still-admitted fields by key on order edits and use the normal preview read for newly requested fields. Ignore responses superseded by a newer request. Do not remount the timeline or reset selection.

```mermaid
sequenceDiagram
    participant Mac
    participant Writer as View writer
    participant DB as View JSON
    participant Read as Fenced preview read
    Mac->>Writer: PATCH order and fold
    Writer->>DB: Validate merged definition
    Writer->>DB: Save and record settings together
    Writer-->>Mac: Confirmed definition and existing settings update
    opt Newly selected fields are needed
        Mac->>Read: Read the same item in the same view
        Read-->>Mac: Authorized fields and read marker
    end
    Mac->>Mac: Split and render without remounting messages
```

#### Keep wire compatibility and installed recovery separate

Use the shared contract for client and service. Add optional fields only. Keep endpoints and errors, regenerate OpenAPI, and run the released-contract checks without changing the baseline or weakening validation. Test replies without a fold. The installed app and service ship together; an optional field is not a promise that an older strict decoder accepts it. If a supported released client path rejects the change, stop and report the exact path before choosing a compatibility change.

Source inspection confirms that `packages/store/src/storage-release.ts` checks the numbered store read-only and rejects a writer version below its floor. Numbered preparation advances the floor before the normal writer starts even on the same schema. `tools/reingestion/numbered.sh` stages a verified earlier data folder and exchanges the whole folder; undo does not run the earlier release against the new JSON. Undo is limited to eligible pairs, including no undo to 1.0.0. Other cases use the existing restore path. Do not change startup or maintenance. Verify only with synthetic stores and isolated helpers, never by running installed maintenance.

#### Project only authorized header values

Keep the current `GET /v1/items/:id/preview?view=…` envelope, authorization, marker, no-store behavior and errors. Read the saved property set plus Title, the fixed Details defaults and the existing ask snapshot. Do not scan the catalog for values. Treat `topAsk` and `whyHeadline` as special preview projections so generic pending fallbacks do not become false unfinished indicators. Use the following distinctions before serializing, not after interpreting text in the app.

| Service read result | Top ask and Also asked | Why |
| --- | --- | --- |
| Ready, including a still-authorized stale value | `asks.state = set`; emit the projected outstanding list and `headlineAskId`, in its existing order, with `stale`. If Top ask is ordered, any `topAsk` pin uses that same projected description and freshness. The app picks the headline by ID from `asks`, never from the pin string. | Emit one `whyHeadline` pin with `state: set`, authorized wording and `stale`, whether explicitly ordered or defaulted. Use the checked current-cohort attention headline; do not draw a second copy from `attention.headline`. |
| Confirmed empty | `asks.state = empty`, with existing authorized handling data; an ordered Top ask can have an empty pin. Do not draw Top ask, Also asked or a pending sentence for this slot. | Emit an empty `whyHeadline` pin only for a proved empty result. The app draws nothing for this slot. |
| Genuinely unfinished | `asks.state = pending` only when the ask slot is authorized and the private state proves an unfinished calculation. An ordered Top ask may have a pending pin, but the client checks `asks.state`. Show the sentence in that slot only if Top ask is ordered. No Also asked. | Emit a pending `whyHeadline` pin only for a scope- and support-checked pending attention result. The app can show the sentence in the Why slot. |
| Denied or withdrawn | `asks: null`; omit `topAsk`, and set any otherwise-admitted `attention.topAsk` to `null`. No description, heading or unfinished sentence for these asks. | Omit `whyHeadline`. If the attention object would carry withheld headline or evidence, use its existing nullable representation. No headline fallback or unfinished sentence. |
| Not proved for a rebuilt conversation | `asks: null`, no `topAsk` pin and no ask in attention metadata. Do not borrow the previous cohort’s result. | No `whyHeadline` pin and no prior-cohort attention fallback. With the current reconstructed reader, `attention: null`. |

Today the ask reader collapses denied and unfinished to the same pending value. Keep the private reason through the preview read: prove the current owner and cohort, use the stored-slot reason for unfinished versus withdrawn, and withhold inconsistent snapshots or missing ledgers rather than calling them unfinished. For Why, retain the distinction at the existing attention row and support check: a current checked pending result can produce pending; a missing row, failed support check or result from the wrong cohort or route cannot. Absence of proof is not confirmed emptiness. Neither case needs a new public denial field. For ordinary properties, also omit withdrawn or unproved values rather than passing a generic pending placeholder. Treat `attention` as action metadata, not a second source of header wording. Any duplicate authorized ask in that object must use the same projected wording, or be null. Do not change action authorization or ask handling.

Use plain noninteractive text for titles and asks. Read `descriptionFormat` from the same authorized record as the ask text. Only `normalized-v1` can go through the shared read-only Markdown projection. Resolve its permitted references there and emit plain wording, not Markdown, internal destinations or a public format flag. Legacy and unknown formats stay literal except for neutralizing unsafe internal reference text and resolving recognized source mention syntax or raw handles. For title and legacy mentions, use an exact source reference or a unique handle match backed by the readable cohort and current reader permit. Use the reader’s permitted display name. Ambiguous, missing, denied and unproved mentions get the same neutral wording. Never guess the format from punctuation, trust a supplied label, or scan workspace-wide names. Keep the existing authorized title fallback if no title remains usable. Leave message rendering unchanged.

Reuse `propertyDisplayNames` and `displayLabels` for named facts. Deduplicate by identity and admit names before counting. Send no inaccessible refs or raw counts in the header projection. Use read-attempt-local deduplication and chunks of at most 32 keys for names and handles. Reuse the current name, anchor and support proofs; do not add SQL per reference, extra requests, a reusable name cache, background fill or list row work. Keep paced yields, the 25 ms reader-thread work limit, the deadline and `503` behavior. Discard staged wording and bytes if the read fence changes. A hard invalidation wins over a soft refresh in the same range.

#### Put access checks before layout

Mount full and compact header content inside the existing admitted preview boundary. As soon as the app applies an item, support or reference withdrawal, remove the old title, ask, names, Details contents and unsafe actions together, including active tooltips or callbacks for that scope. Do not wait for a replacement read. Reject late replies by existing document stamp, access and preview markers, and currentness checks. Only a new admitted read can supply replacement wording. Ordinary filter exits still use existing list and triage rules. A soft refresh can retain already authorized wording but does not authorize actions against the old read.

Extend the preview `ScrollAnchor` across header and timeline. Capture pre-change position and the anchor type from the scrolling table before layout changes. For passive message compensation keep only the message ID and its offset from the unobscured viewport edge; use the measured compact height for compensation and focus scrolling. For explicit toggles anchor the disclosure control, not the first visible message. One owner compensates scroll; do not also let browser anchoring apply the same change. Do not counteract intentional scrolling or preserve old header nodes or text through a hold. If access to the conversation is lost, clear its anchor and use existing selection and focus reconciliation.

#### Verification and limits

Review withdrawal first, then saved choices, reading position and read cost. Test ask, no ask, both mixed pending states, stale, several asks, an empty Details section and a labeled numeric lead in list preview, triage and the reading fixture. Add reversed order, zero fold, legacy Title and equal wording with different ask IDs. Use controlled gates for late replies and fence changes. Check narrow and short windows, both themes and densities, reduced motion, and keyboard focus. Use the one CSS pixel tolerance only for anchors that must hold and can fit within scroll bounds. Test reveal and clamping separately. Compare like-for-like synthetic read work and batch counts. Use existing content-free diagnostics; drive budget failures with controlled clocks, not sleeps or elapsed-time assertions.

Run only one test file per invocation, with no full integration run. Keep cases within the 600 s integration shard limit and account for CI running two to three times slower than this Mac. Do not run an unfiltered `pnpm verify` if it would break those restrictions. Report permitted checks and any groups not run. This draft was checked against source at `6fb0247`; no app, service or tests were run.

**Alternatives not taken:** Backfill would rewrite an absence that already has a safe meaning. A new public denial or format flag is unnecessary because the service can project authorized wording and use existing null and pending states. Separate sticky copies or mode-specific headers would make it easier for old wording or focus targets to survive a withdrawal.

## Task list

This is planning output for human review, not authorization to implement.

- [ ] **Story: A view remembers what it shows when open**
  - [ ] **Task: Validate and persist the fold**
    - **Description**: Extend the shared definition and patch, validate the merged bounds, and set insert-only defaults through existing settings publication.
    - **Acceptance criteria**:
      - [ ] A legacy Catch up or All view keeps its saved order above the line and gains permitted unlisted Why, Places, Participants and Topics in Details without writing JSON. Reopening and unrelated edits do not populate the fold or overwrite existing choices.
      - [ ] Zero and the list length pass. Fractions, negative values and values beyond the merged length return `400` without a definition or publication write. Test shortening with and without a valid replacement fold.
      - [ ] New defaults, old replies without a fold, generated OpenAPI and released-contract checks pass. A synthetic older writer is refused before using newer JSON; an eligible earlier copy retains its old definition.
    - **Dependencies**: None.
  - [ ] **Task: Edit the order and divider**
    - **Description**: Rename the settings panel, add keyboard and pointer movement, and explain the implicit Details defaults and automatic Also asked.
    - **Acceptance criteria**:
      - [ ] The first legacy edit submits order and fold together. Moving either changes the current header on confirmation and survives reopening; another view and row settings do not change.
      - [ ] A saved Title counts at its real position and renders once. Adding a default to the order moves it without duplication; returning it to default restores its implicit Details slot. Failed saves retain the last confirmed settings and can be retried.
    - **Dependencies**: Task: Validate and persist the fold.
- [ ] **Story: Only current, permitted wording reaches the header**
  - [ ] **Task: Project checked ask and Why states**
    - **Description**: Carry the private read outcome to preview serialization and use the existing fields as specified in the payload table.
    - **Acceptance criteria**:
      - [ ] Ready and authorized stale fixtures supply matching ask IDs, safe wording and the correct stale flag. Confirmed empty replies produce no entry or unfinished sentence. Genuinely unfinished replies yield exactly the specified pending fields and render the sentence in the first eligible slot.
      - [ ] Denied ask and Why fixtures omit the respective pin and any unsafe duplicate in attention metadata, with `asks: null` when the ask is denied. Rebuilt-cohort fixtures with no proof yield no ask or Why content and no unfinished sentence for either. Test both independently so withholding one does not hide an independently authorized value of the other.
      - [ ] Same-wording asks with distinct IDs survive. Removing Top ask puts all eligible open asks under Also asked in rank order; no handled ask joins them.
    - **Dependencies**: #173; Task: Validate and persist the fold.
  - [ ] **Task: Resolve title, ask and named fact wording**
    - **Description**: Use the shared projection for proved normalized ask text and batch current-reader reference and label checks within the preview read.
    - **Acceptance criteria**:
      - [ ] Only `normalized-v1` enables parsing. Known and unproved mentions and legacy lookalikes produce the specified plain wording with no leaked handle, label, ID or destination.
      - [ ] Places, Participants and Topics show at most two names and only a permitted remainder count. A controlled fence change discards staged labels and text. The populated fixture confirms bounded batches, no extra list work and unchanged `503` on exhaustion.
    - **Dependencies**: #154, #173; Task: Project checked ask and Why states.
- [ ] **Story: Read the same header without losing your place**
  - [ ] **Task: Assemble the shared header and Details**
    - **Description**: Use one header composition and mode-specific action slots. Remove triage’s place prop and render progress as a single intrinsic-height line. Update the triage specimen and component test, and add the reading fixture and shared design rules.
    - **Acceptance criteria**:
      - [ ] All three mode fixtures agree on content and order for the same view. A numeric lead reads **Message count: 12**; State has no prefix, and has the spark when it leads. The generated ask never receives the original message highlight.
      - [ ] Full wording wraps at the top; Participants and the stale marker do not split. No extra place heading remains in list or triage; the timeline still names places. Triage still shows **1 of N** as a status without an empty place slot or oversized heading in a short window.
      - [ ] Empty Details has no disclosure. A link failure notice follows expanded Details and precedes messages, and never becomes a detail itself.
    - **Dependencies**: Task: Edit the order and divider; Task: Resolve title, ask and named fact wording.
  - [ ] **Task: Preserve disclosure and reading anchors**
    - **Description**: Add compact title and ask behavior, measure the usable viewport, and give direct Details toggles and passive changes separate anchoring rules.
    - **Acceptance criteria**:
      - [ ] At scroll zero with the first message already visible, expansion leaves `scrollTop` at zero when the first detail fits, shifts the message down, and shows the revealed content. A short viewport that can fit the control and first line shows both with only the minimum reveal scroll.
      - [ ] Partway down with Details visible, expansion holds the control within one CSS pixel when no reveal adjustment is needed. If the first line would be clipped, scroll the minimum distance to show it and the control. Closing keeps focus on the control and does not restore a message anchor.
      - [ ] Past the header, with Details already open above the viewport, a late detail, a link failure appearing or clearing, and a height change each keep the same first visible message and offset within one CSS pixel where bounds allow. The toggle is not sticky; keyboard focus reveals the real control before activation.
      - [ ] In narrow and short windows and both themes, only the compact title, above-line ask and conversation actions stay pinned; keyboard focus is not hidden beneath them. Verify top alignment during passive changes and the separate fallback for a missing anchor.
    - **Dependencies**: Task: Assemble the shared header and Details.
  - [ ] **Task: Purge withdrawn header content and reject late replies**
    - **Description**: Bind the header, Details and compact controls to the same admitted document and withdrawal checks as the preview. Record the verified wiring and design changes in the agent wiki.
    - **Acceptance criteria**:
      - [ ] While scrolled with Details expanded, a withdrawal removes old title, ask, names, Details content and unsafe actions together before a replacement reply. A controlled late response cannot restore them. Ordinary filter exits keep existing triage behavior.
    - **Dependencies**: Task: Preserve disclosure and reading anchors.
