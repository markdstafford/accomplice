---
date: 2026-12-19
status: accepted
superseded_by: null
---
# An opening stream waits for views to reconcile

**Decision:** When a stream's first batch finds built-in views built but still applying newer input, it sends nothing and waits for the next committed wake, keeping first-batch semantics, until the first heartbeat tick (15 s); then it falls back to `snapshot-required` / `not-replayable`. If any view is rebuilding (`ready = false`), it refuses at once, as before.

**Rationale:**
- Every commit burst leaves views unreconciled until the `views.changed` reconciliation commit (about 6 ms on the Mac, longer on CI runners). Before this, a stream opened in that window was rejected, so a client connecting or reconnecting during live ingestion was forced to resnapshot, and each resnapshot raced the next burst (#180).
- An already open stream already waited through the same window. The opening path now matches it.
- First-batch semantics (headers, initial withdrawals from the current denial set, `gap-too-large`) apply to whichever batch is sent first, so waiting changes no reader-visible content.

- A rebuild (`sourceChanged` sets `ready = false`) can take much longer than a reconciliation. Waiting there stalls the reader; the immediate refusal sends it to the REST snapshot, which already waits through `view_catching_up`.

**Constraints:**
- Before returning from a waiting Fastify route, hijack the response without sending headers. Otherwise Fastify completes an empty response and the SDK terminates with `InvalidReplyError` before the heartbeat can help. The Fastify injection test holds reconciliation through handler return to force this schedule. A fake socket alone cannot exercise framework completion.
- No heartbeat is written before headers. The first heartbeat tick ends the wait, on the timer's own clock (comparing wall time with the timer let a tick land "early" and doubled the wait), so a stuck reconciliation ends in a resnapshot within 15 s, well under the SDK's 45 s watchdog.
- `viewsBuilt` (views package) and the provider's `reconciling` hook tell the two cases apart. REST uses the same predicate but a [separate cutoff and wake probe](rest-view-reconciliation-wait.md). The stream's wait is unchanged. Debug `stream_waiting_for_views` and the rejection warning's `views` field (`rebuilding`, `reconcile-wait-expired`) say which applied.
- The 25 ms per-turn CPU budget is unchanged; waiting holds no permit and does no work.

**Rejected:**
- Fixing only the test baseline — leaves real readers bouncing during ingestion.
- Waiting without a bound — a reconciliation that never settles would hang the client until its watchdog fires.
- Waiting through a rebuild too — see above.
