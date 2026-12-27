---
date: 2026-12-16
status: accepted
superseded_by: null
---
# Claude Team child launch username

**Decision:** Resolve `USER` once from `node:os.userInfo().username` per checked session and
share it in the allowlisted environment for installed Claude CLI and SDK child launches.

**Rationale:**
- The pinned CLI recognized an existing sign-in when given the OS username without any other
  caller environment settings.
- The CLI and SDK child checks must see the same environment during inspection and preparation.

**Constraints:** Missing, blank or failed OS lookup stops preparation before either launch.
The worker's own environment, fixed executable, credentials, isolation and admission are unchanged.

**Rejected:** Inherit `USER`, `LOGNAME` or the caller environment, or infer a name from `HOME`
— these do not prove the operating-system account, and environment inheritance can introduce
credential, provider or endpoint overrides.
