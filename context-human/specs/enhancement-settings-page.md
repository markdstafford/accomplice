---
created: 2026-12-01
last_updated: 2026-12-01
status: draft
issue: 51
specced_by: autocatalyst
---
# Enhancement: Rebuild Settings as a page

## Parent feature

[Open the Mac client and render a live view](feature-mac-client-live-view.md) supplies the native Settings entry and service-backed Appearance controls. This enhancement replaces the Settings handoff in [#49, Rebuild the Mac app shell](enhancement-mac-app-shell.md), using [#48, Shared component baseline](enhancement-shared-component-baseline.md). It changes the presentation, not the behavior, of [AI configuration](feature-ai-provider-configuration.md) and [Slack setup and health](feature-slack-app-setup-and-connector-health.md). The source branch includes #48, #49, and [#50, Row motion styles and speeds](enhancement-row-motion-styles.md), so Appearance includes the motion style and its speed where applicable.

## What

Settings fills the Mac window instead of opening chained dialogs. Its left column lists Sources, AI, Appearance, and Keyboard; **Back to app** returns to the view the user left. Appearance adds theme mode, accent, typeface, and density, which save to the service when changed. Fields that already save on change show a brief **Saved** note when the change is confirmed. Actions that already require a button or confirmation still do.

## Why

Slack setup instructions, AI editors, and usage tables need more room than the dialogs provide. A dedicated page puts each section one click away. A note beside the changed field tells the user what saved without making them look for a page-wide Save button, and deliberate actions still require an explicit choice.

## User stories

- A reader can open Settings from the toolbar or native menu, move between sections without opening another dialog, and return to the same view.
- A reader can open Sources directly from a health warning and follow the Slack setup checklist without mistaking an external step for a verified connection.
- A reader can edit an AI route and tell whether it saved or still needs attention, without changing how provider keys or embedding changes are confirmed.
- A reader can change the app's appearance and get the same choices after relaunch, without having to reopen Settings to apply them.

## Design changes

*(Added by the design specs stage — delta on the existing Settings surfaces.)*

### Page navigation

```mermaid
flowchart TD
  A[Normal app view] -->|Toolbar Settings or native menu| K[Settings › Keyboard introduction]
  A -->|Source warning: Open Sources| S[Settings › Sources]
  K --> N[Choose a section in the left column]
  S --> N
  N --> P[Settings › selected section]
  P -->|Existing action needs confirmation| D[Action confirmation dialog]
  D -->|Confirm or cancel| P
  P -->|Back to app| R[Return to the current app view]
  K -->|Back to app| R
  S -->|Back to app| R
```

Use the [UX concept](../concepts/ux.md#settings) and the [design system's Settings pages](../../context-agent/wiki/design-system.md#settings-pages) as references. Reuse the shell toolbar and keep the native traffic lights and window title **Accomplice**. Put **Back to app** first in the Settings column, then **Sources**, **AI**, **Appearance**, and **Keyboard** in that order. Mark the active section with `aria-current="page"`. The visible heading is **Settings › Section**. View counts, search, view controls, the source warning, and the app settings button are not available in this mode.

Ordinary entry opens Keyboard, the static section, with a short introduction and a note that shortcut settings are coming later. This preserves today's no-section-read entry; defaulting to a data-backed section or restoring the last section would fetch merely by opening Settings. **Open Sources** bypasses this landing. Repeating the native Settings action while in Settings does not navigate or refetch. Focus the toolbar heading on entry and section changes; within a section, keep focus behavior for editors, steps, and confirmations. **Back to app** or unhandled Escape returns to the app. Open menus, selects, and confirmation dialogs get Escape first. Restore focus to the invoking control if it is still available; for a source warning that cleared, use App settings, then the app toolbar heading. Never focus a hidden or detached element.

### Field alignment

Use one content column, at most 680 CSS px wide, aligned to the 16 px text edge. Each section has one pair of field edges. Every field's visible control or grouped control spans those same edges at a given viewport and density, even across different panels within a section. This includes both Slack token fields, AI profile and provider editor fields, provider key fields, routing selects, usage filters, all four appearance fields, and motion style and speed. Measure the outer control, including the reveal affordance on a secret field or the full track of a grouped choice, not its input text or individual options. Standalone action buttons, labels, help, status notes, and read-only table cells are not fields; an editable control in a table is still a field.

Give the Routing table a field column that uses the shared edges. Stack Usage filters above the read-only table, and put motion speed on the next field row when available. The checklist panel and editor groups must not inset their controls relative to other fields in their section. Help, validation, and feedback must not move the field edges. At the shell's narrow breakpoint, place the wrapping section navigation above the content and stack labels above controls if needed, using the same field edges within the new layout. Keep field controls reachable without horizontal scrolling; contain any horizontal scrolling needed for read-only table data within the table, not the window.

### Section changes

| Section | Presentation delta | Behavior retained |
| --- | --- | --- |
| Sources | Show the connected source and its health, then the checklist when adding, reconnecting, or replacing credentials. Completed steps collapse to a line with a check and a text state; the current step is on a sunken panel; later steps are muted but can be opened. | Keep the Slack app link and manifest, token fields and **Check and save**, health and coverage details, Recheck, reconnect, replacement, disconnect, and eligible Forget setup. Disconnect and Forget setup still require confirmation. Do not add connector actions for unavailable sources; if shown in the picker, they read **Coming later**. |
| AI | Keep the existing subnavigation and default Routing panel. Compose providers (endpoints and credentials), profiles, routing, and usage from shared controls. Use semantic data tables for Routing and Usage, with headers and a quiet row divider. | Preserve editor drafts, explicit submits, provider checks, profile history, routing and readiness, embedding status and confirmation, and usage filters and totals. |
| Appearance | Add Theme mode, Accent, Typeface, and Density. Reuse the motion controls; show speed for the selected style, except Calm. | Preserve separate speeds by style and the reduced-motion override. System Reduce Motion affects playback without changing the stored choice. |
| Keyboard | Show static placeholder content. | No shortcut editor, rebinding, additional key registrations, or Settings requests. |

In the Slack checklist, use the existing three steps: create the app; install it and copy the user token; create the app-level token and submit both tokens. Users can mark the external instruction steps done locally, reopen any step, or jump to token entry if they already have both tokens. These are presentation controls, not prerequisites or claims of Slack verification. Opening Slack, copying the manifest, or returning from the browser does not mark a step verified. Preserve error guidance at the relevant step and reopen that step when needed. Only the existing accepted connection result can show a verified connection. Leaving Sources abandons the setup draft; switching to the browser without leaving Sources does not.

### Save feedback

For existing change-triggered controls (AI routing and motion) and the four new preference fields, reserve space beside the affected field for a polite status announcement. Show pending feedback while a write is in progress; show **Saved** only after success or authoritative reconciliation, then fade it using shared motion tokens (no animation when reduced motion is active). Do not show **Saved** on mount, on keyboard focus alone, or for a no-op. On failure, show **Could not save** with an inline recovery action only where it is safe. Use the existing motion retry and new preference retry paths; for AI use the existing reselection, conflict reload, or confirmation flow, never a replay that bypasses those checks. Preserve more specific guidance when an outcome cannot be confirmed.

### Scope boundary and target differences

The UX concept and the design-system Settings pages describe the target. This increment intentionally stops short in three places:

- **Save on blur:** The target saves applicable text preferences on blur. #51 adds feedback to controls that already save on change and adds four choice fields. Existing text drafts, filters, and secret fields keep their current triggers; adding blur saves to any eligible text preference is separate work, not part of #51. Deliberate submits remain deliberate in the target too.
- **Setup progress:** The target resumes an abandoned setup. #51 keeps checklist progress in the open Sources screen only; service-backed drafts belong to [#23](https://github.com/markdstafford/accomplice/issues/23).
- **Keyboard:** The target lists actions and supports rebinding. #51 provides a static landing section until the keyboard shortcuts issue implements those controls.

Keep `context-human/concepts/ux.md` unchanged as the target. In `context-agent/wiki/design-system.md`, retain the target rules, add a note under **Settings pages** naming these three limits and the follow-ups, and replace stale descriptions of Settings as a dialog or a compatibility-styled surface. Theme import, preview-width persistence, and redesign of AI or source behavior are out of scope. There are no deployed clients or users to migrate. Do not add compatibility versions, old-client branches, or preference backfill. This enhancement does not reopen the existing #50 motion contract or its tests.

## Technical changes

### Affected files

- `apps/mac/src/app.tsx`, `apps/mac/src/shell/mac-shell.tsx`, and `apps/mac/src/shell/focus.ts` — replace dialog mode with a Settings page and preserve the shell's return state and focus rules.
- `apps/mac/src/sources/sources.tsx`, `apps/mac/src/ai/{settings,editors,usage}.tsx`, and `apps/mac/src/motion/appearance.tsx` — compose shared section markup around current handlers; remove the Appearance/AI dialog wrapper.
- `apps/mac/src/motion/preference.ts`, `apps/mac/src/live/cache.ts`, and new modules under `apps/mac/src/settings/` — share existing configuration read results and add session-scoped appearance writes and feedback.
- `packages/contract/src/` and `apps/service/src/namespaces.ts` — define and register the four preference values; test them through existing config routes and writer.
- `packages/ui/src/components/`, `packages/ui/src/tokens/`, `packages/ui/styles/`, and `packages/ui/src/lab/` — add missing shared layout, table, or checklist patterns and the runtime theme scope; show new patterns in the lab.
- `packages/ui/styles/mac-compat.css` and `apps/mac/src/styles.css` — once the Settings selectors are replaced, delete the stylesheet and remove `@import '@accomplice/ui/mac-compat.css';`. Remove the matching subpath export in `packages/ui/package.json` and the allowlist entry in `tools/style-policy/check-stylesheets.mjs`.
- `apps/mac/src/app.test.tsx` and its fixtures, the preference tests, service configuration tests, and UI lab browser tests — preserve behavior assertions and add regression coverage. Update the agent code map, design system, and relevant config notes with the new wiring and the limits above.

### Changes

#### Shell and request lifetimes

Use [ADR-012](../adrs/adr-012-design-tokens.md), [ADR-013](../adrs/adr-013-design-settings.md), [ADR-014](../adrs/adr-014-design-system-enforcement.md), [ADR-015](../adrs/adr-015-design-system-library.md), and the [UI standard](../../context-agent/standards/ui.md). `App` owns mode, section, connection, query cache, and return focus. Make Settings a shell content mode, not a portal or a second window. Keep the live view subscription, selection, and shell width state alive. While Settings is active, exclude the normal surface from pointer, keyboard, and accessibility navigation and suppress its row effects. Returning reveals the current committed view without a new subscription or an animation replay. Keep action dialogs scoped to their active section; mount their overlay target inside the themed scope and outside the page scroller. Product state and SDK calls stay in `apps/mac`; shared components receive data and handlers only.

Preserve these request boundaries with the existing SDK methods, payloads, guards, polling intervals, invalidation, and retry policies:

| Trigger | Contract to preserve |
| --- | --- |
| Open Settings normally or show Keyboard | No section fetch. Do not restart the view or the connection. |
| Activate Sources (including **Open Sources**) | Start the existing Sources lifecycle. Suspend the shell's source-health reader only while Sources owns the read; release Sources before the shell resumes. Preserve five-second polling, existing action-triggered refreshes and uncertainty handling, and the observer fence so scratch catch-up does not cancel a source action. |
| Activate AI | Start the current AI settings queries. Keep five-second settings polling and Routing-only embedding-status polling; Usage and profile history retain their current scope, filters, and triggers. Stop section observers when leaving. |
| Enter AI or Appearance from outside that pair | Keep the existing motion refresh at the former dialog-entry boundary. Switching directly between AI and Appearance does not add another refresh. Startup/reconnect motion loads and motion retries keep their current triggers. |
| Edit a field or use a button | Existing actions call the same SDK methods at the same commit point. New requests are limited to writing the four preferences and, if needed, reconciling an uncertain write to one of them. No background settings polling, requests on draft edits, or new reads just to render feedback. |

#### Service-backed appearance

Register four strict JSON string schemas under `ui` using `registerKey` in the static service namespace composition. Share the key, enum, and default definitions via `@accomplice/contract`. Keep the named accent set aligned with the UI's shipped palettes with a test rather than adding a service-to-UI dependency.

| Key | Accepted values | Default when absent |
| --- | --- | --- |
| `themeMode` | `system`, `light`, `dark` | `system` |
| `accent` | `rosewater`, `flamingo`, `pink`, `mauve`, `red`, `maroon`, `peach`, `yellow`, `green`, `teal`, `sky`, `sapphire`, `blue`, `lavender` | `mauve` |
| `typeface` | `inter`, `system` | `inter` |
| `density` | `compact`, `regular` | `compact` |

Use the existing SQLite `config_records` rows keyed by `(namespace, key)`. No schema or migration change; no seed rows or default writes. `GET /v1/config/ui` returns `200` with the existing `{ namespace, records }` envelope, with present preferences beside `motion`. `PUT /v1/config/ui/:key` takes `{ value: <enum string> }` and the existing action identity, and returns `200` with the committed `{ namespace, key, value, revision, updatedAtMs }`. A write changes only its key. Keep the existing authorization, readiness, and receipt behavior: malformed bodies use the existing request error; unsupported key or enum returns `400 invalid_config` without changing records; unknown namespace returns `404 unknown_namespace`; `401`/`403`, `409`, and `503` retain their current meanings. Replaying a successful write with the same identity and body must not create a second revision. Do not relax `ui.motion` or any other key's validation, or change the public JSON envelope.

#### Client reads, writes, and application

1. Distribute the accepted results of the existing `listConfig('ui')` reads to both the motion and appearance consumers. Use the shipped defaults before the first accepted read for a session. A missing key on a valid read means its default; a malformed present value is not a missing value. Do not let a malformed appearance record break motion or unrelated preferences. Keep the last confirmed value in the same session on an unavailable or malformed read, or the shipped default if none is confirmed, and disable writes to unavailable fields. Never copy choices across service sessions.
2. Apply a new preference only after confirmation. Each key has its own confirmed value and revision, pending intent, and feedback. Selecting a different enabled option sends one `putConfig` with a fresh action identity; ignore an unchanged selection when there is no failed intent. While a key is pending, disable that key only. Keep the controller outside the page so switching sections neither cancels a write nor starts it again. Validate the echoed namespace, key, value, and revision before applying it. Fence completions by session and intent; ignore stale reads that predate a newer write or whose revision would replace newer data.
3. On a definite failure, keep the previous confirmed setting and expose Retry. On timeout, lost response, invalid success response, or an otherwise uncertain result, do not claim success. Reconcile against an accepted config read, using an existing scheduled read if available or one bounded read for the new preference write if needed. Confirm only if an authoritative record for that key matches the intended value and advances beyond the pre-write revision. Otherwise Retry reuses that intent's identity and body. Do not allow a new choice for that key while a write is unresolved; after resolution, a different choice starts a different intent. Retain uncertain intent on reconnect to the same session; clear it on session replacement and ignore late replies.
4. Apply confirmed theme, accent, typeface, and density at the app's design-system scope, including Settings and its portals. In System mode observe `prefers-color-scheme`; explicit Light and Dark ignore changes to that media query. Resolve the accent against the effective Latte or Macchiato palette and derive semantic tokens using the shared UI function. Do not write a service record on a system scheme change. Use the existing theme, density, and font attributes; Inter uses the bundled font, System uses the platform face, and code and secrets stay in Fira Code. Token application belongs in `packages/ui`, not inline styles in `apps/mac`.

#### Security and observability

Keep Slack tokens and provider keys in uncontrolled masked inputs until explicit submit. Shared field wrappers must not receive secret values or copy them into React state, the query or mutation cache, persistent storage, telemetry, or errors. Read from the input only on submit, clear the DOM value on submit, abandonment, or session loss, and keep only non-secret action metadata for uncertain retries. Preserve re-entry and existing server-side Keychain handling. Keep the native Slack launch command fixed and use invented data in the lab and tests. Reuse existing sanitized diagnostics and status handling; do not add preference telemetry or log settings bodies, form drafts, or credentials.

#### Verification, alternatives, and risks

Use the existing Mac SDK fixtures with fake time to compare request methods, payloads, counts, and triggers for section entry and exit, polling, writes, confirmations, and retry. Keep all Settings behavior assertions; change selectors or navigation steps only where the markup or page flow changed. Exercise config validation and receipt replay through the service writer and prove persistence after restart.

Use a browser test with invented data to visit every field-bearing section and subpanel, including opened checklist steps and AI editors. Measure the left and right edges of the visible field control with `getBoundingClientRect()`, relative to the Settings content column. For each viewport and density, each edge must be within 1 CSS px of its section's shared field edge, including across subpanels and across default, pending, saved, and error states where applicable. The test must explicitly find both Slack token controls, AI editor and credential fields, routing selects, usage filters, the four appearance choices, and motion style and speed at a non-Calm style. Check wide and narrow layouts in both themes and densities; run axe with open overlays, and check keyboard-only flow, both typefaces, and reduced motion. Smoke-test native menu entry and focus return in the Mac window.

Keeping the dialogs would reduce shell changes but would not give tables and setup instructions the required space. Defaulting to Sources would be more direct for setup but would fetch on ordinary Settings entry; the static Keyboard landing avoids that change. Local-only preferences would render before the service answers but would introduce a second source of truth. Use service records and accept that the stock theme can appear briefly until the first valid read. Cover the main regression risks—duplicate queries, late writes changing a new session, and controlled secret fields—with request traces, stale-completion tests, and credential-cache assertions.

## Task list

*(Added by the task decomposition stage. Planning only; these tasks do not authorize implementation.)*

- [ ] **Story: Open and leave Settings without losing the app view**
  - [ ] **Task: Replace the dialog handoff with page navigation**
    - **Description**: Add the Settings shell mode using the shared toolbar and section navigation. Wire toolbar, native menu, and Open Sources entry, section focus, Back to app, and Escape. Keep the live view and shell state alive behind the mode.
    - **Acceptance criteria**:
      - [ ] Ordinary entry shows Settings › Keyboard without a section request; Open Sources goes directly to Settings › Sources. No Settings page-level dialog or Done button remains.
      - [ ] Section navigation, active state, heading focus, and Escape priority work by keyboard. Return restores the invoker or the documented fallback when a source warning clears.
      - [ ] Entry and exit keep the subscription, current selection when still present, and pane widths; hidden view controls are not focusable and no hidden row effect replays on return.
    - **Dependencies**: #48 Shared component baseline; #49 Rebuild the Mac app shell.
- [ ] **Story: Use Sources and AI with more room**
  - [ ] **Task: Add shared Settings layout patterns**
    - **Description**: Compose or add reusable Settings layout, aligned fields and save feedback, checklist, and divided data table patterns in the UI library. Add invented lab specimens for any additions.
    - **Acceptance criteria**:
      - [ ] Every field control in a section spans both shared edges within 1 CSS px. Lab specimens prove pending, saved, error, and retry states do not move the edges. The page respects the 680 px cap and 16 px text edge; narrow navigation and table overflow remain usable.
      - [ ] New patterns pass style policy and lab accessibility checks in both themes and densities; focus and selection are distinct, and reduced motion suppresses feedback animation.
    - **Dependencies**: #48 Shared component baseline.
  - [ ] **Task: Restyle Sources and the Slack checklist**
    - **Description**: Move health, source actions, and setup steps into the Settings section. Add presentation-only step progress and use shared confirmation and secret field controls.
    - **Acceptance criteria**:
      - [ ] Checklist state does not trigger service calls or imply Slack verification. Existing setup, reconnect, replacement, coverage, retry, disconnect, and forget scenarios still pass.
      - [ ] Sources retains its five-second lifecycle and releases it before the shell resumes; scratch catch-up does not cancel a Sources action. Leaving the section clears the draft and secret inputs.
    - **Dependencies**: Task: Replace the dialog handoff with page navigation; Task: Add shared Settings layout patterns.
  - [ ] **Task: Restyle AI panels and route feedback**
    - **Description**: Move the existing editors and subnavigation into the Settings section. Render Routing and Usage as divided tables and attach change feedback to the affected routing row.
    - **Acceptance criteria**:
      - [ ] Query scopes, history, filters, edits, readiness, embedding approval, and conflict handling retain their previous request behavior. A canceled confirmation makes no confirmed edit and shows no Saved note.
      - [ ] Explicit submits stay explicit, and lost replies do not put key bytes in React state or any cache. Route feedback preserves existing retry and conflict recovery boundaries.
    - **Dependencies**: Task: Replace the dialog handoff with page navigation; Task: Add shared Settings layout patterns.
- [ ] **Story: Save and apply appearance preferences**
  - [ ] **Task: Register appearance keys in service config**
    - **Description**: Export the four strict schemas and defaults and register them in both service compositions. Reuse the config writer and receipts.
    - **Acceptance criteria**:
      - [ ] Each allowed value is accepted; invalid values and unregistered keys fail without changing records. `ui.motion` validation is unchanged.
      - [ ] A successful replay returns the same revision; writes are independent by key and survive service restart. Missing preferences need neither a migration nor seed rows.
    - **Dependencies**: None.
  - [ ] **Task: Load and save appearance through the existing config path**
    - **Description**: Reuse the existing UI config reads and add per-key write state, validation, reconciliation, and retry. Keep configuration state alive across section changes and fence it by session.
    - **Acceptance criteria**:
      - [ ] Initial and reconnect loads share the existing read; no-op selections do not write. Simultaneous saves to different keys do not overwrite one another.
      - [ ] Definite failure keeps the confirmed value; uncertain saves reconcile or replay with the original identity and body. Responses from a replaced session or stale read cannot apply or announce success.
    - **Dependencies**: Task: Register appearance keys in service config.
  - [ ] **Task: Build Appearance controls and apply confirmed tokens**
    - **Description**: Compose the four preference fields and existing style and speed controls as a page section. Apply confirmed values to the app and overlay scopes using shared tokens.
    - **Acceptance criteria**:
      - [ ] All choices persist and reapply after relaunch. System follows scheme changes without a write; accent meets existing contrast checks in both schemes, and font and density apply equally to content and portals.
      - [ ] Motion retains per-style speeds, no speed control for Calm, and the system reduced-motion override. Appearance and routing make no extra existing requests for save feedback.
    - **Dependencies**: Task: Replace the dialog handoff with page navigation; Task: Add shared Settings layout patterns; Task: Load and save appearance through the existing config path.
- [ ] **Story: Verify the Settings cutover and record the new wiring**
  - [ ] **Task: Verify parity and remove compatibility styling**
    - **Description**: Delete `packages/ui/styles/mac-compat.css`; remove its Mac stylesheet import, package export, and policy allowlist entry. Verify the whole page with the existing Settings suites, request traces, browser checks, and a native smoke test. Update the agent code map, design system, and config notes.
    - **Acceptance criteria**:
      - [ ] Existing behavior assertions pass, with selector or navigation changes limited to the page conversion. Request traces cover idle entry, section reads and polling, confirmations, and retries; deviations are limited to the four new preference writes and their recovery.
      - [ ] Browser tests find every field per the verification inventory and measure both edges within 1 CSS px of the shared edges for that section, including across subpanels. Keyboard and theme checks pass, and tests cover secret clearing and absence from caches.
      - [ ] The compatibility file, import, export, and allowlist entry are gone. No chained Settings dialog remains. The code map identifies the page owner and config path; the Settings pages wiki distinguishes shipped behavior from the blur-save, setup-resume, and keyboard targets without editing the UX concept.
    - **Dependencies**: Task: Restyle Sources and the Slack checklist; Task: Restyle AI panels and route feedback; Task: Build Appearance controls and apply confirmed tokens.
