---
created: 2026-12-16
last_updated: 2026-12-16
status: draft
issue: 104
specced_by: autocatalyst
---
# Enhancement: Claude Team split-scan PR

## Parent feature

[Conversation grouping by outcome](feature-conversation-grouping-by-outcome.md) scans readable messages for distinct outcomes and commits a split only when the partition and its evidence are valid. [AI provider configuration](feature-ai-provider-configuration.md) supplies the shared `grouping-judge` route, model profiles, admission, and usage recording. This enhancement changes only the regular Claude Team split scan, not API-key split scans, pair judgments, or rechecks of existing cuts.

## What

Restore the preserved Claude Team candidate behind its existing live gate. Give regular Team split scans a 16,384-token output budget without changing which messages they read. If a Team split reply is truncated or fails JSON, schema, or split validation, preserve the grouping and leave the window unchecked. Let unrelated work continue, and do not repair or automatically resubmit that unchanged failed window on Team. The owner can deliberately move pending work to an API-key profile under its existing rules; Accomplice never makes that choice automatically. This is partial work: installed Team execution stays off and #104 stays open.

**Publication blocker for spec review:** The current issue-linked Autocatalyst workflow automatically adds a closing reference to the PR body. It cannot guarantee that this partial PR leaves #104 open. Keep the run at spec review until the host can confirm a non-closing publication path or an enforced stop before publication. The Accomplice changes do not fix Autocatalyst's publisher.

## Why

The preserved candidate sent 4,096 output tokens for a fixture that required a simulated 5,000, and it submitted a schema-invalid Team split twice. The larger cap gives a valid partition room to complete. Stopping after an unusable result avoids another Accomplice submission that may cost the owner. Neither change limits how many provider requests Claude Code can make inside one submission.

## User stories

- The owner can verify that a regular Team split can publish above the old cap without changing the message window or the limits of other recipes.
- The owner can keep using existing grouping after an invalid Team split. Unrelated work can finish, and a material change to the selected inputs can make the failed window eligible again on Team.
- The owner can keep existing API-key split profiles running with their prior limits, including when explicitly rerouting a pending scan after a known-invalid Team reply. They can inspect a Team connection without enabling live dispatch or closing #104.

## Design changes

*(Added by design specs stage — delta on grouping and AI Settings.)*

No Browse, preview, or grouping controls change. A failed Team scan does not create a partial split, mark messages checked, or look like a successful scan. Normal source and proof withdrawal still applies. Use the existing scoped input-hold and invalid-output diagnostics to explain why a Team window is not retried; do not add a retry button, new dashboard, or separate count. Do not introduce an API-key split hold or new Routing status. An explicit profile change uses existing Routing controls and is not a repair action.

Preserve the candidate's connection inspection and safe disconnect in Settings › AI. A non-inference check can show Claude Team, the verified account or workspace, the exact model, and available billing evidence. The installed route remains off even when inspection succeeds and the owner confirms billing. Use existing connection and readiness states; do not present the route as ready to enable or enabled. The service must enforce the same gate independently of Settings. Disconnect affects the Accomplice binding, not Claude Code sign-in.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `packages/conversations/src/grouping/{writer,ports}.ts` and `apps/service/src/{database-worker,ai-jobs,ai-broker}.ts` — distinguish regular scan from cut recheck through the judge and broker path; apply the new limit and invalid-output stop only when the resolved target is Claude Team. `grouping/split-scan.ts`, `judge/prompt.ts`, and the API-key transport are regression surfaces, not requests to change input selection or API-key policy.
- Recover `apps/service/src/{ai-subscription,claude-runtime}.ts` and `packages/ai/src/subscription.ts` from the candidate; these modules are not on the main baseline. Adapt recipe capability checks and keep `installedClaude().prepare()` closed. Reuse the candidate's input admission, usage, and existing scoped Jobs diagnostics before adding storage or a new diagnostic.
- Recover the candidate's relevant Settings, contract, SDK, and store changes. Reconcile candidate migration `0036_ai_subscription` with main's `0036_lifecycle_first_evidence_gate`; append the subscription migration and regenerate its metadata from the current journal and snapshots. Do not replace or renumber a shipped migration.
- Port `apps/service/src/ai-process.int.test.ts` and `ai-process.test-support.mjs` fixtures and add focused scope regressions. Update the agent code map, wiki notes, and decisions if implementation changes their subject. The Autocatalyst publisher is an external dependency, not part of the Accomplice diff.

### Changes

*(Added by tech specs stage — delta on current main and the preserved candidate.)*

#### Baseline and evidence

The run branch is at spec commit `1b9f1af` on main baseline `8a960e1` as seen at intake. Candidate `bd2f4ad79068e1296a3f70291a75404b5ea9fb56` is readable in the local object store and shares prerequisite `1e2ff34` with the baseline. Intake permissions prevented opening the preserved bundle at `/Users/mast/Documents/Codex/2026-12-13/make-accomplice-runnable-at-a-predictable/work/104-preserved/accomplice-104.bundle`; its contents were not verified. After review and host authorization, verify and restore that exact candidate from the bundle in the existing isolated run workspace. Leave canceled run `run_343eba90-7706-45a5-89cf-6182a2f60353` unchanged. Integrate against host-approved current main without replacing overlapping files wholesale. Preserve newer model-freshness behavior, including digest reuse and the first-evidence gate, current source and publication fences, and CI selection, sharding, and staged migration checks.

The source checkout's `context-agent/wiki/claude-team-import.md` and its sibling fixtures `104-split-acceptance.patch` and `104-split-acceptance-receipt.txt` record one pass and two failures. Truncation preserved grouping and progress and an unrelated summary published. Schema-invalid output made two Accomplice submissions. The large-result case sent 4,096 instead of 16,384. These are historical candidate results, not verification of the restored code.

The later approved synthetic Team trial used the owner's named seat, Claude Code `2.1.328`, Agent SDK `0.3.346`, and Haiku 5.5 (`claude-haiku-5-5`), with a 16,384 cap, adaptive thinking, and medium effort. It observed one provider request per submission and three valid expected partitions, with output counts of 1,352, 7,594, and 13,295 including thinking. The owner confirmed workspace permission and allowance settings for that trial; actual Team debit remained unverified. The trial supports the cap choice, not a request ceiling, billing guarantee, or installed dispatch approval.

#### Cap and request path

Use both the resolved Claude Team target and an explicit regular-scan identity to select the new behavior. The candidate currently labels regular scans and cut rechecks `grouping-split`; distinguish them at the grouping writer and carry the distinction through the judge, `AiJobs.generateStructured`, and broker. Do not infer regular scans from the schema or prompt text. Keep the existing eligibility threshold, selected messages, bounded windows, reviewed overlap, context-only messages, and partition validation.

Resolve exactly 16,384 output tokens for an admitted regular Team split. Use the same recipe limit for the candidate's capability, explicit profile cap, framed-context, spend admission, and handoff checks. An unset Team cap takes the recipe's requirement. Do not silently lower a Team split's cap to get it admitted, weaken existing checks, or switch routes. Pair and cut retain their prior limits and repair behavior. Do not change the shared task default, the API-key broker cap resolution, or the API-key profile on upgrade. Explicit API-key caps of 4,096 and 8,192 continue to dispatch, and unset caps resolve as on current main. Compare actual requests through the normal grouping broker to the main baseline, including the Anthropic client default and the OpenAI-compatible grouping broker default. This is not a change to either client's generic unset behavior.

#### Invalid Team split recovery

Treat truncation, malformed JSON, schema mismatch, and semantic rejection of a regular Team split as terminal for the unchanged input on Team. Semantic rejection includes a schema-valid reply that does not partition the reviewed IDs exactly or that violates the existing anchor, boundary, or witness rules. A current, valid partition or valid no-split result may publish under the existing guards and advance scan progress. Invalid, stale, or unauthorized output cannot publish a partial judgment, move messages, add links or cuts, mark messages checked, or move the cursor or watermark.

Suppress both immediate repair and automatic Team resubmission after settlement, including after restart, repeated enqueue, or a Team profile or model change. Reuse the candidate's writer-owned input identity, scoped model-input hold, and sanitized usage diagnostics where they meet this requirement. The stop must match the logical split work and material input basis across Team profile changes, not depend only on a revision-specific budget record. If existing records cannot represent that stop, extend the subscription hold narrowly for attributable invalid Team output. Keep this distinct from an ambiguous send; it must not pause the connection or block other jobs.

**An explicit API-key reroute can run the unchanged window.** After an attributable invalid Team reply has settled, if the owner commits a change to `grouping-judge` selecting an API-key profile, reconcile the pending obligation against the new route. If the window is still pending and eligible, dispatch it through normal API-key admission at that profile's existing cap and with its existing repair policy. Do not release the Team wait on mere profile creation, model changes, or provider failure; require a committed route selection. The Team stop does not block the selected API-key route, and the route change does not erase the stop: if the same window is still unchecked and unchanged on a return to Team, it remains blocked on Team. There is no automatic fallback. The candidate's cross-route safeguards for ambiguous or possibly sent work still apply; rerouting is not a way around them.

Check the Team stop before reservation and again at final Team admission. Record response-level invalidity in guarded writer settlement and placement-level invalidity in the guarded placement transaction, without committing partial placement effects. A stale completion can settle its original usage but cannot mark superseding work failed or swallow a newer obligation. Preserve the candidate's possible-send, restart, quota, and ambiguity handling; do not relabel provider outages or permission loss as invalid output. Report the effective cap, reported output tokens, and safe failure reason where available through existing diagnostics. Leave missing counters and unknown billing unknown. Do not log prompts, replies, credentials, or fingerprints.

Reevaluate on Team only when a fresh authorized capture changes the selected material or validation basis. Reuse existing material dependencies and scoped wakes so an edit to a consumed message can make a failed window eligible even without adding a message. A heartbeat, restart, or append beyond a bounded window does not justify retry on Team if the existing selector still returns the same input. Later messages can remain unchecked behind that failed window; this partial PR does not bypass or advance it. Existing Jobs input-hold and usage diagnostics show why no new submission was made; unchanged wakes do not count as new failures.

#### Installed runtime remains gated

Keep `installedClaude().prepare()` returning no executable seat. Inspection is not preparation. Preserve the candidate's fail-closed named-seat, workspace, exact-model, permission, billing, spend, and publication checks. The runtime owns Claude sign-in. Do not inherit API keys or provider overrides, enable external tools, or fall back to another account, provider, API key, or billing route. Keep affected work parked when connection requirements fail and recheck the same connection for recovery; stale results cannot publish. Keep fakes reachable only from disposable test composition.

One Accomplice submission is one handoff to the runtime. Claude Code can send multiple upstream Messages requests inside that handoff. Earlier loopback sequences observed one, two, and four POSTs, with additional POSTs after abort in some cases. Four is not a ceiling. SDK turns, stream starts, final success, and abort do not establish a pre-send fence that can reject each retry or continuation before it leaves. The existing writer reservation and handoff fence governs what Accomplice submits, not each provider request.

The live adapter and provider-internal admission remain open under #104. A working route under the existing contract needs a supported pre-send control over every upstream request, proof of isolation and same-seat execution using the published runtime, and the existing owner permission, billing, and enablement checks. Verify such a control offline under retry, truncation, abort, concurrent revocation, and restart before considering separate synthetic qualification. A submission-only alternative would change the hard request-control and accounting contract: it could bound Accomplice submissions but could not promise a per-provider request or dollar ceiling. It requires a separate proposal and explicit owner approval. This partial PR authorizes neither a policy change nor another live trial. ChatGPT Business, Claude Platform linked billing, Gemini (#105), full-import cost and reliability (#88/#91), and routine input narrowing (#111) remain out of scope.

#### Non-closing publication prerequisite

Read-only inspection of the Autocatalyst host code shows that `packages/core/src/pr-open-handler.ts` supplies `run.trackedIssue?.url` to `buildPullRequestContent`. `packages/core/src/pr-content.ts` adds `Closes <issue URL>` whenever that value is present, and `pr-content.spec.ts` explicitly expects the closing line. The handler uses that rendered content for direct publication and draft promotion. There is no non-closing choice on that rendering path for this linked run. Editing the spec, asking for neutral summary prose, publishing a draft first, or removing the line after publication is not a guarantee.

Keep the issue link for traceability. Before leaving spec review, the host must confirm either a publication path that cannot close #104 or an enforced stop before any PR creation or promotion until such a path is available. Do not change Autocatalyst in the Accomplice implementation or bypass the host workflow. Before any eventual publication, verify offline with a fake code-host transport that every enabled create, update, or promotion path for this run either sends non-closing content or is blocked before a remote write. Check the actual outgoing body and candidate commit messages, not just the proposed summary. Use a neutral reference such as `Refs #104` in the eventual PR and leave the outstanding work on the issue. No publication-path tests ran at this gate; the limitation is established by source inspection.

#### Verification and risks

Use only disposable synthetic fixtures, fake model I/O, and fake provider transport. Count Team submissions at fake runtime handoff and API-key requests at the fake wire boundary. Port the saved acceptance cases through the real service, broker, grouping writer, and read path. Verify a 16,384 Team request and successful publication in the simulated 5,000-token case, plus a valid multi-segment partition. Cover all four invalid-output classes, prior progress in a failed continuation, an append outside that window, restart, and a changed-input positive control. Use committed-state barriers and fixture clocks, not delays. Confirm an unrelated summary submitted after the failed split still publishes on the same fake Team connection and that stale or revoked replies do not publish.

For the reroute regression, settle an attributable invalid fake Team reply and prove there is no API-key request and no second Team submission before a routing edit. Without changing the window, commit an owner route change to a fake API-key profile capped at 8,192. Prove the same logical window makes one API-key request at 8,192 with a valid fixture reply, publishes only after that reply, and makes no more Team submissions. Also verify that returning to Team while the input is still unchecked and identical does not lift its Team stop, and that an ambiguous-send hold does not become eligible on API-key reroute.

Verify fresh disposable stores and upgrade from current main through existing staged checks. Prove explicit 4,096 and 8,192 API-key profiles and unset profiles still dispatch at prior limits, with no profile rewrite or new hold. Exercise Team pair, cut, and unrelated recipes for unchanged limits and repair behavior. Check Team non-inference inspection, permission and consent loss, expiry, unavailable model, quota, disconnect, restart, concurrent binding change, no fallback, and unknown billing with fakes. Main risks are overwriting a shipped migration, leaking Team policy into API-key routes, retrying unchanged input, and accidentally making installed Team appear ready. After authorization, use `pnpm verify` and normal PR checks; report any unrun groups and why. No shared verification, implementation, live inference, push, PR publication, release, or merge at this spec gate.

## Task list

*(Planning only. Stop at `spec.human_review`; this list does not authorize implementation, publication, or a change to runtime admission.)*

- [ ] **Story: Keep #104 open**
  - [ ] **Task: Confirm the non-closing publication boundary**
    - **Description**: Resolve the host-side publication blocker before leaving spec review. Keep the original issue link; require either a proven non-closing host path or an enforced stop before PR creation and promotion.
    - **Acceptance criteria**:
      - [ ] The owner sees the current renderer's unconditional closing behavior and the selected host restriction before implementation starts.
      - [ ] Before any eventual publication, an offline test of the actual outgoing path proves it cannot emit an auto-closing reference for #104, including on promotion, or proves that unsupported publication stops before a remote write. Candidate commit messages also contain no closing instruction for #104.
    - **Dependencies**: None

- [ ] **Story: Restore the preserved candidate behind its existing gate**
  - [ ] **Task: Recover and reconcile the candidate on current main**
    - **Description**: Verify and restore the exact bundle candidate in the host-owned workspace. Reconcile overlapping code, test fixtures, migrations, and metadata against the approved baseline. Require at least the enforced publication stop before starting.
    - **Acceptance criteria**:
      - [ ] Record bundle provenance, candidate SHA, and main base; the original run is untouched. Preserve model freshness, source and publication safeguards, and current CI behavior.
      - [ ] Disposable fresh install and upgrade apply migrations without collisions and preserve the first-evidence gate and the existing embedding route.
    - **Dependencies**: Task: Confirm the non-closing publication boundary
  - [ ] **Task: Preserve fail-closed installed Team admission**
    - **Description**: Keep inspection and disconnect, the installed preparation refusal, and existing account, permission, billing, publication, and no-fallback safeguards. Use only injected fakes to exercise successful execution.
    - **Acceptance criteria**:
      - [ ] Inspection shows the checked workspace or account, model, and available billing evidence; neither inspection nor otherwise qualifying connection and grant data enables an installed send.
      - [ ] A normal background summary publishes with the fake Team runtime. Permission and consent loss, expiry, unavailable model, quota, disconnect, restart, and binding races preserve safe holds and prevent stale publication or fallback. Unknown billing stays unknown.
    - **Dependencies**: Task: Recover and reconcile the candidate on current main

- [ ] **Story: Fix only regular Team split scans**
  - [ ] **Task: Send the higher cap only for regular Team splits**
    - **Description**: Differentiate regular scans from cut rechecks at the writer. Use the 16,384 requirement only for the resolved Team regular-scan path and verify it through handoff.
    - **Acceptance criteria**:
      - [ ] The fake Team split runtime receives exactly 16,384, and the selected input and window match the baseline. Team pair and cut limits and other recipe limits are unchanged.
      - [ ] Upgraded API-key profiles with explicit 4,096 and 8,192 caps still dispatch at those caps; unset Anthropic and OpenAI-compatible grouping profiles match baseline wire requests. There is no profile rewrite, split hold, or new Routing status for them.
    - **Dependencies**: Task: Recover and reconcile the candidate on current main
  - [ ] **Task: Stop unchanged invalid Team windows without repair**
    - **Description**: Reuse scoped input holds, usage, and writer fences to suppress repair and automatic Team resubmission for the same failed input. Reconcile a deliberately changed route without erasing its Team stop or weakening ambiguity safeguards.
    - **Acceptance criteria**:
      - [ ] Truncated, malformed, schema-invalid, and semantically invalid replies cause one Team submission with no changes to grouping or checked progress. Restart, unchanged wakes, and Team profile or model edits alone do not submit again.
      - [ ] An append outside the failed window does not bypass it or advance progress. Existing diagnostics identify the hold. A material change to the captured inputs allows fresh work without losing a newer obligation, and invalidity does not pause unrelated jobs.
      - [ ] The invalid Team stop is checked on Team, not on a deliberately selected API-key route. Returning to Team with the same pending input remains blocked. The existing cross-route hold for an ambiguous send still applies.
    - **Dependencies**: Task: Send the higher cap only for regular Team splits
  - [ ] **Task: Port the saved split acceptance tests**
    - **Description**: Run the preserved cases and scope regressions through the emitted service using only fake model and provider I/O.
    - **Acceptance criteria**:
      - [ ] The simulated 5,000-token result publishes at a requested 16,384; a multi-segment result proves guarded partition publication. A failed continuation preserves prior progress.
      - [ ] An unrelated summary queued after invalidity publishes. Test-held responses prove source withdrawal and supersession cannot publish or overwrite a newer hold. Compare API-key and other recipe repair behavior against the unchanged path.
      - [ ] After a failed Team split, confirm zero fallback requests. Explicitly commit an 8,192-cap API-key route without editing the input. The same pending window makes exactly one fake API-key request at 8,192 for a valid reply and publishes under normal guards; the Team submission count stays at one.
    - **Dependencies**: Task: Stop unchanged invalid Team windows without repair; Task: Preserve fail-closed installed Team admission

- [ ] **Story: Prepare partial PR evidence**
  - [ ] **Task: Record verification and the outstanding Team work**
    - **Description**: After approval, run the project's normal verification and prepare the evidence for a non-closing partial PR. Update relevant agent context.
    - **Acceptance criteria**:
      - [ ] Record `pnpm verify` and applicable PR checks, with reasons for unrun groups. Separate fake submission counts from historical provider POST observations and unknown debit.
      - [ ] The PR evidence says installed dispatch remains off and #104 remains open for the live adapter and provider-internal request admission. No live inference, release, or runtime policy change is included.
    - **Dependencies**: Task: Port the saved split acceptance tests
