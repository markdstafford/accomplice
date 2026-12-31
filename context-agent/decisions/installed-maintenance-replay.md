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
- Keep the existing registration unless this transaction observes a fresh
  signing refusal followed by a later no-PID exit 78 spawn failure in the
  same boot and loaded job. Journal removal before trying it, and journal
  registration only after absence and unload. A lost reply is not proof.
  For a verified ServiceManagement submission, use the audit session and
  BTM UUID as the loaded-job identity. A scheduled failed spawn with no PID
  proves no writer, not an idle job; an ordinary scheduled restart proves neither.
  If no baseline survived, explicit resume can adopt a verified refusal on
  this boot without kickstarting the retrying job. Only a signing refusal
  followed by exit 78 at a higher run count can authorize removal.
- The numbered service waits for approval tied to its actual PID and start
  identity. RunAtLoad, a window reopen, and a released v1 hold alone are
  not authorization. Retirement intent blocks even a matching old approval.
  Explicit resume can rebaseline a repaired job that already exited without
  approval, including after a reboot. Require a verified idle job and recheck
  the baseline before one non-forcing start; keep the completed repair stage.
- Failures that leave the original stopped registration may require a reboot
  before checked recovery. That guard never authorizes repair and is bound
  to the retired transaction and canonical pair. If retirement has no
  comparable baseline, use the original job's verified boot-local refusal,
  not old run counts.
- Keep all managed Keychain slots while recovery material is retained. The
  live database cannot prove that a slot is absent from every backup.

**Constraints:** The launch job, native control, product ownership and
Terminal serialization use separate locks. Fixed lock inodes do not move
with data. Verified recovery data is immutable under replay.

**Rejected:** Replaying from mutable checkout scripts or inferring launch
delivery from a persisted intent — either could run different work after
an interruption.
