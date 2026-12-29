---
date: 2026-12-29
status: accepted
superseded_by: null
---

# Installed maintenance replay

**Decision:** Keep an OS-held Terminal flock and a durable journal in the fixed
maintenance sibling. Ship the shell and record tools inside the signed
coordinator bundle, which remains outside the app and data exchanges.

**Rationale:**
- A process exit releases the lock, not the intent. Replay checks the bundle
  and folder identities at both exchange endpoints.
- The pinned native coordinator identifies data directories by volume UUID and
  inode. Read the UUID from the mount root found by `fstatfs` on the open folder,
  since macOS need not return volume attributes on other folders. Keep the
  folder's own inode. A mount's device number can change after restart and is
  only suitable for a same-volume check in the current process, not the journal.
- The launch agent keeps its existing registration. The numbered service
  waits for an approval tied to its actual PID and start identity; login,
  window reopen and a released v1 hold alone are not authorization.
- Keep all managed Keychain slots while recovery material is retained. The
  live database cannot prove that a slot is absent from every backup.

**Constraints:** The launch job, native control, product ownership and
Terminal serialization use separate locks. Fixed lock inodes do not move
with data. Verified recovery data is immutable under replay.

**Rejected:** Replaying from mutable checkout scripts or inferring launch
delivery from a persisted intent — either could run different work after
an interruption.
