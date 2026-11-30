---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Managed model download transport

**Decision:** Let the real service entrypoint opt into publisher networking; inject the fetch transport at the writer's composition boundary. An ordinary boot or writer fixture has no transport.

**Rationale:**
- Testing an emitted process or worker should not depend on a global fetch stub or a live publisher.
- A missing transport does not prevent local artifact verification or SQLite vector work.
- A probe does not create the model directory. The downloader creates it only when it accepts a response body for a partial file.

**Constraints:** Worker startup uses structured clone. Pass the opt-in flag, not a JavaScript function, across IPC. Keep it out of HTTP, persisted configuration, and environment settings.

**Rejected:** Preload a publisher fetch mock in every fixture — omissions can trigger real downloads and filesystem changes.
