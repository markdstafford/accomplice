---
date: 2026-12-17
updated: 2026-12-28
status: accepted
superseded_by: null
---
# Claude built-in guard

**Decision:** Accept only Claude Code's built-in security guard as a plugin, with zero skills,
on the checked session, and require the same at initialization. A Team account must show the guard.
Pro, Max and Enterprise may show it or an explicitly empty list.

**Rationale:**
- Team sign-in loads a mandatory [guard](https://code.claude.com/docs/en/plugins/mods/admin). Empty SDK plugin and skill options still exposed four built-ins and fourteen skills in a disposable session.
- Safe mode and disabled slash commands removed skills. Explicit invocation settings removed the other three built-ins. The owner approved the guard-only exception.
- The control reply supplies the source. The SDK initialization event guarantees only name and path. A conflicting source must reject.
- #234 opened the other paid plans. Nobody has seen their plugin list yet, so both answers are allowed, and initialization must show the same number as the check did.

- Claude Code updates itself. 2.1.358 added three built-ins, and every sign-in failed until they were
  turned off by name. So when each reported plugin is a well-formed built-in and some are not the
  guard, close that session and open one more with those names turned off as well. The new session
  passes every check from the start or AI stays blocked. The reported names decide only what to turn
  off, never what to accept, and the guard is never turned off.

**Constraints:** Keep SDK 0.3.346 pinned. The installed CLI must be at least 2.1.328, and the
session's init must name the exact version probed for that session. Keep a check of the exact
account, no user settings changes, no tools or external plugins, and the existing post-handoff
hold. Reject missing evidence, reload errors and unrecognized extensions. Ignore unknown fields in
the plugin and skill replies, since a newer CLI may add some.

**Rejected:** Turn plugins off inside the checked session — the evidence would describe a session that changed. Discover an allowlist from installed extensions — that would silently admit future changes. Bare mode — it drops the account's own sign-in.
