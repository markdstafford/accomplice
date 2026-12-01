---
date: 2026-11-30
status: accepted
superseded_by: null
---
# design-lab
**Decision:** The design lab is a screen in `@accomplice/ui`, opened by ⌘⇧D in the Mac development-server app and also served by plain Vite with no service.
**Rationale:**
- The owner wants to inspect every component and state, including error states, inside the app after the component issue lands.
- Running without the service keeps iteration fast and lets the accessibility check run in CI.
- One screen serves as the review surface, the test target, and the living component list.
**Constraints:** Absent from release builds. Invented data only. The Mac dev server sets the Tauri content security policy and has hot reload off, so the browser entry needs its own Vite config.
**Rejected:** Storybook — a second toolchain and dependency set for one screen. A separate app — would not show components inside the real window and web view.

**Build details (2026-12-01):** The token lab is the first slice, not the component and row-motion
gallery. It uses one loopback Vite host and explicit CSS theme scopes. The Mac host uses a Radix
modal so the app stays mounted but out of the tab and accessibility order. The Mac Vite flag requires the
`mac:dev` environment marker and a non-preview serve command; neither build mode exposes it.
The owner chose ⌘⇧D on 2026-11-30. The gated Mac entry registers it once and loads the host on
first use. It does not register a production or rebindable shortcut.
