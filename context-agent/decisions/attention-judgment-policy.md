---
date: 2026-12-02
status: accepted
superseded_by: null
---
# Attention judgment policy

**Decision:** Recompute formal judgments on the authorized viewer row; use separately fenced model decisions and a canonical reducer for the why.

**Rationale:**
- Compare post-cap asks against item raises. An ask cap headlines only on a winning pre-item-cap path; the lowest eligible binding cap wins. Otherwise use the contributing ask raise before an item raise, then policy position and ask ID.
- Match direct account mentions, not group or channel tags. Automated notification counts only visible authors and item activity actors, not recipients or passive members; pending asks or topics cannot prove absence.
- The writer holds the last permitted judgment during #18 reply checking. A withdrawal beats the hold and clears the judgment and model payload. A recorded Slack gap only parks dispatch. Heartbeat freshness does not change the recipe, queue work or release a model hold.
- Topic membership and basis callbacks report an input change, never a permission loss. A revised citation is removed from the stale explanation immediately, but its paid model decision stays stored unless access or the row is lost.
- Deferred projection, upstream derived writes, and policy sweeps use background judge/model jobs. An admitted reply check queues live formal work, independent of import progress.
- Setup changes bump the attention route generation and leave a durable sweep cursor in the same transaction. Formal fallback does not mean an ask cleared. Reopening setup never admits pre-transition decisions; it takes a fresh accepted result. A temporarily unreadable credential gates dispatch without changing the route generation or the admitted decisions.

**Constraints:** Model work reads only the semantic recipe inputs; readability epochs, input versions, and reaction-only bookkeeping are not prompt inputs. Live invalidations carry IDs only; full why is reread under a publication permit.

**Rejected:** Cap the entire row for one optional ask — it hides independent obligations. Keep old policy model effects after setup is lost — it obscures the formal fallback.
