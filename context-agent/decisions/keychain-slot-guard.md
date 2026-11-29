---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Native slot helper guard

**Decision:** Native slot staging and slot retirement take an advisory
`flock` on the per-account `keychain-slots.lock` file. A staging helper
signals that it has the lock before the service sends any credential bytes.

**Rationale:**
- The service ownership lock alone is released if the service is killed; a
  native helper may still be writing the reserved slot. A stage helper runs
  in its own process group so launchd can reap the service group without
  interrupting that native write.
- If the helper received bytes, it already holds the fence. A new service
  cannot retire the slot until the native call settles. If the helper
  acquires the fence after the old service dies, the old pipe cannot supply
  a credential. Failed cleanup retains its database obligation.

**Constraints:** The guard file is private and must not be removed or
replaced while helpers are running. Native stage helpers do not allow UI
interaction. An operation has a 10-second deadline. If a stage helper already
has the fence at the deadline, the adapter rejects the request, detaches from
the helper, and does not activate the slot. The helper can finish under the
fence without blocking reads or service exit. Shutdown stops admitting
queued secret work and drains only the current bounded operation. Slot IDs are immutable and never reused; the bearer still uses the
original service identifier, account name and direct lookup.

**Rejected:** An age cutoff alone — a slow or suspended helper could still
stage bytes after the cutoff and recreate an already retired orphan.
