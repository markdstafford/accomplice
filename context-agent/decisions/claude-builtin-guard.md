---
date: 2026-12-17
updated: 2026-12-26
status: accepted
superseded_by: null
---
# Claude built-in guard

**Decision:** Accept only the pinned CLI's built-in security guard as a plugin, with zero skills,
on the checked session, and require the same at initialization. A Team account must show the guard.
Pro, Max and Enterprise may show it or an explicitly empty list.

**Rationale:**
- Team sign-in loads a mandatory [guard](https://code.claude.com/docs/en/plugins/mods/admin). Empty SDK plugin and skill options still exposed four built-ins and fourteen skills in a disposable session.
- Safe mode and disabled slash commands removed skills. Explicit invocation settings removed the other three built-ins. The owner approved the guard-only exception.
- The control reply supplies the source. The SDK initialization event guarantees only name and path. A conflicting source must reject.
- #234 opened the other paid plans. Nobody has seen their plugin list yet, so both answers are allowed, and initialization must show the same number as the check did.

**Constraints:** Keep the fixed CLI and SDK, a check of the exact account, no user settings changes, no tools or external plugins, and the existing post-handoff hold. Reject missing evidence, reload errors and unrecognized extensions.

**Rejected:** Discover an allowlist from installed extensions — that would silently admit future changes. Bare mode — it drops the account's own sign-in.
