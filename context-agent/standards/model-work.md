# Model work

Rules for anything that queues or dispatches a model call. The service runs on a laptop that
sleeps often, and the owner pays for every call. A model call has to buy a changed answer.

- Fingerprint what the recipe reads. Record a fingerprint of the exact inputs the recipe consumes
  (IDs, text hashes, deleted flags, author ID and kind, profile, prior output) when you publish.
  Implement the job's `inputsUnchanged` guard with it, and skip dispatch when the fingerprint
  matches and the slot is not pending. Never hard-code the guard to `() => true`. (#18)
- Queue work only for inputs the recipe reads. A change enqueues model work only for rows whose
  recipe inputs it alters. Channel metadata, author records, work-item edits, and reaction-only
  changes do not qualify unless the recipe reads them. An unchanged write must not bump a material
  version: keep the equality guards in the records writer. (#16 reactions)
- Find affected rows through indexes. Use reverse support, mapping, and reference indexes (prior
  proofs plus old and new endpoints). Do not route ordinary record changes through a
  permission or full-scan path. (#17)
- Seeds, upgrades, `history-finished`, and reconnects only reach rows with no evaluation yet. A
  backfill or upgrade replay must not report a row as changed when only new bookkeeping differs. (#18 merge origins)
- Only a recorded Slack coverage break parks model dispatch. A heartbeat checkpoint,
  expiry, or recovery of freshness is not an input, an invalidation, or a model wake.
  Release the explicit gap wait when the current access barrier commits. Keep the
  freshness checks for operations that read Slack itself, including original fetches.
- Withdraw only on real permission signals: place-access loss, a retired row, a source access issue
  (revoked token or removed scope), or a disconnect or identity change. These withdraw immediately,
  even during a hold.
- Bulk work runs in the `background` priority class so an import never waits behind it. Live work
  (a user's own reply) is never held behind an import. (#64, #18)
- Retries are for transient failures. Do not re-enqueue a terminal failure on every seed pass while
  its inputs are unchanged.
- Test every model feature for zero calls: an unchanged input, an unrelated record edit, and an expired
  heartbeat and its next confirmation leave model values and obligations unchanged. Releasing an
  explicit gap wakes only jobs parked for its barrier. Real access loss during a hold still withdraws.

- Park on a scoped dependency, not a polling interval. Repeated triggers coalesce into one
  waiting handler and do not wake it. If a newer accepted ledger or recipe needs a higher
  trigger sequence, include its non-content revision in the trigger payload. Wake the reason
  in the same transaction that proves readiness. Keep provider and maintenance deadlines
  separate. See [jobs](../wiki/jobs.md). (#83)

## Admission and catch-up

- Keep source write transactions cheap. Record the inputs, visibility and required fences
  in the source transaction, not one model job per imported row.
- When a bulk import or setup change needs a catch-up, enqueue one durable drain/seed job.
  Page by a stable cursor across commits and yield after a bounded batch. Restart the cursor
  on first setup so rows passed while there was no route are not stranded.
- Do not create per-row model jobs that cannot run because setup is missing. Preserve
  rule-based results and check authorization and readiness again at dispatch. A configured
  route with a temporary hold is different from a missing route; do not discard durable
  pending replies or serving-index work in that case.
- A seed restart resets the cursor, not its readiness wait. If the seed is parked,
  keep it parked until the matching dependency wakes it.

- A producer waiting on a model result uses a current input obligation, not an elapsed timer.
  Wake on a current publication or proven no-op; treat a saved provider retry or terminal
  result separately from transient preparation capacity and installation-wide AI/day holds.

- The #88 ordering snapshot is an admission optimization, not an authority check.
  Keep batch lookups keyed to committed conversation/channel facts; don't issue SQL
  or prepare a provider for each candidate. Opted-in model jobs reserve connection
  capacity before taking shared admission. Recheck readiness and rank before send;
  only the guarded daily gate and permit may record a handoff.
- Keep temporary grouping waits distinct from retry failures. Derive the hold from
  current work and active elapsed time rather than persisting bypass flags. Charge
  neither a job attempt nor daily usage while a check is parked for grouping.
