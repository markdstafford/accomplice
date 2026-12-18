---
created: 2026-12-18
last_updated: 2026-12-18
status: complete
issue: 142
specced_by: autocatalyst
---
# Enhancement: Add conversation preferences to Appearance

## Parent feature

[Open the Mac client and render a live view](feature-mac-client-live-view.md) introduced service-backed Appearance settings. [Rebuild Settings as a page](enhancement-settings-page.md) defines the current page, field alignment, and save feedback that this enhancement extends.

## What

Add a **Conversations** group to Settings → Appearance. Readers can change avatars, date display, time format, place divider alignment, and when follow-up times appear. A live sample shows how each saved choice looks without opening a conversation. Choices are global and follow the reader to other clients connected to the same service.

## Why

Readers should be able to compare how much detail they see without finding a conversation that has both a follow-up and a place change. Saving those choices in one place keeps readers from having to set them again on another device. This slice also gives the conversation timeline (#160) a stable way to read the same choices.

## User stories

- A new reader can see the default conversation layout and timestamp behavior before changing any settings.
- A reader can change each preference and see its effect in the sample as soon as the change is confirmed.
- A keyboard user can reveal a follow-up time even when avatars are hidden. A screen-reader user can read both times without first revealing anything visually.
- A reader can reopen the app or connect a second client and see their saved choices without affecting another reader's settings.

## Design changes

*(Added by design specs stage — delta on the parent feature's design spec)*

```mermaid
flowchart LR
  S[Settings] --> A[Appearance] --> C[Conversations controls and sample]
  C --> E[Choose a different value]
  E -->|Save confirmed| P[Update sample and show Saved]
  E -->|Save failed or not confirmed| R[Show field feedback and safe retry]
  R -->|Retry save| W[Replay the same save]
  W -->|Save confirmed| P
  W -->|Save still not confirmed| R
```

Add **Conversations** as a distinct, labeled group after the existing Appearance content. Keep Theme and layout, Motion, and the existing motion preview unchanged. Use the shared `ChoiceField` controls and feedback slots, with the same outer field edges as the other Appearance controls. Put the **Sample conversation** directly below the five fields. There is no Apply button, new Settings destination, or navigation from the sample.

| Field | Choices | Default |
| --- | --- | --- |
| Avatars | Show; Hide | Show |
| Dates | Relative and calendar; Relative only; Calendar only | Relative and calendar |
| Time format | System (locale default); 12-hour; 24-hour | System (locale default) |
| Place divider alignment | Right; Center | Right |
| Follow-up times | Hover or keyboard focus; Always | Hover or keyboard focus |

**System (locale default)** uses the app's locale to choose 12- or 24-hour display. It does not read the separate macOS 24-hour clock toggle. Readers who want to override the locale can choose **12-hour** or **24-hour**.

The sample is one invented turn: an initials avatar beside a named author, one plain-text message with a date and time, one short follow-up with its own time, and a labeled place change such as **Slack · #planning**. Hide removes the entire avatar column, not the author or either timestamp. Dates changes the date label, not the main message time. Time format applies to both times. Align the place label to the right edge or center of the sample column. Use spacing and the label to mark the place change without adding a decorative rule, consistent with the [design system](../../context-agent/wiki/design-system.md) and the [reading contract](../concepts/reading.md#one-discussion-across-places).

The main message time is always visible and remains semantic text in reading order next to the date, including with avatars hidden. A sighted keyboard user can read it without moving focus to it; a screen-reader user can reach it with keyboard reading commands. It is not a separate Tab stop.

Give the follow-up group an accessible name from its text and an accessible description from its formatted time in both modes. Keep its semantic timestamp in the accessibility tree and reading order even before anyone hovers or focuses it. In **Hover or keyboard focus**, the group is one Tab stop with a visible focus indicator. Show the time visually while the pointer is over the group or the group has keyboard focus; hide it when neither condition holds. Reserve space so the time does not shift text. In **Always**, show the time without hover or focus and remove the group's Tab stop: there is nothing to reveal. Keep the same accessible name and time description. Neither mode depends on the avatar for access to the times.

Use existing semantic text, spacing, and focus tokens. The sample fits the shared Settings column, including the narrow layout, in light and dark and compact and regular. It introduces no animation. Use the existing Appearance loading, unavailable, pending, failure, and retry treatments. The sample uses defaults until a value is known and reflects confirmed values, not unsaved selections. An unavailable field cannot be edited, and a pending or unresolved save locks only its field. **Saved** appears only for a confirmed change, never for opening the group, focusing a control, or selecting its current value.

## Technical changes

### Affected files

*(Populated during tech specs stage — list files that will change and why)*

- `packages/contract/src/appearance.ts` (re-exported by `index.ts`) — define the five strict schemas, keys, defaults, value type, and typed reader alongside existing Appearance exports.
- `apps/service/src/namespaces.ts` and `packages/sdk/src/rest.ts` — register the five keys in the common composition and include them in `isReconciledUiWrite`.
- `apps/mac/src/settings/preference.ts` — extend the existing per-key controller and expose its typed conversation snapshot. `apps/mac/src/settings/time-zone.ts` and `apps/mac/src/app.tsx` — supply the effective zone to the sample through existing zone wiring.
- `apps/mac/src/motion/appearance.tsx` — compose the separate group and pass confirmed preferences to the sample. Keep labels and select option adapters in the client.
- `packages/ui/src/components/` — add the small synthetic sample beside `appearance-preview.tsx`; reuse `settings.tsx` controls and the existing preview pattern. Keep any necessary sample styling in `packages/ui/styles/` and show it in `packages/ui/src/lab/settings-specimen.tsx`.
- Existing contract, SDK, service, and Mac test files listed below — extend fixtures and assertions without new browser or writer suites. Update `context-agent/wiki/code-map.md`, the Appearance read decision, and the relevant Settings and storage notes. Record any new visual rule in the design system, its lab, and `context-agent/wiki/design-system.md` in the same change.

### Changes

*(Added by tech specs stage — frame as delta on the parent feature's tech spec)*

#### Contract and persistence

Use [ADR-013](../adrs/adr-013-design-settings.md#conversation-preferences) for choices and defaults and the [UX concept](../concepts/ux.md#settings) for placement. `ui` is the namespace, not part of the bare key passed to `registerKey`.

| Config key | Strict JSON values | Default when absent |
| --- | --- | --- |
| `ui.conversationAvatars` | `true`, `false` | `true` |
| `ui.conversationDates` | `"both"`, `"relative"`, `"calendar"` | `"both"` |
| `ui.conversationTimeFormat` | `"system"`, `"12-hour"`, `"24-hour"` | `"system"` |
| `ui.conversationPlaceDividerAlignment` | `"right"`, `"center"` | `"right"` |
| `ui.conversationFollowUpTimes` | `"hover-or-focus"`, `"always"` | `"hover-or-focus"` |

Export `conversationPreferenceSchemas`, `conversationPreferenceKeys`, `conversationPreferenceDefaults`, the derived `ConversationPreferenceKey` and `ConversationPreferences` types, and `readConversationPreferences(values: Partial<ConversationPreferences>): ConversationPreferences` from `@accomplice/contract`. The pure reader fills missing typed values from the defaults and preserves `false`; it does not parse wire records or perform I/O. Keep the theme/layout key set separate so token overrides and their generic Settings loop do not pick up the conversation keys. If the avatar select uses string option IDs, map them to a strict boolean before calling the controller. Never coerce at the service boundary or store `"true"` or `"false"`.

Register each key with `registry.registerKey('ui', key, schema)` in both compositions. Reuse `config_records`, the authorized `GET /v1/config/ui` list and `PUT /v1/config/ui/:key` with `{ value }` and the existing idempotency identity. A valid write changes only its key and returns the committed record and revision. Exact replay does not create another revision. A wrong type or unsupported choice returns `400 invalid_config` without changing the stored record. Other route errors, the wire envelope, and authorization stay unchanged. The list returns only present rows. There are no seeded defaults, migration, backfill, local persistence, or reader IDs. Accomplice runs [one service and database per user](../spec.md), so two clients of that service share values, while another reader's service holds a separate set.

#### Read and save behavior

Extend `AppearancePreference` to manage the five keys in the same session state as the existing fields, using the same validation, availability, and read and revision fences. Expose `AppearancePreference.getConversationPreferences(): ConversationPreferences` as the client read surface for Settings and #160. It selects only confirmed values, with defaults where needed, through the contract reader. Consumers subscribe to `appearance.state` and derive this snapshot on state changes. The getter does not start a read, require Settings to mount, or expose pending intents. List, reading, and triage can use the same surface in #160.

Keep the [existing read schedule](../../context-agent/decisions/appearance-config-reads.md): startup, reconnect, and the existing Settings refresh boundary shared by AI and Appearance. Another client sees saved values on its next existing accepted read, not through push updates. A missing key on a valid initial read is editable at its default without a write. An invalid or duplicate present record is not missing: disable that field and keep the last confirmed value in the same session, or its default if no value has been confirmed. Do not let a bad conversation record block unrelated fields. Replacement of the service session resets values and intents and ignores late replies from the old session.

Send one receipt-backed PUT for a different, available choice. Include all five keys in the SDK's `isReconciledUiWrite` gate so Settings, not the SDK's automatic retry loop, handles an ambiguous result. Apply a value on a valid commit reply or accepted read. On a definite failure keep the confirmed value and use existing retry feedback. For an ambiguous write, reuse an eligible in-flight read or perform one bounded recovery read if needed. Confirm that intent from readback only if its value matches and the revision advances beyond its pre-write revision. If unconfirmed, offer exact replay with the same body and identity. An accepted newer value can still update the sample without claiming the pending intent saved. Do not add polling, a second controller, a read on hover or focus, or a write to initialize any of the five defaults.

#### Sample formatting and boundaries

Expose the existing `TimeZoneReporter`'s effective zone as read-only client state and pass it to Appearance. Use the valid `ui.timeZone` from the existing accepted config read or confirmed report for the current connection. Ignore stale or old-session results. Use the client's OS zone until a valid configured zone is known, and do not let malformed data break formatting. Keep the reporter's existing triggers and write behavior; the sample does not fetch or write the zone.

Use the effective zone for both clocks and for calendar day boundaries in relative and calendar dates. For both the sample and future timeline consumers, `system` means the client locale's default hour cycle as supplied by `Intl.DateTimeFormat` with the locale specified and no `hourCycle` or `hour12` override. There is no native clock-setting lookup and no guarantee of following a macOS 24-hour override that disagrees with the locale. Show hours and minutes in every mode; explicit `12-hour` uses a day period and explicit `24-hour` uses `00`–`23`. Keep the stored value `system` unchanged regardless of locale.

Keep fixed synthetic instants and a fixed reference instant in the sample so the example and tests do not change at midnight. Keep the small `Intl` formatting helpers beside the sample in `packages/ui`, not in the contract. #160 needs the typed preferences and their meanings, not this sample's formatter or markup. Pass data to the shared UI without adding an SDK dependency. The sample never loads real conversation data, links to sources, logs sample or settings payloads, or adds telemetry.

**Scope boundary.** No earlier issue is required. This work blocks the timeline in #160, but does not build it, a message list, reusable turn rendering, or the Markdown renderer (#154). Brief trial selection, per-view properties, and code wrapping are out of scope. Device-local preferences would not follow the reader, and a new settings store or aggregate preference record would bypass the existing per-key path. If this work turns out to require a new store, a migration, a timeline, or a Markdown renderer, stop and ask before expanding scope.

#### Verification in PR CI

| Existing coverage | Add assertions |
| --- | --- |
| Contract `packages/contract/src/index.test.ts` and service `apps/service/src/app.test.ts` | Every listed value validates, each default is exact, and boolean `false` survives the typed reader. Cover wrong types, unknown enum strings, and rejected writes that leave records unchanged. Round-trip all accepted values without seeding defaults. |
| Service `apps/service/src/database-client.int.test.ts` | Extend the existing Appearance writer restart case: write a non-default for each key, reopen the same database in the other composition, read back all five, and replay the same identities without advancing revisions. Use the existing stop/start pair for all keys. |
| SDK `packages/sdk/src/client.test.ts` and Mac `apps/mac/src/settings/preference.test.ts` | Assert that ambiguous PUTs for all five keys are not automatically replayed. Use fixtures to show a separate client reads all saved choices from the same service on its next read and a different service's choices remain unchanged. Cover pending and failed saves, authoritative recovery, stale reads and replies, bad records, no default writes, no extra ordinary reads, and exact replay for representative boolean and enum paths. |
| Mac `apps/mac/src/settings/browser.int.test.ts` and `fixture.test-support.ts` | Start with no stored conversation keys; assert the five defaults and their rendered effects. Select every non-default option and return each field to its default, asserting the rendered effect after confirmation. Pin the browser zone and use a configured zone that changes the clock and calendar day for the sample message. With `en-US`, check **System (locale default)** yields 12-hour time and test both explicit formats. Use one existing layout case with `en-GB` to show the same `system` setting yields 24-hour time; do not run another full sweep. |
| Same Mac browser tests: keyboard, accessibility, and layout | With avatars hidden, assert the main time stays visible and in semantic reading order without a Tab stop. With the pointer outside the sample, assert the follow-up has the formatted accessible description and its time is in the accessibility tree before focus. Tab to the follow-up, verify visible focus and time reveal, then Tab away and verify visual hiding without loss of its accessible description. Also exercise pointer reveal. In Always, assert the same accessible description and visible time before focus, and verify Tab skips the group. Reuse the existing light/dark by compact/regular checks for text legibility, focus, aligned fields, and no clipping or horizontal overflow, including the narrow Settings layout. |

Keep the option sweep in one browser fixture session. Use controlled saves and clocks, not sleeps or elapsed-time assertions. Reuse existing static-unit, browser, and integration checks; do not add a job, browser build, or per-key process start.

**Timing acceptance.** The browser group may add at most **5 seconds** over baseline, and each affected integration shard may add at most **5 seconds** over baseline. The evidence is the pull request's own CI: compare each affected job's test-step duration with the same job on the latest passing `main` run. The operator checks this at the pull request gate; the implementer does not need CI runners or repeated benchmark runs. During implementation, keep the added fixture work small (one browser fixture session for the sweep, no new process starts) and report local before/after timings for the affected files as supporting evidence only, since the Mac is faster than CI. Do not add timing assertions or recurring benchmark jobs. The overall required-check budget remains **600 seconds**. If CI shows a ceiling or the overall budget exceeded, reduce fixture work rather than changing hang guards or dropping coverage. During implementation, run `pnpm verify` and report any group that could not run and why.

## Task list

*(Added by task decomposition stage)*

This is planning output for human review, not authorization to implement.

- [ ] **Story: Conversation choices follow the reader**
  - [ ] **Task: Define and persist the five config keys**
    - **Description**: Export the strict contract and typed reader, register the keys, and extend existing validation, route, and writer-restart tests.
    - **Acceptance criteria**:
      - [ ] The five defaults and all listed JSON values match the contract table. Wrong types and unsupported values return `400 invalid_config` and leave the stored values unchanged.
      - [ ] Fresh storage has no conversation rows. Non-default values for all five keys survive the existing writer restart, and exact replay leaves their revisions unchanged.
    - **Dependencies**: None
  - [ ] **Task: Bind the keys to session-scoped Appearance state**
    - **Description**: Extend the existing controller and SDK retry gate, expose the confirmed #160 snapshot, and test the read and save boundaries.
    - **Acceptance criteria**:
      - [ ] Defaults are read without writes, `false` survives a read, and malformed present records disable only their own fields without replacing confirmed values.
      - [ ] All five keys use the SDK reconciliation gate. Stale replies are fenced, ambiguous saves use the existing bounded recovery and exact replay path, and ordinary reads stay on the existing schedule.
      - [ ] A second client sees all five saved values on its next accepted read of the same service. Switching to another service cannot expose or copy those values.
    - **Dependencies**: Task: Define and persist the five config keys
- [ ] **Story: Readers can compare choices in the Appearance sample**
  - [ ] **Task: Add the Conversations group and synthetic sample**
    - **Description**: Compose shared fields, render one synthetic turn from confirmed values and the effective zone, and document its token-based layout and behavior in the lab and agent docs.
    - **Acceptance criteria**:
      - [ ] The five fields appear under Conversations without changing the other Appearance groups or motion preview. They use the existing field feedback and require no Apply button.
      - [ ] Each confirmed choice changes the specified sample element. Both times use the effective zone and the chosen hour cycle. The System label identifies the locale default. The sample does not access conversation data or start a request.
      - [ ] With avatars hidden, the main time remains visible and both times remain available to assistive technology. The follow-up is focusable for visual reveal only in Hover or keyboard focus mode.
      - [ ] Any new visual rule is in the shared styles, lab, and design-system wiki together. The code map identifies the read surface and sample.
    - **Dependencies**: Task: Bind the keys to session-scoped Appearance state
  - [ ] **Task: Verify sample behavior in the existing browser checks**
    - **Description**: Extend the Settings fixture and browser checks for the choice sweep, locale and zone, timestamp access, themes, and densities. Compare required-check timings without adding jobs or suites.
    - **Acceptance criteria**:
      - [ ] Browser checks prove the rendered defaults, every option's effect after confirmation, locale-default and explicit hour cycles, and configured-zone time and date formatting.
      - [ ] With avatars hidden, browser checks prove accessible timestamps in both modes, visual hover and keyboard reveal in the default mode, and no extra Tab stop in Always. The sample and controls pass visibility, focus, alignment, and overflow checks in light and dark and both densities.
      - [ ] The affected tests run in PR CI. Compared with the latest passing `main` run, PR CI adds at most 5 seconds to the browser group and to each affected integration shard, and required checks stay within 600 seconds overall. Local before/after timings for the affected files are reported as supporting evidence.
      - [ ] `pnpm verify` results and any unrun groups are reported without claiming an unrun check passed.
    - **Dependencies**: Task: Add the Conversations group and synthetic sample
