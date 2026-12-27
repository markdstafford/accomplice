---
date: 2026-12-17
status: accepted
superseded_by: null
---
# Claude Team built-in guard
**Decision:** Require exactly the pinned Team CLI's built-in security guard and zero skills on the checked session, then recheck the guard at initialization.
**Rationale:**
- Team sign-in loads a mandatory [guard](https://code.claude.com/docs/en/plugins/mods/admin). Empty SDK plugin and skill options still exposed four built-ins and fourteen skills in a disposable session.
- Safe mode and disabled slash commands removed skills. Explicit invocation settings removed the other three built-ins. The owner approved the guard-only exception.
- The control reply supplies the source. The SDK initialization event guarantees only name and path. A conflicting source must reject.
**Constraints:** Keep the fixed CLI and SDK, named-seat authentication, no user settings changes, no tools or external plugins, and the existing post-handoff hold. Reject missing evidence, reload errors and unrecognized extensions.
**Other plans (#234):** Pro, Max and Enterprise may show the same guard or an explicitly empty list, and initialization must show the same number. Missing evidence still rejects.
**Rejected:** Discover an allowlist from installed extensions — that would silently admit future changes. Bare mode — it drops named-seat authentication.
