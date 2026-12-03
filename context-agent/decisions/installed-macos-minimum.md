---
date: 2026-12-02
status: accepted
superseded_by: null
---
# Installed Mac minimum

**Decision:** Target Apple silicon on macOS 14.0 (Sonoma) for the installed app and its bundled service.

**Rationale:**
- The locked arm64 Node.js 26.13.1 binary declares a 13.5 minimum.
- The locked arm64 sqlite-vec 0.1.6 and node-llama-cpp Metal 3.22.3 binaries declare a 14.0 minimum.
- Sonoma is the first release that satisfies all three floors and has `SMAppService`.

**Constraints:** Keep the Tauri deployment target and strict Mach-O audit at the approved minimum.
Reject higher floors rather than writing different load-command metadata. A successful smoke
test on newer macOS does not prove compatibility on 14.0.

**Rejected:** Retain Ventura through custom native builds or alternate pins — extra maintenance for an OS the sole user does not need.
