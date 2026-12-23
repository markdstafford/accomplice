---
created: 2026-12-23
last_updated: 2026-12-23
status: complete
issue: 160
specced_by: autocatalyst
---
# Enhancement: Read one timeline across sources and places

## Parent feature

[Live views, preview, and list actions](feature-live-views.md) lets a reader open a conversation beside the list. [Grouped views, preview pins, and triage](feature-grouped-views-pins-and-triage.md) reuses that preview in triage. This enhancement changes the shared message area, not the surrounding header, properties, or actions.

## What

Show the messages in an open conversation as one chronological timeline. Name the first place and each place change, mark local day boundaries, and group nearby messages by the same speaker into turns. Keep each message separately addressable and let readers open permitted people, places, and originals from the timeline.

## Why

A reader should be able to follow an exchange that moves between tools without reconstructing it from separate threads. By showing who spoke, when, and where, the timeline makes the discussion easier to scan. Individual timestamps preserve the path back to the source.

## User stories

- A reader can follow a discussion from Slack to GitHub and back in time order, with each change of place marked.
- A reader can scan turns without confusing two people who share a name or losing the time and original of a follow-up.
- A reader can change the existing appearance preferences and see the open conversation update, including at narrow widths and with avatars off.
- A reader can inspect a permitted identity or open a permitted place or original. When access changes, the old destination disappears and a stale control cannot open it.

## Design changes

*(Added by design specs stage — frame as delta on the parent feature's design spec)*

```mermaid
flowchart TD
    A[Open a conversation in list or triage] --> B[Read one timeline]
    B --> C{Activate a name, mention, place, or time}
    C -->|Still permitted| D{Person or source destination?}
    D -->|Person| E[Inspect a popover beside the name]
    D -->|Place or original| F[Open in the source]
    C -->|No longer permitted| G[Refuse activation and remove stale controls]
    E -->|Dismiss| B
    E -->|Access changes| G
```

### Timeline and turns

- Name the place before the first message and at each subsequent place change, including a return to a previous place. Show a source icon and place name on a rule aligned right or center by preference. Only the name opens the place; the line and icon are inert. Identify the source in accessible text as well as by icon. A known place without an opener has a plain-text name. Show `Place unavailable` once for a consecutive run of unresolved places, without exposing a name, key, or inferred source. Each unresolved message starts its own turn.
- Show a date before the first message and at each local day change. When both markers are due, put the date before the place rule. A new day in the same place does not repeat the place marker. `Dates` selects relative and calendar (`Today · Dec 22`), relative only, or calendar only (`Mon, Dec 21`). Omit the year from calendar wording when it matches the current year in the configured zone; include it otherwise. Relative-only shows only the relative wording. Keep the complete local date, including year, in the date marker's `<time dateTime="YYYY-MM-DD">`. Relative labels count local calendar days. Update them and the year display at local midnight while the pane is open, and catch up on focus or resume.
- At a reading-column content width of **576 px or more**, put the lead author, optional avatar, and short clock in a **168 px** column beside the text. Below **576 px**, put the lead author and full clock above the text. Use **4 px** between messages in the same turn and **12 px** between turns. A follow-up never repeats the visible name or adds a clock line.
- Align each follow-up clock with the first line of its message. At **576 px and wider**, put the short clock in the 168 px author column. Below **576 px with avatars on**, put the short clock in the avatar gutter, not under the avatar. Below **576 px with avatars off**, remove the avatar gutter and put the full clock in a trailing inline slot beside the first line. Reserve **64 px plus a 4 px gap** at the trailing edge in both modes, widening the slot if a localized clock needs more room. This slot is horizontal, not a blank line. `Always` needs no additional room. In hover-or-focus mode, hide the clock visually and reveal it when the message is hovered or contains keyboard focus, including focus on the clock itself. Use the same position and dimensions in both modes. Revealing a clock must not change the message height, move its text, or move the next message.
- Clocks show hours and minutes. In 12-hour time, full includes the day-period marker (`9:02 AM`), and short omits it (`9:02`). In 24-hour time both are `09:02`. Apply `Times` using the system locale's cycle for `system`, or force `h12` or `h23` for the explicit choices. Use the configured zone. A short clock keeps the full clock in its accessible name. Changes apply in place without a refetch. Lead clocks are always visible. An authorized clock links to that individual original. Without an original, keep a keyboard-reachable plain `<time>` with no link role or destination. Clock reveals do not animate.
- Use one ordered message list. Date and place markers introduce the next item without adding headings to the outline. The lead displays the byline; a follow-up announces its own author in accessible text, including when its clock receives focus.
- Use outlined initials with contrasting strokes and letters, from the current permitted name. Use a neutral mark when the speaker is unknown. Names identify speakers; hue and initials are supporting cues. The Settings sample reuses the timeline presentation and formatting with invented, non-actionable data.

Example in 24-hour time: `Today · Dec 22` → `Slack #release` → `Ari 09:00 Ready to test` → `09:08 Build is up` → `GitHub Release rehearsal` → `Ari 09:15 Approved` → `Slack #release` → `Ari 09:21 Thanks`. The Slack messages use the same account; the GitHub message uses a different account for the same person.

### Owner decisions

1. **Preview metadata — confirmed.** The existing preview read always returns the added place table, author key, place key, and original link. The app and service update together.
2. **Authors and person mentions — confirmed.** Open a small shared, read-only popover anchored to the name. Use the approved `GET /v1/accounts/:accountId/participant` read to show only the permitted name, kind, and accounts. Fetch once per opening; close and discard the result on loss of access. On ordinary dismissal restore focus to the invoking name, or to a surviving timeline control or the pane if the name is gone. The new route accepts an account ID rather than changing the meaning of the existing participant path parameter. No new screen, editing, or account actions.
3. **Hue identity — confirmed.** Assign a stable hue slot per permitted speaking account. This satisfies the issue's participant-hue requirement with one connected source. In the synthetic example, Ari's Slack messages keep one slot; the GitHub account uses a different slot. One hue per person across accounts is follow-up work. Do not infer identity from names or look up membership to color the timeline. Turn grouping uses the exact account key.
4. **Photos — confirmed.** Initials only in this issue; photos are separate follow-up work. Leave the shared avatar component ready to accept a photo later, but send no photo URL, load no remote image, and make no CSP, proxy, or cache change.

### Scope and dependencies

At baseline `53672ef`, #142 supplies the five preferences, #154 supplies the safe Markdown renderer, and #149 and #201 supply the reader-scoped preview projection and its bounded read. The list and triage share the message path in `item-actions.tsx`; today it maps individual `PreviewMessage` rows without applying those preferences. Follow [reading](../concepts/reading.md), [content](../concepts/content.md), [conversations](../concepts/conversations.md), [UX](../concepts/ux.md), and [ADR-013](../adrs/adr-013-design-settings.md). This slice can run alongside #159 and unblocks #162 and #163.

Do not change the header or properties (#159), list rows (#153), opening position or jumping between asks (#163), or expand tables, code, or images over the window (#162). Do not add folding, windowing, ask highlights, briefs, participant editing (#155), photos, retained images (#150), a GitHub connector or GitHub-specific service reads, or another preference. Leave `Message shortened.` as the only body text when a message is cut inside a code block. Command-click and Copy link are not part of this patch; keep the shared Markdown control's existing modifier-click and context-menu behavior.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/contract/src/{views,routes}.ts`, `participants/index.ts`, and generated `packages/contract/openapi/v1.json` — extend the preview response and add a typed account-to-participant read. Leave the released baseline intact.
- `apps/service/src/view-rest.ts`, `view-cohort.ts`, and `reference-resolution.ts` — retain proved metadata, encode the preview fields, and count batched place lookups. Reuse `currentConversationPlaces` from `packages/conversations/src/visibility/read-port.ts`.
- `apps/service/src/{app,participant-http,profile-http,profile-writer}.ts` and `packages/participants/src/projector.ts` — register and admit the account-to-participant read using the existing profile request and publication machinery and participant identity projection.
- `apps/mac/src/app.tsx`, `shell/mac-shell.tsx`, `live/{scratch-list,triage-mode,item-actions,read-only-markdown}.tsx`, new `live/conversation-timeline.tsx`, and `profile/profile-live.ts` — share the timeline, feed it current settings, and wire guarded actions and the popover lifetime.
- `apps/mac/src/connection/native.ts` and `apps/mac/src-tauri/{src/main.rs,build.rs,capabilities/main-window.json}` — add the narrow Slack place opener without changing the message or Markdown commands.
- `packages/ui/src/components/{conversation-timeline,conversation-sample,markdown-body}.tsx`, the UI exports, shared component styles, token derivation and pairings, and `packages/ui/src/lab/{component-gallery,settings-specimen}.tsx` — own the layout, clocks, avatars, dividers, and specimens under [ADR-012](../adrs/adr-012-design-tokens.md), [ADR-014](../adrs/adr-014-design-system-enforcement.md), and [ADR-015](../adrs/adr-015-design-system-library.md).
- `context-agent/wiki/{design-system,code-map,preview-reference-verification}.md` and `context-agent/decisions/reading-timeline.md` — record rule 5, code paths, measurements, and decisions. Tests are listed below.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Extend the existing fenced preview

`GET /v1/items/:id/preview?view=…` keeps its current query, view and item checks, errors, marker, admission, and no-store policy. Every successful reply has the added fields, with no query flag or alternate response. The app and service adopt the shape together. Regenerate the OpenAPI artifact and run the existing compatibility check. If the check rejects the added response fields, report the exact failure for review rather than adding an opt-in, changing the checker, or rewriting the released baseline as a workaround.

| Facts | Verified baseline and planned delta |
| --- | --- |
| Already returned | `previewBody` and `encodePreview` send `itemRef`, `marker`, `title`, `place`, `pins`, `asks`, `attention`, `links`, and `messages`. Each message has `id`, `text`, `at`, nullable `author` (label only), and `resolvedMarkdown` (nullable and optional in the schema). `links` has at most the first message's Slack permalink; leave that field unchanged for existing actions. |
| Already read but not sent per message | `previewMessageSlot` reads time and paired-body byte state. `previewMessageInput` reads the bounded Markdown prefix, clipped flag, native author tuple, and native containing-place tuple. `referenceResolution` resolves a permitted author label and opaque account target, but the encoder keeps only the label. The existing `currentConversationPlaces` lookup for place references reads opaque ID, kind, name, and native identifier, but the resolver keeps only the safe name. `cohortMessage` supplies the first message's native timestamp and place to the existing permalink builder; do not repeat that lookup for every message. |
| New data and lookup | Select `message.timestamp` in the existing proved `previewMessageInput` query. The already-bound source is Slack. Resolve distinct containing-place identifiers using `currentConversationPlaces` in native-key mode, in bounded batches. Retain the rows from the existing opaque-key lookup for place mentions actually emitted in Markdown. Derive canonical destinations from those proved place rows and timestamps. No new message, author, or mention query. |

Add one required `places: Place[]` table and three required, nullable fields per message: `authorKey`, `placeKey`, and `originalUrl`. A `Place` is `{ key, name, sourceKind, openable, openUrl }`. Its key is the opaque place record ID; `name` is permitted, nonblank, and sanitized; `sourceKind` drives source display and dispatch. Slack is the only production source in this slice. The client accepts synthetic GitHub data and uses a generic source treatment with no live opener for unknown kinds. `openable` is true exactly when the row has an allowed place `openUrl`; a client without a matching opener still renders plain text. Only include table rows used by shown messages or place mentions in emitted Markdown; use an empty table when none apply. Never construct URLs in the client from labels, keys, or message IDs.

- **Shown message:** `authorKey` is the permitted opaque account target ID, never a native source user ID. `placeKey` points to the permitted named place. `originalUrl` is the canonical original URL if the source, place, and timestamp pass validation; otherwise null. A projected empty body is still shown. `Message shortened.` stays unchanged and may retain separately proved byline metadata.
- **Unavailable or not shown:** Keep the existing wording and slot policy. All three new fields are null for a missing paired body or an unfinished body projection, even if a label was resolved early. No table entry is contributed by that slot. Inaccessible, deleted, or source-original-missing messages omitted by the existing read stay omitted, with no marker indicating their presence.
- **Unresolved author or place:** Without a permitted named author target, show neutral author wording and a null `authorKey`; a proved place and original remain usable. Without a permitted named place, set `placeKey` and `originalUrl` to null, omit the table row, and expose no private spelling. A named, permitted place without a valid place opener stays present as text; its original can still be linked if independently valid.

Preserve the membership scan and newest-first optional projection. Stage metadata only for completed projections in the current attempt. Deduplicate containing places across the attempt, reuse the already-read first-place row and any applicable cached mention rows, and query the rest in chunks of at most 32 before emitting the affected metadata. Yield between queries and bounded staging and encoding steps. At the optional-work cutoff, stop starting lookups and leave unproved metadata null; a discarded or shortened projection must not leave a mention-only table row behind. Retries discard all staged proof and bytes.

For 300 shown messages across three places, with the first place already loaded and the other two uncached, the added data SQL costs **one statement**. It costs zero if all three are already loaded. The general increment is `ceil(uncached distinct containing places / 32)`, **at most ten** for 300 messages. Authors, originals, and mention occurrences add zero statements. Report existing fence queries separately because turn and restart counts can change. Keep the **25 ms per-turn guard**, soft yield target, cutoffs, admission, retries, and fences unchanged. No migrations, stored-message changes, reusable server cache, or `GET /v1/conversations/:address`. The timeline adds no per-message, per-author, or per-place request on render.

#### Order, grouping, and rendering

Consume wire order. The normal read walks projected membership ordinals; the reconstructed read keeps its proved member order. Assembly compares exact source times, then source ID, then source message identifier in ascending lexical order. At equal times across sources keep that returned order, not a sort by source kind, display time, name, or client ID.

In one pass, join the preceding turn only when both messages are shown, share non-null author and place keys, fall on the same civil date in the configured zone, and have an elapsed gap on `at` of at least zero and strictly less than 1,800,000 ms. Compare with the preceding message, not the turn lead. Unknown authors and unresolved places do not group. Two equal names with different keys stay separate; renaming a known key does not split its turn. Get civil dates from zoned date parts. On the spring-forward day in `America/Los_Angeles`, 01:55 to 03:05 is ten elapsed minutes and can group if the other conditions match. Exactly 30 minutes or crossing midnight breaks the turn. Reuse Settings' locale and zone inputs; schedule the next local date boundary, not a fixed 24-hour delay, and recompute on clock or zone change, focus, or resume. Derive short clock wording from the same hour/minute format as full, omitting the localized day-period part and its spacing when present.

Use an inline-size container query against the reading column, not the window. Keep follow-up clocks in inline columns aligned to the first text baseline; use the shared 4 px and 12 px spacing tokens. Size their slots with the clock present regardless of reveal state. Hide visually without removing the control from keyboard or screen-reader access. Keep a flat keyed message list so a new marker or turn boundary does not reparent existing messages. Give each message a DOM anchor derived only from `message.id`; do not key the list or scroller by the read marker. Keep one `ReadOnlyMarkdown` per projected message with existing plain fallbacks elsewhere. Keep controls in context and the `Parsed` memo keyed by primitive body, kind, and layout inputs, not formatting, grouping, or handlers. An unrelated update in the current admitted scope parses nothing; a one-body edit in that scope parses only that body. A genuine hold or withdrawal still removes the protected tree and parse output. A newly admitted tree after a purge may parse again; do not cache those bodies across the barrier or implement scroll restoration here.

Keep an in-memory hue registry scoped to session/binding and conversation. Assign each newly seen permitted account the next stable palette slot; do not rebuild assignments from sorted messages, and do not assign any slot to an unknown author. Exhaust all usable slots before cycling. Keep slots through ordinary refresh and older or newer arrivals; clear on binding/session change or confirmed conversation withdrawal. Use a spare swatch if a semantic slot collides with the configured accent, without changing slot assignments. Verify at least 4.5:1 for initials and 3:1 for the stroke against their relevant surfaces in both themes. Update rule 5 with a narrow allowance for a labeled timeline place-change rule. Add that rule, layout, divider, avatar, and hue states to the UI library, lab, and wiki together, not as one-off styles in the Mac client.

#### Open only current destinations

Extend the `linkIsCurrent()` pattern at the shared preview boundary. At activation, read the live engine, including working-batch invalidations, and match session, view generation, selection, marker, and content/withdrawal barriers. Match the requested action against the current admitted message, place row, or renderer-admitted reference in that message. Dispatch the native command or SDK read immediately after the final check, with no `await` or scheduled callback between them. Intercept default and alternate browser navigation as the shared Markdown link does. Keep ordinary Markdown URLs on `open_markdown_link`; never pass it an internal reference or timeline source destination. Leave existing row-menu actions alone.

For an author or account mention, the new authenticated `GET /v1/accounts/:accountId/participant` takes an opaque account UUID and on success returns only `{ name, kind, accounts }` from the current participant detail identity projection. Keep `GET /v1/participants/:participantId` unchanged. In one committed snapshot per attempt, check the exact account against the connected viewer's account permit, resolve its current non-retired visible membership through the indexed account mapping, and read only that participant's permitted identity fields and accounts. Reuse the existing participant proof and presentation logic; do not compute judgments or scan the participant directory. The returned permitted accounts must still include the requested account. A malformed ID uses normal request validation; denied, absent, or unresolvable accounts get the same `404`. No fallback by name and no fetch of a participant list. A place mention uses the admitted place table and the same opener as the place rule; absent an opener, it is text.

This read costs **one HTTP request and one worker snapshot on the uncontended path**: an exact account check, indexed membership lookup, and a targeted participant projection whose SQL cost depends on that participant's accounts and proof, not the conversation size or directory size. Reuse the profile publication path for the new operation. Take the existing database ID, log head, and view-read revision in the same snapshot; before sending a successful response, compare that stamp and recheck the active binding/access gate under the publication permit. Send no-store; discard stale bytes, honor disconnect, and use the existing profile publication attempt cap of three before returning temporary unavailability. Preserve all existing route behavior. This is not a preview slice and does not spend or change the preview's 25 ms budget. In the fixture, count requests, worker attempts, SQL, and admission outcomes; assert the lookup is scoped to one participant and a revoke before admission cannot publish stale data. Record the measured successful-path cost rather than claiming a fixed SQL count for a variable-size participant.

Bind one popover and its abortable, uncached request to the invoking control and read scope. Reuse the existing profile invalidation subscription, shared with other consumers, while a conversation is visible. Track feed live state and epoch synchronously as notices arrive, before the React commit. While unknown, do not offer a person destination. A preview hold/withdrawal, profile hold/invalidation, lost target, or selection change closes the popover, aborts the request, and discards late results. A denied person lookup closes the popover and exposes no cached detail. On an invalidated render, remove revoked destinations from hrefs, roles, titles, tooltips or portals, and accessible labels before paint. Keep neutral text only where the content is still permitted. A click after an invalidation reaches the live engine must do nothing even if the old DOM is still present. An OS handoff already dispatched before the notice cannot be recalled.

Add `open_source_place` beside `is_slack_permalink`. Accept only the complete canonical `https://app.slack.com/archives/<ID>` string, where `<ID>` is 1–32 ASCII uppercase letters or digits. Reject alternate schemes or authorities, userinfo, ports, extra paths, trailing slashes, queries, fragments, encoded characters, and extra bytes. Require `main` in both the command and Tauri capability. Pass one validated argument to `/usr/bin/open`, without a shell. Keep `open_source` limited to Slack message permalinks and leave `open_markdown_link` unchanged. Synthetic GitHub destinations use an injected opener; production does not dispatch GitHub place or original links in this slice.

#### Verification and risks

| File | CI group | Check |
| --- | --- | --- |
| `apps/service/src/view-rest.test.ts`, `apps/service/src/reference-resolution.test.ts`, `packages/contract/src/openapi.test.ts` | `static-unit`; service units also run in `native-mac` when selected | Required fields in every successful preview; null and omission cases; exact places, mention rows and originals; cutoff and withdrawal before admission; SQL bounds and OpenAPI compatibility. Seed 300+ messages across speakers, places, and days in the injected service suite. |
| `apps/service/src/participant-membership.test.ts` | `static-unit`; also selected native service units | Existing participant and new account routes; exact account mapping through join/split; denied and retired cases; projected fields only; one targeted read on success; withdrawal between snapshot and publication, including same-head permission changes. |
| `apps/mac/src/live/conversation-timeline.test.tsx`, `apps/mac/src/app.test.tsx`, `apps/mac/src/live/read-only-markdown.test.tsx` | `static-unit` | List and triage, chronology and ties, same-name and rename cases, DST, midnight and exactly 30 minutes, all preferences, day/year rollover, prior-year dates and complete machine-readable dates, short/full clock wording and accessible names, hue exhaustion and refresh, stable anchors, stale clicks for authors, account mentions, place mentions, place rules and originals, and late popover replies. |
| `packages/ui/src/tokens/derive.test.ts`, `packages/ui/src/lab/lab.browser.test.ts` | `browser` only | Contrast and accent exclusion, plus timeline states in the existing lab axe pass. The static-unit job excludes UI tests. |
| `apps/mac/src/live/markdown-preview.int.test.ts` and its existing `markdown-preview.test-support` fixture | `browser` | Add one compact synthetic Slack → GitHub → Slack case in both themes. In the same window set the column to 575 and 576 px; check clock positions, 4 px and 12 px spacing, inert rule, exact fake dispatches, and axe at both widths. Tab through times with avatars off. Compare the message height, first text line, and next message position before and after hover and focus reveals at the wide layout and both narrow avatar states. Check the always setting uses the same geometry. With avatars on, check the repeated Slack account keeps its slot and the GitHub account for the same fixture person gets a separate slot. |
| `apps/mac/src-tauri/src/main.rs`, `apps/mac/src-tauri/src/startup/tests.rs` | `native-mac` | Exact place grammar, refusal cases and secondary-window denial, with the existing message and Markdown validators unchanged. Do not launch a browser in native tests. |

Measure the same 300+ message service fixture before and after with `ACCOMPLICE_MEASURE_PREVIEW=1`: report total and max turn CPU, elapsed and permit wait, turns, fence and metadata SQL, restarts, and placeholders. Exercise the actual client timeline with at least 300 nonempty bodies across several speakers, places, and days. Report mount, unrelated update, and one-body edit parse counts and render/commit times; expect **N / 0 / 1** new parses in the same admitted scope. Report slow mounting if observed. Do not assert a tight wall-clock threshold or add folding or windowing. Record observations in the preview verification wiki without names, message text, URLs, or tokens.

A whole-conversation fetch or per-entity requests would move work outside the bounded preview. If the patch cannot preserve admission, or if it needs the whole-conversation endpoint, stop for review rather than changing a budget. Run `pnpm verify` before implementation handback and record any unrun groups and why. Add no work to integration shard 1 and change no timeout, budget, shard assignment, or flaky-test handling. Treat a conversation-read 503, lab tooltip failure, or Slack history wait failure as real. Use only invented data with no live model or Slack calls. Never touch the installed service, its profile, or `~/Library/Application Support/Accomplice*`.

## Task list

*(Added by task decomposition stage)*

- [ ] **Story: Deliver a reader-scoped timeline from the preview**
  - [ ] **Task: Extend the preview contract and projection**
    - **Description**: Extend the existing response in place. Keep permitted author keys, batch places, and derive originals within the current attempt.
    - **Acceptance criteria**:
      - [ ] Every successful preview carries the required place table and nullable fields without leaking denied or unprojected metadata. The request is unchanged, and the OpenAPI check result is reported without introducing an option.
      - [ ] Normal and reconstructed previews retain order; cutoff and withdrawal cases preserve admission behavior.
      - [ ] The 300-message fixture observes the stated one-query case and distinct-place upper bound with no per-message metadata lookup.
    - **Dependencies**: None.
- [ ] **Story: Read the same timeline in list and triage**
  - [ ] **Task: Build the shared timeline presentation**
    - **Description**: Add the shared message layout, outlined initials, date and place markers, and inline clock reveal. Update rule 5 and reuse the presentation in the Settings sample.
    - **Acceptance criteria**:
      - [ ] Full and short clocks follow the selected cycle, and short clocks have full accessible wording. Date labels show a year only when needed and retain the complete machine-readable date.
      - [ ] Follow-ups use the specified inline slots and 4 px gap, turns use 12 px, and revealing any time does not change message height, text position, or the next message position. Follow-up authors and clocks are accessible with avatars hidden.
      - [ ] Contrast and lab axe checks run in the browser group and pass without Mac-client style exceptions.
    - **Dependencies**: None.
  - [ ] **Task: Compose ordered turns and preserve message anchors**
    - **Description**: Replace the shared message loop. Read the effective preferences and zone, group turns, and keep a flat keyed list and stable hue slots.
    - **Acceptance criteria**:
      - [ ] Ties, source transitions, same-name and rename cases, DST, midnight, and exact 30-minute gaps match the spec. Preference and Today changes need no preview fetch.
      - [ ] Prepends, appends, and ordinary refreshes preserve message anchors and hue slots. The fixture distinguishes the two account slots for one person. Unchanged admitted Markdown does not parse again on regrouping or unrelated updates.
    - **Dependencies**: Task: Extend the preview contract and projection; Task: Build the shared timeline presentation.
- [ ] **Story: Open authorized people and source destinations**
  - [ ] **Task: Add the account-to-participant read**
    - **Description**: Register the separately named account route, reuse the scoped participant identity projection and profile publication permit, and regenerate OpenAPI.
    - **Acceptance criteria**:
      - [ ] The existing participant route is unchanged. The new route returns only permitted identity fields for an exact current account, or a neutral denial when it cannot prove the target.
      - [ ] On the uncontended path the read takes one worker snapshot. Tests and measurements cover scoped cost, a join/split, and a lost grant before final admission.
    - **Dependencies**: None.
  - [ ] **Task: Add the strict native Slack place opener**
    - **Description**: Register a separate main-only command and pass a single validated place URL to the OS handler.
    - **Acceptance criteria**:
      - [ ] The canonical path is accepted, alternate URLs and secondary windows are refused, and existing opener policies are unchanged.
    - **Dependencies**: None.
  - [ ] **Task: Guard timeline activation and popover lifetime**
    - **Description**: Wire exact current-read actions, the shared popover and profile invalidations, and the source-kind opener. Remove stale controls and portals as access changes.
    - **Acceptance criteria**:
      - [ ] Authorized actions reach the intended destination. A person action issues one request per opening and none during rendering.
      - [ ] Every revoked destination and captured stale click fails closed. In-flight details cannot reopen a dismissed or revoked popover, and focus lands on a surviving control.
    - **Dependencies**: Task: Extend the preview contract and projection; Task: Compose ordered turns and preserve message anchors; Task: Add the account-to-participant read; Task: Add the strict native Slack place opener.
- [ ] **Story: Verify the patch and record the contracts**
  - [ ] **Task: Measure and verify the complete timeline**
    - **Description**: Run the named checks and before/after measurements on synthetic data without changing CI budgets or installing the app.
    - **Acceptance criteria**:
      - [ ] The compact browser case passes in both themes at 575 and 576 px in one window, including axe, stationary clock reveals, and fake source dispatch.
      - [ ] Report client parse counts and timing, service admission and SQL measurements, any slow mount, and actual `pnpm verify` results and blockers. Integration shard 1 gains no tests.
    - **Dependencies**: Task: Guard timeline activation and popover lifetime.
  - [ ] **Task: Record the timeline decisions and code paths**
    - **Description**: Update the code map, design-system and measurement notes, and the agent decision record for identity, admission, and access.
    - **Acceptance criteria**:
      - [ ] The docs point to the shared UI and lab, service and native boundaries, confirmed hue choice, and stable message anchors for #163 without specifying opening-position behavior.
    - **Dependencies**: Task: Measure and verify the complete timeline.
