---
created: 2026-12-01
last_updated: 2026-12-01
status: draft
issue: 50
specced_by: autocatalyst
---
# Enhancement: Row motion styles and speeds

## Parent feature

[Open the Mac client and render a live view](feature-mac-client-live-view.md) supplies the live list, its row effects, and the service-backed Appearance setting. This enhancement replaces its five-style motion matrix and extends its saved preference. It depends on [#47, Design system library](feature-design-system-library.md), and can run alongside [#48, Shared component baseline](enhancement-shared-component-baseline.md). Reuse the shared controls and lab without taking on the broader gallery or Settings redesign.

## What

Appearance offers Slide, Lift, Crossfade in place, and Calm. One speed control edits the selected style’s speed, and the app remembers a separate speed for Slide, Lift, and Crossfade. Calm has no speed. macOS Reduce Motion plays Calm without changing the saved preference. Switching views shows the new list without a row effect. The design lab shows the same styles and speeds on invented rows that arrive, move, and leave.

## Why

A live change should help you see what happened without losing your place. Lift makes the row that caused a reordering easier to follow; Crossfade and Calm avoid travel across the list. Separate speeds let you slow one effect down without making every effect slower. People who saved a retired style can keep working without answering a prompt or changing a setting just to open Appearance.

## User stories

- Enzo can choose Lift to follow the row that moves above the others, or Crossfade to see the change without travel.
- Enzo can give Slide and Lift different speeds and get each speed back when he returns to that style or relaunches the app.
- Enzo can turn on macOS Reduce Motion and see Calm while keeping his chosen style and speeds for when he turns it off.
- A design contributor can compare arrivals, moves, and departures at different speeds in the lab without running the service or changing app settings.

## Design changes

*(Added by design specs stage — delta on the parent feature’s design spec.)*

```mermaid
flowchart TD
    A[Open Settings, then Appearance] --> B[See saved style and its speed]
    B --> C[Choose a style]
    C --> D{Calm?}
    D -->|Yes| E[Hide speed control]
    D -->|No| F[Show remembered speed for this style]
    F --> G[Optionally make a separate speed edit]
    E --> H[Save the explicit edit]
    F --> H
    G --> H
    H --> I{Reduce Motion on?}
    I -->|Yes| J[Play Calm on the next live change]
    I -->|No| K[Play the effective style and speed on the next live change]
```

### Appearance

Replace the existing style options in place. Put one keyboard-operable control named **Speed** beside the style picker, with Slow, Relaxed, Normal, Brisk, and Fast in that order. Show the selected style’s speed immediately when switching styles; remove the speed control from sight and the tab order for Calm. The default style is Slide, and each speed defaults to Normal independently. Selecting a style or changing a speed saves without Apply. Keep the existing loading, saving, rollback, Retry, and focus-restoration behavior except where a newer edit makes Retry obsolete. During Reduce Motion, show the saved choice and speed with the override explanation. The user can still edit what will be used when the override ends.

Report save outcomes in the existing status area. If a read confirms that the save landed but another client’s legacy edit now controls the style, show that resolved style and say, “Motion speeds saved. Another client changed the style.” If the save cannot be confirmed and the legacy revision has changed, say, “Another client changed the style. Choose again to save.” In either case, leave the controls available and do not show Retry for the obsolete edit.

### Row effects

| Style | Row moves | Row arrives | Row leaves normally | Base |
| --- | --- | --- | --- | --- |
| Slide | Glides from the old position to the new one. Displaced rows glide underneath. | Slides in from the left and fades in. | Slides right and fades out. | 280 ms |
| Lift | The changed row grows by 2%, gains a shadow, travels above the other rows, then settles at normal size without a shadow. Displaced rows slide underneath without lifting. | Lands from 102% size without lateral travel. | Lifts and fades without lateral travel. | 1000 ms |
| Crossfade in place | The old position fades out while the new position fades in. No translation, scale, shadow animation, or animated layout. | Fades in at its final position. | Fades out at its old position. | 360 ms |
| Calm | The list takes its new order immediately. A strong tint on the changed row fades. | Appears immediately with the same fading tint. | Disappears immediately; no exit marker. | 1800 ms tint |

Slow, Relaxed, Normal, Brisk, and Fast multiply the applicable base by 2, 1.5, 1, 0.75, and 0.5 respectively. Calm always uses the fixed tint duration. For example, Brisk Slide takes 210 ms while Brisk Lift takes 750 ms. A moving foreground row has an opaque semantic background so other row text does not show through it; explicit fades can still change the layer’s opacity. If foreground rows with final slots overlap, the row later in the final list order appears on top. At the old position of a crossfade and for any animated ordinary departure, show only a content-free silhouette as in the parent feature. Use the [design system’s Motion section](../../context-agent/wiki/design-system.md#motion) as the visual reference.

### Design lab

Replace the small motion specimen with a repeatable synthetic list in both theme previews. Put the same style and speed controls above the specimens. Provide named Arrive, Move, Leave, and Reset actions. Reset restores the fixture without motion or preference changes. Use a fixture with a row that moves past at least two neighbors so reviewers can compare stacking and timing. The previews share local choices; neither reads nor writes app settings. The lab’s reduced-motion control can request Calm but cannot override an OS request for reduced motion.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `packages/contract/src/motion.ts` and `apps/service/src/namespaces.ts` — define the current style and speed contract and register its additive record without narrowing the released legacy write path.
- `apps/mac/src/motion/{preference,appearance,reduced-motion,row-motion}.*` — resolve preferences, save edits, show controls, and apply effects to committed list changes.
- `apps/mac/src/app.tsx`, `apps/mac/src/shell/mac-shell.tsx`, and `apps/mac/src/live/scratch-list.tsx` — pass effective playback settings and a view identity to the row effects; preserve existing selection, focus, and preview ownership.
- `packages/ui/src/index.ts`, `packages/ui/src/components/`, `packages/ui/styles/`, and `packages/ui/src/lab/` — share the motion planner, token-based effects, and controls; add the specimen and browser checks. Leave `mac-compat.css` unchanged.
- `apps/service/src/{database-client,main}.int.test.ts`, Mac preference and app tests, and UI motion and lab tests — verify wire behavior, mixed-version reads, save lifecycle, and playback.
- `context-agent/wiki/{code-map,service-storage,design-system}.md` — record the new wiring, compatibility behavior, and implemented specimen; record the compatibility choice under `context-agent/decisions/`.

### Changes

*(Added by tech specs stage — delta on the parent feature’s tech spec.)*

#### Overview and scope

[ADR-013](../adrs/adr-013-design-settings.md) and the [views](../concepts/views.md) and [UX](../concepts/ux.md#motion) concepts define the preference and playback behavior. [ADR-012](../adrs/adr-012-design-tokens.md), [ADR-014](../adrs/adr-014-design-system-enforcement.md), and [ADR-015](../adrs/adr-015-design-system-library.md) define styling, verification, and library boundaries. Keep the scratch stream, ordering, authorization, and listbox behavior. Do not add saved-view navigation, a settings stream, preferences for other appearance controls, merge or split effects, or a database migration.

#### Architecture and save flow

```mermaid
sequenceDiagram
    participant A as Appearance
    participant P as MotionPreference
    participant S as Service config via SDK
    participant R as Mac rows and shared UI planner
    P->>S: GET /v1/config/ui
    S-->>P: Legacy and current records, if present
    P-->>A: Resolved style and speeds
    A->>P: Explicit style or speed edit
    P-->>R: Pending choice, subject to Reduce Motion
    P->>S: PUT /v1/config/ui/motionPreference with action identity
    alt Valid write reply
        S-->>P: Committed record and revision
        P-->>A: Confirm save; resolve against any known legacy revision
    else Uncertain result
        P->>S: Read back both records
        S-->>P: Current state of both records
        alt Legacy revision changed
            P-->>A: Show resolved legacy style; no Retry
        else Full intent matches
            P-->>A: Confirm save
        else Intent does not match
            P-->>A: Offer Retry with original body and identity
        end
    end
```

The service stores the preference in existing config records. The Mac owns SDK access and preference resolution. The shared UI library owns visual choices, timing, geometry-driven keyframes, and effect rendering; the lab and the Mac call the same code with data. Do not add a workspace dependency from `packages/ui` to the contract or SDK. Keep the contract’s runtime validation authoritative and check type and option parity on the Mac side.

#### Contract, persistence, and compatibility

Keep the logical `ui.motion` setting, but use an additive `ui.motionPreference` key to persist its current shape. An older Mac parses the `ui.motion` record as a strict string enum. Putting `lift` or an object at that key would break its read even though OpenAPI describes config values as generic JSON. Keep the legacy key’s five strings and old-client writes valid. Do not rewrite it from the new client. Register the new key in both service compositions. Its `value` is a strict object:

```json
{
  "style": "lift",
  "speeds": { "slide": "brisk", "lift": "relaxed", "crossfade": "normal" },
  "legacyMotionRevision": 0
}
```

- `style` accepts only `slide`, `lift`, `crossfade`, or `calm`. `speeds` requires exactly `slide`, `lift`, and `crossfade`, each one of `slow`, `relaxed`, `normal`, `brisk`, or `fast`. There is no Calm entry. `legacyMotionRevision` is the last observed legacy record revision, or `0` if absent. Validate the shape on the trusted write path; invalid keys, fields, or values return existing `400 invalid_config`. Retain existing envelope, auth, readiness, and receipt behavior.
- If the current record is absent, preserve legacy `slide`, `crossfade`, or `calm`; map legacy `spring` and `highlight-then-move` to `slide`. With neither record, use Slide. Without a current record, use Normal for all speeds. Initial read, refresh, and Reduce Motion never create records or rewrite values.
- If a current record exists, use its speeds. Use its style only when its legacy revision matches the observed legacy revision, treating absence as `0`. Otherwise use the normalized legacy style. Thus an older-client edit takes effect on the next refresh without erasing speeds. Older clients continue to see and edit only their legacy choice; they cannot display Lift or speeds. A newer Mac reading an older service can still use the legacy preference. A write rejected by that service as `invalid_config` follows the existing definite-failure flow; do not silently save only part of an edit.
- Extend `MotionPreference`’s session cache and pending intent to cover the full preference. A style edit preserves all speeds; a speed edit changes only the selected style’s speed. Keep one in-flight save, validate the returned key, namespace, and full value, and fence late reads and replies by session and intent. A valid reply confirms persistence; resolve the style against the legacy revision already known to the client and apply later legacy edits on refresh. Retain last-confirmed playback on definite failure. Malformed current records use the existing unavailable path rather than silently discarding preferences. Concurrent saves to the current record remain last-write-wins; no multi-client merge is introduced.

**Uncertain saves.** Read both records. Compare the stored current value to the full intended body, including its legacy revision; matching only the normalized style does not confirm a save. Resolve playback from the records actually read. Apply these outcomes after a successful readback:

| Legacy revision on readback | Full intended body stored? | Outcome |
| --- | --- | --- |
| Unchanged | Yes | Confirm the save and clear the intent. |
| Unchanged | No | Keep the intent and offer Retry with the original body and identity. |
| Changed | Yes | Confirm that the save landed, but show the resolved legacy style and the saved speeds. Clear the intent; no Retry. |
| Changed | No | Do not claim the save landed. Show the resolved legacy style and the speeds actually stored, or Normal if no current record exists. Clear the intent; no Retry. |

A failed read uses the existing unavailable path. After a changed revision is observed, never retry the obsolete body or silently replace its revision under the same action identity. A user who wants another change makes a new explicit edit from the resolved preference. That edit gets a new action identity and the latest observed legacy revision.

**Release check.** Keep the released OpenAPI baseline unchanged and run its existing drift and compatibility check. Separately test an older client’s strict legacy read and write against the changed service, including after a newer client saves Lift. If either check exposes a deliberate break, document the exact affected versions and behavior and obtain owner approval in the eventual implementation PR. A passing generic JSON schema check alone is not evidence of old-client compatibility.

#### Playback and effect lifetime

1. Derive the effective style and selected speed from the preference and live media query. If reduced, pass Calm without a speed. Preference or media changes clear obsolete tracks and rebase measurements; they do not replay the last update.
2. After a committed live render, compare row keys and their prior and current slots. Net additions and removals identify arrivals and ordinary exits. In the scratch client, compare committed rank values to distinguish a row that changed rank and moved from neighbors displaced by that change. An index shift alone does not identify the foreground row. A title-only edit, count-only update, or no net movement creates no row-motion track. For Slide and Lift, put changed travelling rows above displaced neighbors. Among foreground rows with final slots, a later final index stacks above an earlier one, regardless of event order or animation start order. Departing silhouettes have no final slot: layer them above displaced neighbors and below foreground rows with final slots, with a later previous index above an earlier one. The Mac and lab use the same ordering rule. Do not alter the stream to carry motion metadata.
3. Commit order, count, selection, and preview immediately; animate presentation only. Use measured geometry for travel and semantic UI tokens for the opaque surface, shadow, and strong tint. Slide moves use translation; its arrivals and exits may also change opacity. Lift uses translation on travel, scale and shadow on lifted rows, opacity on exit, and translation only for displaced neighbors. Crossfade tracks use opacity only. Calm animates only the opacity of a non-interactive tint on the changed row. Temporary effects do not contain row text, descendants copied from the row, or controls. Keep them out of hit testing and the accessibility tree. Support first arrival and the last ordinary exit without keeping a focusable empty list or delaying the empty state.
4. Cancel or replace tracks when another committed change supersedes them for the same row. Cleanup on completion, cancellation, unmount, or view change removes placeholders, temporary styling, and stacking state; an older completion callback cannot remove a newer track. When a withdrawal arrives, remove the item’s effect immediately and do not start an exit or animate the resulting withdrawal-only reflow. Rebase without effects on initial load, catch-up, snapshot replacement, holdback, layout-only changes, and changes of view identity or generation. Use view identity as well as generation so two views at the same generation cannot animate into one another. No navigation routes need to be added to test this reset.

#### Security, privacy, and observability

Keep existing authorization and session cache isolation. Do not preserve row content outside the current projection for animation. Use only invented data in the lab, tests, and review evidence. Keep the lab out of packaged builds. Use existing config errors and visible save status; add no per-row logs, event telemetry, metrics, or alerts.

#### Verification, alternatives, and risks

- Table-test all five multipliers against all three moving styles and every style with reduced motion on and off. Assert animated properties and targets, not just that an animation ran. Use deterministic Mac tests for cleanup, withdrawal during an effect, selection and preview continuity, holdback, layout reset, and a new view with the same generation.
- Preserve existing preference test scenarios and assertions; update retired choices and fixtures for the new contract rather than removing regression coverage. In a deterministic test, start a save, advance the legacy revision while it is pending, lose the write reply, and return both records. Cover both a matching and a nonmatching current record. Assert the resolved legacy style, stored speeds, correct status, no Retry or extra PUT, and a fresh identity and revision on the next explicit edit. Also assert that an unconfirmed save with an unchanged legacy revision can still retry the original body and identity.
- In the browser lab and Mac WebView, check an arrival, a move past neighbors, and an ordinary departure for all styles. Verify opaque foreground stacking in light and dark, compact and regular. Include a shared-renderer browser fixture with two overlapping foreground rows and a displaced neighbor. Assert that the later final row is above both, even if its change is processed first. Check keyboard operation and focus, and local and OS reduced motion, including toggling during movement. Use synthetic stream frames or the lab for ordinary exits; scratch hide is a withdrawal, not an exit fixture. Run existing Mac, UI, contract, service integration, and boundary checks plus the lab browser and axe matrix. Record automated results and manual evidence separately in the eventual implementation PR.
- Replacing the released string in place would be smaller but would break old clients. Saving one global speed would be simpler but would make a speed picked for Slide carry over to Lift. The additive record and style-specific values avoid those costs. A full readback match distinguishes persistence from the style that currently wins. Dropping intents whose legacy revision has changed prevents a Retry loop without overriding the newer edit. Test rapid updates to guard against stale visual effects.

## Task list

*(Added by task decomposition stage. Planning only.)*

- [ ] **Story: Keep the saved motion preference compatible**
  - [ ] **Task: Add the current contract and writer registration**
    - **Description**: Export the four-style and speed contracts, register the additive preference record in both service compositions, and retain strict legacy string validation at the old key.
    - **Acceptance criteria**:
      - [ ] All four styles and five speed values round-trip under the existing config receipt path. Invalid styles, missing or extra speed entries, a Calm speed, and invalid legacy revision values return `400 invalid_config` without changing the record.
      - [ ] The legacy reader and writer still accept the released strings after a Lift save. The OpenAPI check passes against the released baseline, or an exact deliberate break is documented and owner-approved in the eventual PR.
    - **Dependencies**: None
  - [ ] **Task: Resolve and save the complete Mac preference**
    - **Description**: Extend the existing controller to resolve both records, remember each speed, and save the full preference with its existing receipt and session behavior.
    - **Acceptance criteria**:
      - [ ] Both retired styles resolve to Slide and Normal when no current record exists; load and refresh send no writes. A later explicit change persists and survives reconnect and relaunch. An older-client edit takes effect on refresh without erasing speeds.
      - [ ] Style switches preserve each speed. With an unchanged legacy revision, a full readback match confirms a lost reply and an unmatched intent retries the same body and identity. Definite failures roll back, stale replies cannot win, and unavailable settings do not block the list. Existing preference regressions still pass.
      - [ ] With a legacy edit during an uncertain save, a matching current record shows the saved speeds and legacy style, while a nonmatching record does not claim success. Neither offers Retry or sends another PUT. The next explicit edit uses a new identity and the latest observed legacy revision.
    - **Dependencies**: Task: Add the current contract and writer registration
  - [ ] **Task: Update Appearance motion controls**
    - **Description**: Show the four styles and one shared Speed control while preserving the Appearance save, error, and focus flow.
    - **Acceptance criteria**:
      - [ ] Keyboard selection reaches the style and speed choices. Speed follows the selected style and is not visible or focusable for Calm. Busy and unavailable states prevent overlapping or invalid writes.
      - [ ] Reduce Motion explains the override without changing displayed or stored preferences. Save outcomes have distinct status, including both outcomes where a legacy edit makes Retry obsolete. Closing Appearance restores focus as before.
    - **Dependencies**: Task: Resolve and save the complete Mac preference; #47 Design system library
- [ ] **Story: Play and demonstrate the four row effects**
  - [ ] **Task: Build shared motion tracks and visual layers**
    - **Description**: Implement the motion matrix, timing tokens, measured tracks, opaque foreground treatment, and content-free effects in the UI library.
    - **Acceptance criteria**:
      - [ ] Table tests cover each style’s arrival, move, and departure, all speed multipliers, and the allowed animated properties. Crossfade uses only opacity; Calm has fixed timing and no exit effect.
      - [ ] Changed travelling rows stack above displaced rows on an opaque semantic surface. When two foreground rows overlap, the later final row is on top regardless of processing order. Temporary effects are inaccessible, non-interactive, and contain no row content. UI boundaries and styling rules pass.
    - **Dependencies**: #47 Design system library
  - [ ] **Task: Wire playback to committed Mac list changes**
    - **Description**: Pass effective style and speed to the shared effects, distinguish changed rows from displaced neighbors, and fence playback by view identity, generation, and effect lifetime.
    - **Acceptance criteria**:
      - [ ] A live rank move lifts only the changed row in Lift, retains selection by key, and leaves preview and count correct. Several changed rows use the shared stacking order. First arrival and last ordinary exit use the motion matrix without delaying focus or empty-state changes.
      - [ ] View switches, holdback, initial or replacement snapshots, catch-up, and layout-only changes create no row effects. Withdrawal removes active effects immediately without creating an exit. A burst of updates leaves no stale styling or placeholders.
      - [ ] Turning Reduce Motion on mid-effect cancels movement; subsequent live changes play Calm. Turning it off restores the saved style and speed without replaying an update or making a save.
    - **Dependencies**: Task: Build shared motion tracks and visual layers; Task: Resolve and save the complete Mac preference
  - [ ] **Task: Add the synthetic motion specimen**
    - **Description**: Exercise production tracks in both lab themes with local style, speed, and reduced-motion controls and repeatable fixture actions.
    - **Acceptance criteria**:
      - [ ] Arrive, Move, Leave, and Reset work by keyboard without a service. Either reduced-motion source forces Calm, and Reset does not play a track. No app preference or real data is accessed.
      - [ ] Browser tests demonstrate style and speed changes and OS override. The lab passes axe across both surrounding appearances and densities and remains development-only.
    - **Dependencies**: Task: Build shared motion tracks and visual layers
  - [ ] **Task: Verify the experience and update agent documentation**
    - **Description**: Run the planned regression checks, compare browser and Mac playback, and record the compatibility choice and module map.
    - **Acceptance criteria**:
      - [ ] The eventual PR records the compatibility check, relevant automated results, and manual playback evidence for all styles, light and dark, compact and regular, keyboard-only use, and reduced motion. Any unrun check is identified.
      - [ ] Agent docs identify the preference records, obsolete Retry behavior, motion and lab modules, and the unchanged withdrawal and view-switch guarantees.
    - **Dependencies**: Task: Add the current contract and writer registration; Task: Update Appearance motion controls; Task: Wire playback to committed Mac list changes; Task: Add the synthetic motion specimen
