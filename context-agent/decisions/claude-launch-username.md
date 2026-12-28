---
date: 2026-12-16
updated: 2026-12-27
status: accepted
superseded_by: null
---
# Claude child launch username

**Decision:** Resolve `USER` once from `node:os.userInfo().username` per checked session and
share it in the allowlisted environment for installed Claude CLI and SDK child launches.

**Rationale:**
- The then-pinned CLI recognized an existing sign-in when given the OS username without any other
  caller environment settings.
- The CLI and SDK child checks must see the same environment during inspection and preparation.
- Since #234 each account also gets its own `CLAUDE_CONFIG_DIR`; see
  [private sign-ins](claude-private-sign-ins.md). `USER` is the same for all of them.

**Constraints:** Missing, blank or failed OS lookup stops preparation before either launch.
The worker's own environment, credentials, isolation and admission stay separate.
The installed executable is selected per operation; the username and allowlist are shared by
that operation's probes and SDK child.

**Rejected:** Inherit `USER`, `LOGNAME` or the caller environment, or infer a name from `HOME`
— these do not prove the operating-system account, and environment inheritance can introduce
credential, provider or endpoint overrides.
