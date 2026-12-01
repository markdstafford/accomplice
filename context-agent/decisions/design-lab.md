---
date: 2026-11-30
status: accepted
superseded_by: null
---
# design-lab
**Decision:** The design lab is a screen in `@accomplice/ui`, mounted in development builds of the Mac app behind a keyboard shortcut and also served by plain Vite with no service.
**Rationale:**
- The owner wants to inspect every component and state, including error states, inside the app after the component issue lands.
- Running without the service keeps iteration fast and lets the accessibility check run in CI.
- One screen serves as the review surface, the test target, and the living component list.
**Constraints:** Absent from release builds. Invented data only. The Mac dev server sets the Tauri content security policy and has hot reload off, so the browser entry needs its own Vite config.
**Rejected:** Storybook — a second toolchain and dependency set for one screen. A separate app — would not show components inside the real window and web view.
