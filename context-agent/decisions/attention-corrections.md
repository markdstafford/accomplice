---
date: 2026-12-31
status: accepted
superseded_by: null
---
# Attention corrections and learning

**Decision:** When corrections are built, carry each one field by field across merges and splits, and keep each as a permission-checked example for learning.

**Rationale:**
- **Status:** Not built as of 2026-12-31. `effective.ts` passes the computed judgment through, and the action record reserves `correct` but rejects it. These rules came from the attention concept, which keeps only the principles.
- **Importance on a merge:** If any part carries an importance correction, the most recent applies to the merged item. Keep the others.
- **Attention on a merge:** An attention correction is eligible only while the merged item holds no ask from outside the correction's scope. If several are eligible, the most recent applies, the others are kept, and the why names the one that won. If none is eligible, compute attention.
- **Splits:** Return each correction to the parts holding the messages it covered. A correction made on a merged item applies to every part holding messages it covered. One that stopped applying because of a merge applies again after the split.
- **Asks that aren't new:** A restored ask, or one that arrives through a merge, never ends a correction. It still counts in computed attention.
- **Undo:** Undoing done or mute returns the corrected value. If a new ask arrived meanwhile, the attention correction has ended but the importance correction stays.
- **Learning:** Keep each correction with the item as it looked and the rules that matched. Replay a proposal against those examples, and show any it would reverse. Rejecting a proposal keeps its corrections. Accepting it doesn't remove them.
- **Permissions:** Examples and the action record follow current permissions when shown or used. Set aside an example whose evidence the user can't see. Don't show it or use it to make or check proposals until access returns.

**Constraints:** `context-human/concepts/attention.md` owns what a correction means, when it ends and that nothing changes the policy without the user.

**Rejected:** Let an attention correction cover an ask that merged in — the user never saw that ask when they made the correction.
