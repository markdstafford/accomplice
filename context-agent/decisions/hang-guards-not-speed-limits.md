---
date: 2026-12-15
status: accepted
superseded_by: null
---
# Hang guards, not speed limits

**Decision:** Pull request checks assert behavior. Time limits in them only catch hangs; speed is recorded, and the synthetic import is compared on one machine in a [separate workflow](paired-import-and-quarantine.md).

**Rationale:**
- From 2026-12-05 to 2026-12-15, 10 of 15 pull request runs were red. Three were only timing or CPU limits and two were only the owner's Mac going offline. Two contained a clear code defect.
- Hosted Linux runners varied about 2x on identical code. Across 33 runs, the 12-place import time tracked the speed of unrelated tests in its shard (r = 0.89).
- Raising a limit a little (45 to 60 s for import, 5 to 7 s for the Slack gap case) bought days, then failed again.

**How it applies:**
- Unit and integration tests default to 30 s. Set a longer guard where a normal run needs it, several times the slowest hosted run.
- CI job caps are hang guards too. Keep PRs inside the 10-minute target by splitting or cutting work, not with a tight cap.
- Log elapsed, hold, and work times. Do not assert them.
- The lab uses one 12 s guard per Playwright page operation and per Vitest poll, including
  focus polls. These are not speed checks or whole-case allowances. First-run cases keep
  15 s, required specimens and open overlays keep 90 s, and other cases and setup keep
  30 s. One full 12 s wait leaves at most 3, 78, or 18 s respectively in those cases;
  the enclosing limit may fire first. These are budget calculations, not measured headroom.
- Before lengthening a disappearance wait, make sure the object cannot disappear by itself
  and satisfy the check. The lab's Escape, narrow resize, and Undo tests opt out of toast
  expiry, check that the toast is visible before input, and require detachment afterward:
  resize can hide the viewport without removing the toast. Other lab navigations keep
  normal expiry, and other overlays keep their existing event-driven waits.
- The continuous-save permit test waits for the real queue's shared-memory intent signals.
  Cancel the middle waiter before the head, then wait for a surviving reader's intent
  before releasing the writer. The intent bit alone does not identify the waiter.
  Both isolates freeze permit time at the same value; a separate real 20 s fixture guard
  bounds the handshake inside the 30 s test budget. Deadline tests still exercise the
  production limits.
- The merge-replacement tests deliberately reuse a saved answer before editing. A work
  generation can advance more than once between polls without a new judgment.
  Require advancement, not an exact generation, to witness reuse. Wait for the
  current saved judgment to cite the edited material version before asserting the
  split. This is separate from #97's coalesced-job behavior.
- The Browse toolbar polls the same strict More position check after each resize. A
  missing box never passes. Tolerating a stale sample does not establish the cause of
  the reported toolbar failure.
- The 25 ms reader-turn CPU limit stays in `apps/service/src/live/transport.ts`.
  `live/transport.test.ts` checks it with a controlled clock. The populated Browse
  fixture keeps its pending rebuild through a refused turn and consumes it once after
  a successful turn, outside the permit. A rebuild callback failure is fatal.
- The scale probes log each attempt and share four retries after the first attempt.
  Both modes retry a `*_work_budget_exceeded` or `view_request_timeout` 503. Join-heavy
  also retries a `local-all` snapshot's `view_catching_up` 409 with a
  `view_request_timeout` diagnostic from that attempt. The runner still fails if every
  cold `local-all` first attempt missed its deadline. Large retains its first-attempt-only
  deadline retry. An unrelated refusal or a fifth temporary refusal fails.
- A handoff timeout is not retried: that would hide a lost wake.

**Constraints:** The separate comparison covers import only. Other timing logs still need inspection.

**Rejected:** Retrying whole tests or jobs, which hides real races; raising limits case by case; relaxing the product limit.
