---
created: 2026-12-01
last_updated: 2026-12-01
status: approved
issue: 50
specced_by: autocatalyst
---
# Enhancement: Row motion styles and speeds

## Parent feature

[Open the Mac client and render a live view](feature-mac-client-live-view.md) supplies the live list, row effects, and service-backed Appearance setting. This enhancement replaces its five-style motion matrix and extends its saved preference. It depends on [#47, Design system library](feature-design-system-library.md), and can run alongside [#48, Shared component baseline](enhancement-shared-component-baseline.md). Reuse the shared controls and lab without taking on a broader gallery or Settings redesign.

## What

Appearance offers Slide, Lift, Crossfade in place, and Calm. One speed control edits the selected style’s speed, and the app remembers a separate speed for Slide, Lift, and Crossfade. Calm has no speed. macOS Reduce Motion plays Calm without changing the saved preference. Switching views shows the new list without a row effect. The design lab shows the same styles and speeds on invented rows that arrive, move, and leave.

## Why

A live change should help you see what happened without losing your place. Lift makes the row that caused a reordering easier to follow; Crossfade and Calm avoid travel across the list. Separate speeds let you slow one effect down without making every effect slower. Existing Calm and Crossfade choices keep their meaning, and retired choices fall back to Slide without a prompt or an automatic rewrite.

## User stories

- Enzo can choose Lift to follow the row that moves above the others, or Crossfade to see the change without travel.
- Enzo can give Slide and Lift different speeds and get each speed back when he returns to that style or relaunches the app.
- Enzo can turn on macOS Reduce Motion and see Calm while keeping his chosen style and speeds for when he turns it off.
- A design contributor can compare arrivals, moves, and departures at different speeds in the lab without running the service or changing app settings.

## Design changes

*(Added by design specs stage — delta on the parent feature’s design spec.)*

```mermaid
flowchart TD
    A[Open Settings, then Appearance] --> B[See the current style and its speed if applicable]
    B --> C[Choose a style or edit its speed]
    C --> D{Selected style is Calm?}
    D -->|Yes| E[Hide Speed]
    D -->|No| F[Show the chosen style's speed]
    E --> G[Save the explicit choice]
    F --> G
    G --> H{Reduce Motion on?}
    H -->|Yes| I[Play Calm on the next live change]
    H -->|No| J[Play the effective style and speed on the next live change]
```

### Appearance

Replace the existing style options in place. Put one keyboard-operable control named **Speed** beside the style picker, with Slow, Relaxed, Normal, Brisk, and Fast in that order. Show the selected style’s speed immediately when switching styles; remove the speed control from sight and the tab order for Calm. The default is Slide, and each speed defaults to Normal independently. Style and speed choices save without Apply. Use the existing Appearance save, loading, rollback, Retry, and focus-restoration behavior and status copy. During Reduce Motion, keep showing the selected style and its speed, if any, with the existing override explanation. The user can still edit what will be used when the override ends.

### Row effects

| Style | Row moves | Row arrives | Row leaves normally | Base |
| --- | --- | --- | --- | --- |
| Slide | Glides from the old position to the new one. Displaced rows glide underneath. | Slides in from the left and fades in. | Slides right and fades out. | 280 ms |
| Lift | The changed row grows by 2%, gains a shadow, travels above the other rows, then settles at normal size without a shadow. Displaced rows slide underneath without lifting. | Lands from 102% size without lateral travel. | Lifts and fades without lateral travel. | 1000 ms |
| Crossfade in place | The old position fades out while the new position fades in. No translation, scale, shadow animation, or animated layout. | Fades in at its final position. | Fades out at its old position. | 360 ms |
| Calm | The list takes its new order immediately. A strong tint on the changed row fades. | Appears immediately with the same fading tint. | Disappears immediately; no exit marker. | 1800 ms tint |

Slow, Relaxed, Normal, Brisk, and Fast multiply the applicable base by 2, 1.5, 1, 0.75, and 0.5 respectively. Calm always uses the fixed tint duration. For example, Brisk Slide takes 210 ms while Brisk Lift takes 750 ms. A travelling foreground row has an opaque semantic background so other row text does not show through it; explicit fades can still change the layer’s opacity. If foreground rows with final slots overlap, the row later in the final list order appears on top. At the old position of a crossfade and for any animated ordinary departure, show only a content-free silhouette. Use the [design system’s Motion section](../../context-agent/wiki/design-system.md#motion) as the visual reference.

### Design lab

Replace the small motion specimen with a repeatable synthetic list in both theme previews. Put the same style and speed controls above the specimens. Provide named Arrive, Move, Leave, and Reset actions. Reset restores the fixture without motion or preference changes. Use a fixture with a row that moves past at least two neighbors so reviewers can compare stacking and timing. The previews share local choices; neither reads nor writes app settings. The lab’s reduced-motion control can request Calm but cannot override an OS request for reduced motion.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `packages/contract/src/motion.ts` and `apps/service/src/namespaces.ts` — define the new object value and validate writes to the existing `ui.motion` key in both service compositions.
- `apps/mac/src/motion/{preference,appearance,reduced-motion,row-motion}.*` — read and save the setting, show the controls, and apply effects to committed list changes.
- `apps/mac/src/app.tsx`, `apps/mac/src/shell/mac-shell.tsx`, and `apps/mac/src/live/scratch-list.tsx` — pass effective playback settings and view identity to the row effects; preserve selection, focus, and preview ownership.
- `packages/ui/src/index.ts`, `packages/ui/src/components/`, `packages/ui/styles/`, and `packages/ui/src/lab/` — share the motion planner, token-based effects, and controls; add the specimen and browser checks. Leave `mac-compat.css` unchanged.
- `apps/service/src/{database-client,main}.int.test.ts`, Mac preference and app tests, and UI motion and lab tests — verify the new value contract, legacy read fallback, save behavior, and playback.
- `context-agent/decisions/ui-motion-styles.md` — update **Constraints** during implementation to record the owner-approved in-place change and remove the old-client readability requirement. Retain the **Decision** mapping for retired styles and the reduced-motion and no-Calm-speed constraints. Update `context-agent/wiki/{code-map,service-storage,design-system}.md` with the new wiring and specimen.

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
    S-->>P: Motion record, if present
    P-->>A: Resolved style and speeds
    A->>P: Explicit style or speed choice
    P-->>R: Pending preference, subject to Reduce Motion
    P->>S: PUT /v1/config/ui/motion with action identity
    alt Matching write reply
        S-->>P: Matching record and revision
        P-->>A: Confirm save
    else Definite failure
        P-->>A: Restore last confirmed preference and show existing error
    else Uncertain result, including an invalid or mismatched 2xx reply
        P->>S: Read back the motion record
        S-->>P: Stored value, if present
        P-->>A: Confirm matching object or offer existing Retry if readback succeeds
    end
```

The service stores the setting in existing config records. The Mac owns SDK access and preference resolution. The shared UI library owns visual choices, timing, geometry-driven keyframes, and effect rendering; the lab and the Mac call the same code with data. Do not add a workspace dependency from `packages/ui` to the contract or SDK. Keep the contract’s runtime validation authoritative and check type and option parity on the Mac side.

#### Contract and persistence

Replace the string value of `ui.motion` in place. The existing `PUT /v1/config/ui/motion` accepts `{ value: <motion preference> }`, with this strict object as the value:

```json
{
  "style": "lift",
  "speeds": { "slide": "brisk", "lift": "relaxed", "crossfade": "normal" }
}
```

- `style` accepts only `slide`, `lift`, `crossfade`, or `calm`. `speeds` requires exactly `slide`, `lift`, and `crossfade`, each one of `slow`, `relaxed`, `normal`, `brisk`, or `fast`. Remember these three speeds even when Calm is selected; there is no speed entry for Calm. Validate in the trusted writer. Reject bare-string writes, missing or extra fields, unknown styles or speeds, and a Calm speed with `400 invalid_config`, without mutating the record. Keep the existing config envelope, authorization, readiness, and receipts.
- On read, use a valid object as stored. For a formerly valid bare string, preserve `slide`, `crossfade`, or `calm`, and map only `spring` and `highlight-then-move` to `slide`. For an absent record, use Slide. In both cases, default the three speed entries to Normal; a resolved Calm choice still has no playback speed. Unrecognized strings or malformed values use the existing unavailable path. This is a read fallback, not a migration or write validator. Load, refresh, and Reduce Motion never write the fallback. An explicit choice replaces a stored legacy string with the object, including an intentional re-selection of the displayed style by pointer or keyboard. Once an object is saved, re-selecting an unchanged value remains a no-op.
- Extend the existing session cache and pending intent to cover the complete preference. A style edit preserves all speeds; a speed edit changes only the selected moving style’s speed. Keep one in-flight save and fence stale replies by session and intent. A successful HTTP reply confirms the save only if its namespace is `ui`, its key is `motion`, and its valid object matches the intended style and all three speeds. Treat an invalid or mismatched 2xx reply as an uncertain result through the existing `InvalidReplyError` path. Do not accept it into the cache, report success, or treat it as a definite rejection. A definite failure restores the last confirmed preference and uses the existing error behavior.
- After an uncertain result, read `ui.motion` again. Confirm and clear the intent only if the read returns a valid object matching the full intended value. Neither a missing record nor a legacy string confirms the save, even if its fallback displays exactly the intended style and speeds. If readback succeeds without a match, show the preference resolved from that read and use the existing unconfirmed status and Retry. Retry sends the original body with the original action identity. If readback fails or is invalid, use the existing unavailable path. A new edit gets a new identity.

#### Approved contract break and release check

The owner approved changing the released `ui.motion` value in place on **2026-12-01** because there are no users or deployed clients. Old clients expect a string and will not understand a saved object. Old string writes are no longer supported. The read fallback preserves supported choices in existing development settings without keeping the old client or write contract.

Build the contract and run the documented `node packages/contract/scripts/openapi.mjs --check` and normal CI comparison against the previous released baseline. The config routes still describe `value` as generic JSON, so the object changes the key-specific contract without changing the OpenAPI projection. Leave `packages/contract/openapi/baseline/v1.json` unchanged for this delta; do not refresh it to hide a failure or bypass CI. Record the check result, the string-to-object change, and the owner’s dated approval in the eventual implementation PR description. Add key-specific service tests because the OpenAPI check cannot detect this approved break.

#### Playback and effect lifetime

1. Derive the effective style and selected speed from the preference and live media query. If reduced, pass Calm without a speed. Preference or media changes clear obsolete tracks and reset measurements; they do not replay the last update.
2. After a committed live render, compare row keys and their prior and current slots. Net additions and removals identify arrivals and ordinary exits. In the scratch client, compare committed rank values to distinguish a row that changed rank and moved from neighbors displaced by that change. An index shift alone does not identify the foreground row. A title-only edit, count-only update, or no net movement creates no row-motion track. For Slide and Lift, put changed travelling rows above displaced neighbors. Among foreground rows with final slots, a later final index stacks above an earlier one regardless of event order or animation start order. Place departing silhouettes above displaced neighbors and below foreground rows with final slots, with a later previous index above an earlier one. The Mac and lab use the same rule. Do not alter the stream to carry motion metadata.
3. Commit order, count, selection, and preview immediately; animate presentation only. Use measured geometry for travel and semantic tokens for the opaque surface, shadow, and strong tint. Slide moves use translation; arrivals and exits may also change opacity. Lift uses translation on travel, scale and shadow on lifted rows, opacity on exit, and translation only for displaced neighbors. Crossfade tracks use opacity only. Calm animates only the opacity of a non-interactive tint on the changed row. Temporary effects contain no row text, descendants copied from the row, or controls, and stay out of hit testing and the accessibility tree. Support first arrival and last ordinary exit without keeping a focusable empty list or delaying the empty state.
4. Cancel or replace tracks when another committed change supersedes them for the same row. On completion, cancellation, unmount, or view change, remove placeholders, temporary styling, and stacking state. An older completion callback cannot remove a newer track. On withdrawal, remove the item’s effect immediately without starting an exit or animating withdrawal-only reflow. Reset measurements without effects on initial load, catch-up, snapshot replacement, holdback, layout-only changes, and changes of view identity or generation. Include view identity so views at the same generation cannot animate into one another. Do not add navigation routes to test this reset.

#### Security, privacy, and observability

Keep existing authorization and session cache isolation. Do not keep row content outside the current projection for animation. Use only invented data in the lab, tests, and review evidence. Keep the lab out of packaged builds. Use existing config errors and save status; add no per-row logs, event telemetry, metrics, or alerts.

#### Verification, alternatives, and risks

- Preserve existing motion-preference scenarios and assertions. Adapt fixtures and choices to the new object and style set. Add cases for speed independence, every legacy string’s exact style mapping, no automatic write, and explicit replacement. Include stored Calm with OS Reduce Motion off to prove it still plays Calm.
- Test a lost reply and separate 2xx mismatch cases for namespace, key, style, and speed. Verify that each mismatch triggers readback and is not itself accepted as saved. A matching object returned by readback confirms the save; a different object, missing record, or equivalent legacy fallback does not. Verify that a nonmatch uses the unconfirmed status and Retry preserves the body and identity, and that failed readback uses the unavailable state.
- Table-test all five multipliers against all three moving styles, and every style with reduced motion on and off. Assert animated properties and targets, not just that an animation ran. In Mac tests, cover selection and preview, withdrawal during an effect, holdback, layout reset, rapid updates, and a new view with the same generation.
- In the browser lab and Mac WebView, check arrival, movement past neighbors, and ordinary departure for all styles. Verify opaque foreground stacking in light and dark, compact and regular. Include a shared-renderer browser fixture with two overlapping foreground rows and a displaced neighbor. Assert that the later final row is above both, even if processed first. Check keyboard operation and focus, and local and OS reduced motion, including toggling during movement. Use synthetic stream frames or the lab for ordinary exits; scratch hide is a withdrawal. Run existing Mac, UI, contract, service integration, and boundary checks plus the lab browser and axe matrix. Record automated results separately from manual evidence in the eventual implementation PR.
- An additive record would preserve old-client behavior but require two records and precedence rules for clients that are not deployed. One global speed would be simpler but would make a speed picked for Slide carry over to Lift. Use one record with independent speeds. Matching the saved object rather than the displayed fallback avoids false confirmation; testing rapid updates guards against stale visual effects.

## Task list

*(Added by task decomposition stage. Planning only.)*

- [ ] **Story: Save the new motion preference**
  - [ ] **Task: Replace the `ui.motion` value contract**
    - **Description**: Export the four-style and speed contracts and validate the strict object at the existing key in both service compositions.
    - **Acceptance criteria**:
      - [ ] All four styles and five speed values round-trip through the existing config receipt path without a new key or endpoint.
      - [ ] The service rejects old string writes, retired styles in objects, invalid speeds, missing or extra fields, and a Calm speed with `400 invalid_config` and no record mutation.
    - **Dependencies**: None
  - [ ] **Task: Read and save the complete Mac preference**
    - **Description**: Extend the controller to read one motion record, preserve supported legacy choices without writing, and save style and speeds with existing receipt and session behavior.
    - **Acceptance criteria**:
      - [ ] Legacy `slide`, `crossfade`, and `calm` retain their styles; `spring` and `highlight-then-move` resolve to Slide. All three speed entries default to Normal. Load and refresh send no PUT. An explicit choice, including re-selecting the resolved style, replaces the string with an object that survives reconnect and relaunch.
      - [ ] Style switches preserve all speeds. Existing preference regressions still pass; definite failures roll back and stale replies cannot win.
      - [ ] A 2xx write reply with the wrong namespace, key, style, or any speed triggers readback without immediate confirmation. A matching object confirms; a different object, missing record, or legacy string does not. Retry preserves the original body and identity; failed readback makes the setting unavailable.
    - **Dependencies**: Task: Replace the `ui.motion` value contract
  - [ ] **Task: Update Appearance motion controls**
    - **Description**: Show the four styles and one shared Speed control while preserving existing save, error, and focus behavior and copy.
    - **Acceptance criteria**:
      - [ ] Pointer and keyboard can select styles and speeds. Speed follows the selected style and is neither visible nor focusable for Calm. Busy and unavailable states prevent overlapping or invalid writes.
      - [ ] Reduce Motion explains the override without altering the displayed choice or writing a setting. Closing Appearance restores focus as before.
    - **Dependencies**: Task: Read and save the complete Mac preference; #47 Design system library
- [ ] **Story: Play and demonstrate the four row effects**
  - [ ] **Task: Build shared motion tracks and visual layers**
    - **Description**: Implement the motion matrix, timing tokens, measured tracks, opaque foreground treatment, and content-free effects in the UI library.
    - **Acceptance criteria**:
      - [ ] Table tests cover each arrival, move, and departure, all speed multipliers, and the allowed animated properties. Crossfade uses only opacity; Calm has fixed timing and no exit effect.
      - [ ] Travelling foreground rows stack above displaced rows on an opaque semantic surface. When two foreground rows overlap, the later final row is on top regardless of processing order. Temporary effects are inaccessible, non-interactive, and contain no row content. UI boundaries and styling rules pass.
    - **Dependencies**: #47 Design system library
  - [ ] **Task: Wire playback to committed Mac list changes**
    - **Description**: Pass effective style and speed to the shared effects, distinguish changed rows from displaced neighbors, and fence playback by view, generation, and effect lifetime.
    - **Acceptance criteria**:
      - [ ] A single live rank move lifts only the changed row in Lift and retains selection by key, preview, and count. Several changed rows use the shared stacking order. First arrival and last ordinary exit follow the matrix without delaying focus or empty-state changes.
      - [ ] View switches, holdback, initial and replacement snapshots, catch-up, and layout-only changes create no row effects. Withdrawal removes active effects immediately without an exit. A burst of updates leaves no stale styling or placeholders.
      - [ ] Turning Reduce Motion on mid-effect cancels movement. Subsequent live changes play Calm. Turning it off restores the saved style and speed without replaying an update or writing a setting.
    - **Dependencies**: Task: Build shared motion tracks and visual layers; Task: Read and save the complete Mac preference
  - [ ] **Task: Add the synthetic motion specimen**
    - **Description**: Exercise production tracks in both lab themes with local style, speed, and reduced-motion controls and repeatable fixture actions.
    - **Acceptance criteria**:
      - [ ] Arrive, Move, Leave, and Reset work by keyboard without a service. Either reduced-motion source forces Calm, and Reset does not play a track. No app preference or real data is accessed.
      - [ ] Browser tests demonstrate style and speed changes and OS override. The development-only lab passes axe across both surrounding appearances and densities.
    - **Dependencies**: Task: Build shared motion tracks and visual layers
  - [ ] **Task: Verify the change and update agent documentation**
    - **Description**: Run the regression checks, compare browser and Mac playback, and record the in-place contract decision and module wiring.
    - **Acceptance criteria**:
      - [ ] The eventual PR description gives the OpenAPI check result, the exact approved string-to-object break, and the owner’s 2026-12-01 approval. The check runs against the existing release baselines without bypass.
      - [ ] The eventual PR records automated results and manual playback evidence for all styles, light and dark, compact and regular, keyboard-only use, and reduced motion. It identifies any unrun check.
      - [ ] The motion decision’s Constraints line no longer requires older clients to read the setting and records the owner-approved break. The wiki identifies the single record, exact read-only fallback mapping, motion and lab modules, and unchanged withdrawal and view-switch guarantees.
    - **Dependencies**: Task: Replace the `ui.motion` value contract; Task: Update Appearance motion controls; Task: Wire playback to committed Mac list changes; Task: Add the synthetic motion specimen
