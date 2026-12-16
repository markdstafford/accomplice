---
created: 2026-12-16
last_updated: 2026-12-16
status: draft
issue: 104
specced_by: autocatalyst
---
# Enhancement: Claude Team split-scan PR

## Parent feature

[Conversation grouping by outcome](feature-conversation-grouping-by-outcome.md) scans readable messages for distinct outcomes and commits a split only when the partition and its evidence are valid. [AI provider configuration](feature-ai-provider-configuration.md) supplies the shared `grouping-judge` route, model profiles, admission, and usage recording. This enhancement changes regular split scans on that route, not pair judgments or rechecks of existing cuts.

## What

Give regular grouping split scans a 16,384-token output budget without changing which messages they read. If a reply is truncated or fails JSON, schema, or split validation, keep the existing grouping and leave the affected messages unchecked. Let unrelated work continue. Accomplice does not repair or automatically submit that failed window again; a material change to the window can make a fresh scan eligible. The proposed PR reuses the preserved Claude Team candidate behind its existing live gate. It does not make installed Team inference available or complete #104.

## Why

The preserved candidate truncated a fixture that required a simulated 5,000 output tokens because it sent 4,096. It also submitted a schema-invalid split twice. The larger cap gives a valid partition more room; stopping after an unusable reply protects grouping progress and avoids another submission that may cost the owner. Neither measure limits the number of provider requests Claude Code can make inside one submission.

## User stories

- The owner can get a valid grouping result that needs more than the old 4,096-token budget without changing split windowing or other recipe limits.
- The owner can keep using the current grouping while a failed window stays unchecked and other work completes. They can distinguish an unchanged failed window from a route configuration hold.
- The owner can distinguish a checked Claude Team connection from a route that can dispatch, and decide separately whether to consider a change to the hard request-control contract.

## Design changes

*(Added by design specs stage — delta on grouping and AI Settings.)*

No Browse, preview, or grouping controls change. A failed scan does not create a partial split, link, or visible success state. Normal source and proof withdrawal still applies. Existing Jobs diagnostics show a count of outstanding failed split windows under `split-window-failed-unchanged`, separate from pending work and route holds. This means later messages may still be waiting behind a window that will not retry on its own. Do not show conversation content or add a retry button.

Keep the candidate's connection inspection and safe disconnect behavior in Settings › AI. A successful non-inference check can show Claude Team, the verified account or workspace label, the exact model, and billing evidence (`Included allowance`, `Charged credits`, or `Unknown`). Show **Connected — dispatch off** when the connection is known but runtime controls are not proven. Do not show `Ready to enable` or `Enabled` for the installed adapter. Connection or billing confirmation cannot unlock the gate. Settings and Routing show the same reason, and the service rejects attempts to enable dispatch without the required controls.

For a profile or model that cannot send the required output cap, Settings › AI › Routing shows a split-specific hold on `grouping-judge`: **Split scans paused — this profile or model cannot provide 16,384 output tokens.** Identify the actual constraint and, for a profile or model limit, explain that the owner can choose a compatible configuration. For an input that cannot fit or cannot be admitted under the spend policy, report the existing applicable hold with split attribution rather than telling the owner to raise the cap. Do not mark compatible pair or cut work unavailable. Fixing a pre-send configuration hold does not release a window that already failed after a reply. Reuse existing status, focus, announcement, and design-system patterns.

```mermaid
flowchart TD
    A[Settings: check Claude Team connection] --> B{Account and exact model verified?}
    B -->|No| C[Show what needs checking; dispatch off]
    B -->|Yes| D[Show connection and billing evidence]
    D --> E[Show runtime control gate; dispatch off]
    E --> F[Keep connection or disconnect from Accomplice]
```

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `packages/conversations/src/grouping/{writer,ports}.ts` and `packages/conversations/src/schema/grouping.ts` — pass an explicit split operation and record private failed-window state. `grouping/split-scan.ts`, `judge/prompt.ts`, and existing prompt fixtures are regression surfaces; do not change window selection.
- Existing `apps/service/src/{database-worker,ai-jobs,ai-broker,ai-runtime}.ts` and `packages/ai/src/{tasks,configuration}.ts` — carry recipe-specific limits, failure handling, and diagnostics through the existing job path. Leave the maintenance pair-evaluation path unchanged.
- Recover `apps/service/src/{ai-subscription,claude-runtime}.ts` and `packages/ai/src/subscription.ts` from the preserved candidate; these modules do not exist at `8a960e1`. Adapt the recipe capability checks and leave `installedClaude().prepare()` closed.
- Recover the candidate's relevant Settings, contract, SDK, and store changes. Reconcile candidate migration `0036_ai_subscription` and its metadata with main's existing `0036_lifecycle_first_evidence_gate`; append new migrations using the current journal and snapshots. Do not replace or renumber a shipped migration.
- Port `apps/service/src/ai-process.int.test.ts` and `ai-process.test-support.mjs` acceptance changes; add focused grouping, admission, and Settings coverage. Update the agent code map, relevant wiki notes, and durable decisions with the implementation.

### Changes

*(Added by tech specs stage — delta on current main and the preserved candidate.)*

#### Baseline and evidence

Use the existing isolated run workspace after review. The run starts at `8a960e1`, matching the locally known `origin/main`. The candidate `bd2f4ad79068e1296a3f70291a75404b5ea9fb56` is readable in the local object store and has common ancestor `1e2ff34` with this base. The preserved bundle at `/Users/mast/Documents/Codex/2026-12-13/make-accomplice-runnable-at-a-predictable/work/104-preserved/accomplice-104.bundle` could not be opened under intake permissions; bundle verification was not performed. Use the specified bundle as the recovery source after review and check it resolves to the exact candidate. Leave the original canceled run `run_343eba90-7706-45a5-89cf-6182a2f60353` unchanged. Integrate useful changes against the host-approved current main without replacing overlapping files wholesale. Preserve model-freshness behavior, including digest reuse and the first-evidence gate, source and Browse proof behavior, and current CI selection, sharding, and staged migration checks.

The source checkout's `context-agent/wiki/claude-team-import.md` and sibling fixtures `104-split-acceptance.patch` and `104-split-acceptance-receipt.txt` record one pass and two failures on the preserved candidate. Truncation left grouping and progress intact and an unrelated summary published. Schema-invalid output made two Accomplice submissions. The large-result fixture sent 4,096 instead of 16,384. These are baseline results, not verification of the new base.

The later approved standalone Team trial used the owner's named seat, Claude Code `2.1.328`, Agent SDK `0.3.346`, and `claude-haiku-5-5`, with 16,384 output tokens, adaptive thinking, and medium effort. It observed one provider request per submission and three valid expected partitions, with 1,352, 7,594, and 13,295 output tokens including thinking. Workspace permission and allowance settings were confirmed for that trial; actual Team debit remained unverified. The trial supports the chosen cap, not a request ceiling, a billing guarantee, or authorization for installed dispatch.

#### Request and publication path

1. Identify the regular split recipe explicitly at the grouping writer and carry it through the judge port, `AiJobs.generateStructured`, the broker, and provider handoff. Do not infer the policy from prompt text or the shared task key. Keep the input window, overlap, context-only material, eligibility threshold, and reviewed-ID set unchanged. A cut recheck can use the split schema without receiving the regular scan's cap or retry policy.
2. Resolve a 16,384-token completion limit for regular split scans in recipe-level readiness and dispatch. Leave task defaults and other recipe limits intact. Send exactly 16,384 when admitted. If model capability, framed context, profile settings, or spend admission do not allow it, hold the affected recipe or input before sending. Do not send with a smaller cap, raise an owner's configured limit, or route elsewhere. For Team, keep the candidate's exact explicit-cap check, now against the recipe limit. An unset Team profile cap lets each recipe use its own requirement. Verify the effective cap at handoff, not just in Settings or the task catalog.
3. Reuse the current lease, source, access, freshness, route, and publication checks from [ADR-006](../adrs/adr-006-ai-provider-configuration.md) and [ADR-009](../adrs/adr-009-background-work.md). Parse the complete response, check the schema, then validate the exact reviewed partition and its boundary and witness rules. Only a current, accepted partition, including a valid no-split result, can advance progress. Reject an obsolete or unauthorized response even if its partition would otherwise pass.

**API-key upgrade policy for owner review:** Apply the same 16,384-or-hold rule to regular split scans on API-key routes as on Team. Current API-key profiles with an explicit maximum below 16,384, including 4,096 or 8,192, or a model with insufficient completion headroom, can stop running splits after upgrade even if they previously ran them. Leave saved profiles untouched, keep compatible pair and cut work running at prior limits, and show the split-only hold in Routing. If the owner deliberately selects a compatible configuration, pending work held before send can be rechecked on the same normal path. An admitted split budgets 16,384 output tokens, four times the former 4,096 baseline where that baseline applied; this can hit context or spend admission sooner. That is a reservation, not an estimate of the actual debit. Do not relax spend checks to keep the scan running.

#### Stop a failed window without consuming progress

For regular split scans, treat truncation, malformed JSON, schema mismatch, and semantic rejection as terminal for the unchanged window. This includes a schema-valid result that misses or duplicates reviewed IDs, moves the overlap anchor, or cannot support the proposed boundary in a partial scan. Return a typed unusable result instead of throwing into normal job retry or falling into the broker's repair loop. Keep quota, revocation, and uncertain provider execution on their separate recovery paths. Preserve other recipes' repair and recovery rules.

Persist a private, nullable failed-window fingerprint on the split work row, separate from scan progress and the last accepted judgment. Use the logical split work key and a digest of the material recipe inputs: recipe version, authorized rendered window, ordered reviewed and context membership, and the boundary inputs that affect validation. Job, attempt, provider, model, profile revision, boot, and heartbeat do not make an otherwise identical window new. Reuse the grouping input-dependency index so an edit to a consumed message can reconsider the failed window even if it does not add an unchecked message. Do not replace dependency records that support accepted effects. Legacy rows start without a marker and get no new boot obligation from this migration.

**An arrival outside the failed window is not a material change if the existing selector still produces the same input and validation basis.** Run the normal eligibility and capture checks for the arrival, but suppress the unchanged request. Do not skip the failed window, advance the cursor, or scan later unchecked messages out of order. If an arrival actually changes the selected material, use the normal guarded path for the new input. This PR accepts that a long conversation can remain stopped at the same window indefinitely, with later messages unchecked. An edit to consumed material or another genuine change to the selected input can make it eligible again; switching to a different model alone cannot. Lifting this restriction or bypassing a window is not part of this PR.

Check the marker before destination-specific reservation and at final admission. For truncation and parse or pre-publication validation failures, record it in the same writer settlement as the invalid outcome, subject to producer ownership and freshness. For rejection known only during guarded placement validation, record it in that writer transaction; commit no accepted judgment or partial effects. Keep existing membership, links, cuts, reviewed set, checked flags, cursor, and watermark. Completing the failed obligation must not swallow a newer one. An old reply can settle its own usage but cannot stamp a replacement row or change newer work. On restart, use existing possible-send and indeterminate accounting rather than replaying an unsettled handoff as though it never ran. An unchanged trigger, restart after failure, route edit, or unrelated wake sends no repair or replacement call.

Derive the Jobs diagnostic count from outstanding durable markers. Count one failed window per affected work item, not one failure per later append or wake. Clear the outstanding marker when a guarded recapture establishes a materially different eligible input, or the split work is retired. Read diagnostics without starting work or scanning message bodies. Record sanitized recipe attribution, effective cap, reported output tokens, and a closed failure reason where available. Tests can distinguish all four failure classes even if usage shares a safe code. Leave missing usage and unknown billing unknown. Do not log prompts, replies, raw credentials, or private input fingerprints.

#### Runtime admission decision for the owner

**Recommended: review and ship the gated PR.** Recover the useful Team connection, routing, broker, and fake-runtime coverage needed to prove the split behavior and the normal `conversation-summary` job path. Keep `installedClaude().prepare()` returning no executable seat. Inspection through the control channel is not preparation. A fake can prove the Accomplice path from reservation to publication, but it must never be installable as a live route or bypass the gate. This option preserves the hard request-control contract and requires no live inference to review or verify the PR.

**A working Team route needs additional evidence or a separately approved contract change.** One Accomplice submission is one call into the prepared runtime. Claude Code can send additional upstream Messages requests internally before Accomplice sees the outcome. Loopback measurements with two pinned runtime pairs observed one, two, and four provider POSTs for normal, once-truncated, and repeatedly truncated sequences, including additional POSTs after abort. Four is not an upper bound. SDK turns, stream starts, final success, and abort notifications do not establish a provider request count or an enforceable pre-send fence. Accomplice's writer reservation and serialized handoff fence its own submission, not each runtime-internal POST.

- **Keep hard request control:** Require supported pre-send control over every provider request, including continuations and retries. It must refuse a request before it leaves if the count, reservation, or authorization is invalid. Demonstrate the control offline under truncation, retry, abort, concurrent revocation, and restart with the pinned published runtime. No such control is proven. If it cannot be proven, leave the gate shut.
- **Consider a submission-only policy:** A separate proposal could bound Accomplice submissions while explicitly allowing an unverified number of internal provider requests with unverified debit per submission. It must revise the product's hard request-control and accounting contract, state the limits the owner cannot rely on, and define what gets reserved, what is held after uncertainty, and what Settings and usage report. Do not relabel a submission as one provider request or promise a provider request or dollar ceiling. Require separate explicit owner approval before changing admission. Spec approval for the gated PR, prior trial approval, and billing authorization are not that approval.

Under either policy, a working route still needs a supported installed execution context that binds the checked named seat, workspace, and exact model through send; enforces framing, completion, and complete-response classification; and isolates the unmodified published Claude Code runtime under Anthropic's integration conditions. Keep runtime-owned sign-in, no inherited API keys or provider overrides, no external tools, and no fallback to another account, provider, or paid route. Require current workspace permission, billing evidence, explicit task enablement, and separate authorization for charged or unknown exposure. Fence changes through final admission and publication. Park affected work on missing permission, expiry or revocation, unavailable model, quota, or disconnect; recheck the selected connection before recovery. Preserve ambiguous-input holds, queued work, and unknown billing attribution. Any future live qualification is a separately authorized synthetic probe, not part of this intake.

The owner can proceed with the gated PR, including its API-key hold policy, or defer it to consider a change. Neither choice enables installed Team inference. ChatGPT Business remains blocked before inference on workspace policy and requires app-specific registration, admin approval, and a qualified plan-use grant. Embeddings and other API-key recipes keep their existing routes. Claude Platform linked billing, Gemini (#105), full-import cost and reliability (#88/#91), and routine input narrowing (#111) are out of scope.

#### Verification and risks

Use only disposable synthetic data, fake model I/O, and fake provider transport. Count fake runtime submissions for one-submission acceptance and wire requests for API-key transport tests. An SDK event or usage row is not a count of Claude Code's internal provider requests. Port the saved cases into the emitted-service suite, extending them for malformed JSON, semantic rejection, unchanged wakes and restart, and a changed-input positive control. Include a failed continuation after an earlier successful window, then append messages that the fixture proves are outside the failed window. Verify the same selection, zero additional submissions, unchanged cursor, watermark and checked set, a count of one outstanding failed window, and unrelated work completing. Follow with a material edit and a valid accepted reply that resumes progress. Use committed-state barriers and fixture clocks.

Verify a fresh disposable store and upgrade from current main through existing staged checks. Upgrade with explicit API-key profile caps of 4,096 and 8,192 in separate fixture cases; verify the split-specific Routing hold, zero split POSTs, and successful eligible pair and cut work at prior limits. Confirm no profile is rewritten or silently clamped. With a compatible profile and model, prove the fake transport sends exactly 16,384 and an authorized split can publish. Test an otherwise compatible split held by spend admission without relaxing that policy. Keep baseline controls for `conversation-summary`, embeddings, fail-closed Team admission, and candidate recovery. Never start the installed service, use owner data, or make live inference requests in intake or automated verification.

The main integration risks are a colliding migration, an upgrade hold that looks like a broken route, a failed window that blocks later scan progress without explanation, and accidentally advertising a working Team connection. After review and authorized implementation, run `pnpm verify` and the normal PR checks through the host. Report selected, passed, failed, or unrun groups and reasons. No shared verification ran in this intake. No implementation, push, PR creation, release, or merge is authorized by this draft.

## Task list

*(Planning only. Autocatalyst pauses at `spec.human_review`; these tasks describe the gated option and do not authorize implementation or a runtime policy change.)*

- [ ] **Story: Restore a candidate that remains closed to live Team dispatch**
  - [ ] **Task: Recover the candidate on the current main baseline**
    - **Description**: Verify the specified bundle and exact candidate against `1e2ff34`. In the host-owned run workspace, port relevant changes and reconcile the migration journal, snapshots, and overlapping service and fixture files.
    - **Acceptance criteria**:
      - [ ] The original run stays unchanged. Record the candidate and comparison base; preserve current-main model freshness, source and publication fences, and CI behavior.
      - [ ] A disposable fresh install and upgrade from current main apply migrations without collisions or losing the first-evidence gate. Existing embedding routes remain independent.
    - **Dependencies**: None
  - [ ] **Task: Keep installed Team admission closed**
    - **Description**: Keep the installed preparation refusal and align Settings, route readiness, and the service enable action with it. Keep the fake runtime confined to tests.
    - **Acceptance criteria**:
      - [ ] Inspection can report the checked account, exact model, and billing evidence but cannot enable or send installed work. Verify zero installed submissions even with otherwise qualifying connection and grant data.
      - [ ] Fake normal jobs publish `conversation-summary`. Mock permission loss, revocation, expiry, unavailable model, quota, disconnect, restart, and concurrent binding change. Affected work parks safely, stale results cannot publish, and no fallback occurs. Unknown billing remains unknown.
    - **Dependencies**: Task: Recover the candidate on the current main baseline

- [ ] **Story: Run larger split scans and stop invalid windows safely**
  - [ ] **Task: Carry the split-only completion cap to the handoff**
    - **Description**: Pass the regular split recipe explicitly, with recipe-level readiness and enforced profile, capability, context, and spend checks. Show the split-specific hold in Routing.
    - **Acceptance criteria**:
      - [ ] A fake Team handoff and supported API-key transport receive exactly 16,384 for a regular split. Captured split input selection matches the old path. Pair, cut, and unrelated recipe controls keep their prior limits.
      - [ ] Upgrades from current main with explicit 4,096 and 8,192 API-key caps show the split-specific hold and send zero split POSTs. Eligible pair and cut work still runs at prior limits. Neither saved profile changes and neither split is silently clamped.
      - [ ] Insufficient model capability, framed context, or spend admission holds the affected split before send. Ordinary pre-send profile holds can recover after a compatible configuration is selected.
    - **Dependencies**: Task: Recover the candidate on the current main baseline
  - [ ] **Task: Persist and honor terminal split failures**
    - **Description**: Classify invalid output without repair, fence the private failure marker and its dependencies in the writer, and count outstanding unchanged failed windows in Jobs diagnostics.
    - **Acceptance criteria**:
      - [ ] All four failure classes yield one Accomplice submission for the stable eligible input and no partial grouping or progress change. Restart after settlement, repeated triggers, or route or model edits alone do not resubmit. Other recipes retain their repair behavior.
      - [ ] A consumed material edit enables fresh work without losing a queued successor. Stale or revoked replies cannot publish, advance progress, or mark replacement work failed.
      - [ ] Jobs diagnostics report one `split-window-failed-unchanged` entry in the count for one outstanding failed window, including after restart. Unchanged wakes do not inflate the count; a materially changed eligible recapture or retirement clears it.
    - **Dependencies**: Task: Carry the split-only completion cap to the handoff
  - [ ] **Task: Port and extend the saved split acceptance suite**
    - **Description**: Exercise the real job, broker, writer, and read paths with the saved patch's fakes and disposable fixtures. Use committed-state checks and material-change controls.
    - **Acceptance criteria**:
      - [ ] The simulated 5,000-token case observes 16,384 at handoff and publishes. A valid multi-segment case proves the partition commits. Truncated, malformed, schema-invalid, and semantic-invalid fixtures preserve the prior grouping and progress.
      - [ ] In a long conversation, fail a continuation after prior checked progress, then append messages proved to fall outside the failed window. The selected window stays identical; added submissions are zero; cursor, watermark, and checked set stay fixed; later messages remain unchecked; and Jobs shows one outstanding failed window. No shortcut samples a later window.
      - [ ] An unrelated summary queued after the failure publishes through the same fake connection. A consumed material edit yields one fresh guarded submission and a valid reply resumes progress. Held replies cover access loss and supersession.
    - **Dependencies**: Task: Persist and honor terminal split failures; Task: Keep installed Team admission closed

- [ ] **Story: Prepare evidence for a gated PR**
  - [ ] **Task: Record verification and remaining admission limits**
    - **Description**: Run normal verification after implementation approval. Prepare PR evidence and update the code map, decisions, and wiki without releasing or enabling Team dispatch.
    - **Acceptance criteria**:
      - [ ] Record `pnpm verify` and applicable normal PR check results, including any group that could not run and why. Keep fake acceptance counters separate from historical provider observations and billing evidence.
      - [ ] Document candidate provenance, the split-only upgrade hold, failed-window diagnostics, no fallback, and remaining pre-send-fence proof or owner policy decision. No live inference or owner data is used, and no runtime policy is changed.
    - **Dependencies**: Task: Port and extend the saved split acceptance suite
