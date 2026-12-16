---
created: 2026-12-16
last_updated: 2026-12-16
status: draft
issue: 104
specced_by: autocatalyst
---
# Enhancement: Installed Claude Team and split scans

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md) supplies model profiles, task routing, admission, and usage recording. [Conversation grouping by outcome](feature-conversation-grouping-by-outcome.md) uses that flow to check readable message windows and commits a split only when the partition and its evidence are valid. This enhancement delivers installed Claude Team support and changes the regular Team split recipe without changing API-key or embedding behavior.

## What

Let the owner connect a named Claude Team seat through Claude Code, inspect the account or workspace and exact model, record workspace permission and billing evidence, and explicitly enable selected background work on that binding. Accomplice limits its own submissions, not the provider requests Claude Code may make within them. Regular Team split scans use a 16,384-token output cap. An unusable reply leaves grouping and scan progress intact, does not trigger an automatic repair or resubmission for the same Team input, and does not stop unrelated work. This replaces the gated-only delivery scope. ChatGPT Business remains gated, so this PR must not close #104.

## Why

The preserved candidate includes connection and writer safeguards but deliberately refuses installed runtime preparation. It also sent 4,096 tokens for a split fixture requiring a simulated 5,000 and submitted a schema-invalid split twice. The owner has accepted Claude Code's provider-internal continuation and uncertain actual cost. Accomplice can deliver a working route without pretending to control those requests, provided it verifies the binding and authorization before handoff, bounds its own submissions, and never automatically replays an ambiguous send.

## User stories

- The owner can verify the Team seat or workspace and exact model, record what their organization permits, and enable only the routes they intend to use.
- The owner can use normal background summarization through Team and see what needs recovery when permission, billing evidence, identity, model availability, or quota changes, without Accomplice choosing a fallback.
- The owner can get a valid Team split above the old cap. Failed windows stay unchecked while unrelated work continues, and a material input change can make the window eligible again.
- The owner can distinguish Accomplice submissions, tokens reported by the runtime, observed continuation, and list-price estimates from actual billing.

## Design changes

*(Added by design specs stage — delta on AI Settings and usage.)*

Reuse the candidate's Settings › AI connection, routing, and usage surfaces. Keep **Check connection**, **Record workspace policy**, and **Enable** separate. Once the connection check identifies the account or workspace and exact model, ask the owner to attest that the organization permits this workload on that binding. Record what they observed about included allowance, extra usage, and credits. Show the source, observation time, expiry, selected routes, and billing category: **Included allowance**, **Charged credits**, or **Unknown**. Label this as owner-recorded workspace evidence, not SDK-verified permission or a receipt for a charge.

Missing, expired, or mismatched evidence keeps dispatch off and asks the owner to record current evidence for the checked binding. A current attestation with unknown billing is different from missing evidence. For example, when allowance is available but extra usage is enabled and credits have not been used, show **Unknown** and explain that credits may be charged after the allowance runs out. Charged or unknown exposure requires separate authorization for the current evidence, binding, selected routes, and expiry; that authorization does not enable dispatch by itself. Explain before enablement that one Accomplice submission may make multiple provider requests and that actual debit may be unknown.

```mermaid
flowchart TD
    A[Sign in through Claude Code] --> B[Check Team connection in AI Settings]
    B --> C{Seat, workspace and exact model verified?}
    C -->|No| D[Keep dispatch off and show recovery action]
    C -->|Yes| E[Record owner attestation for this binding]
    E --> F{Current permission and billing evidence?}
    F -->|No| D
    F -->|Yes| G{Charged credits or unknown?}
    G -->|Yes| H[Authorize exposure separately]
    G -->|No| I[Explicitly enable selected routes]
    H --> I
    I --> J{Binding, evidence and grant current at admission?}
    J -->|Yes| K[Run selected work]
    J -->|No| D
```

Reuse existing paused and recovery states. Disconnect disables the Accomplice binding and leaves Claude Code sign-in alone. Show the relevant recovery action for expired evidence or authorization, permission loss, account or model mismatch, quota, or an ambiguous send. Rechecking or resuming the connection does not authorize replay of a held input. In Usage, show submissions, reported tokens, observed continuation, and list-price estimates separately. Show missing measurements and unknown billing as unknown, not zero. Add no Browse controls, retry button, or grouping dashboard. Existing source and proof withdrawal still applies.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- Recover the candidate's `apps/service/src/{claude-inspect,claude-runtime,ai-subscription}.ts` and `packages/ai/src/subscription.ts`, with the relevant boot, writer, broker, contract, SDK, Settings, and store wiring. Replace the installed `prepare()` refusal with checked execution, not an unconditional allow. Extend the existing policy-recording action and readiness projection for binding scope and expiry.
- `apps/service/src/{ai-jobs,ai-broker,database-worker}.ts` and `packages/conversations/src/grouping/{writer,ports}.ts` — distinguish regular split scans from cut rechecks, carry the Team-only cap, and stop invalid Team windows without repair. Keep `grouping/split-scan.ts` selection and API-key transport behavior unchanged.
- Reuse `packages/ai/src/{usage,rates}.ts` and existing usage projections and Settings components. Extend only the records and safe projections needed to distinguish submission, observed continuation, usage, and estimation.
- Reconcile the candidate's `0036_ai_subscription` with main's `0036_lifecycle_first_evidence_gate`; append migrations and regenerate metadata against the current journal and snapshots. Do not replace or renumber shipped migrations.
- Port the saved acceptance tests into the service fixtures and add installed-adapter coverage. Update the agent code map and wiki alongside implementation. Record the Team-only submission policy in a companion to ADR-006, proposed as `context-human/adrs/adr-016-claude-team-submission-admission.md`, and index it with the reviewed documentation changes. The Autocatalyst publication guard is a host responsibility, not part of the Accomplice code diff.

### Changes

*(Added by tech specs stage — delta on current main and the preserved candidate.)*

#### Baseline and evidence

Restore candidate `bd2f4ad79068e1296a3f70291a75404b5ea9fb56` from `/Users/mast/Documents/Codex/2026-12-13/make-accomplice-runnable-at-a-predictable/work/104-preserved/accomplice-104.bundle` in the existing isolated run workspace after review. The local object is readable and shares prerequisite `1e2ff34` with the intake main baseline `8a960e1`; intake permissions did not allow reading the bundle itself. Verify the bundle, exact candidate, and prerequisite in host-approved current main before restoration. Leave original canceled occurrence `run_343eba90-7706-45a5-89cf-6182a2f60353` unchanged. Reconcile overlaps without losing main's digest reuse, first-evidence gate, source and publication fences, existing credential handling, or CI selection, sharding, and staged migration checks.

The source checkout's `/Users/mast/git/accomplice/context-agent/wiki/claude-team-import.md` and sibling fixtures `104-split-acceptance.patch` and `104-split-acceptance-receipt.txt` record one pass and two failures on the candidate: truncation preserved grouping and unrelated progress, schema-invalid output caused two Accomplice submissions, and the 5,000-token simulation received 4,096. The later approved standalone trial matched the existing CLI Team sign-in to the SDK session's account and organization before submission. Claude Code `2.1.328`, Agent SDK `0.3.346`, and `claude-haiku-5-5` with a 16,384 cap, adaptive thinking, and medium effort produced three valid partitions using 1,352, 7,594, and 13,295 output tokens, including thinking. Each had one observed provider request; actual debit was unverified. Use the session-check pattern and split evidence, not the standalone harness. Do not repeat the trial or run another live probe.

#### Workspace permission and billing evidence

Use the authenticated owner's attestation as the permission and billing policy source for this delivery. The owner reviews workspace-admin confirmation or workspace policy for permission, and workspace-admin confirmation or quota settings for allowance and credits. Reuse the candidate's policy action and closed evidence fields; no live organization policy query or new admin credential is required. The SDK session check establishes runtime identity and model evidence only. It does not attest to organizational permission, the credit policy, or actual debit.

Store the attestation against the checked Team binding revision, which identifies the named seat, workspace, and exact model. Record the owner, affirmative or denied permission for this workload, source and observation time for each recorded claim, and the allowance, extra-usage, and credit-use observations. Reject future or superseded observations and saves against a stale binding. Use a 30-day validity window from the observation time, proposed for this review; use the earliest expiry of the observations that make up the current evidence. The writer computes expiry, and inspection, restart, or re-saving the same observation cannot extend it. Previously stored policy without a binding scope or usable expiry requires fresh attestation rather than grandfathering.

An absent, expired, or mismatched attestation blocks admission before category derivation. For a current, matching attestation, use the first matching rule below. The category describes evidence and exposure, not actual debit.

| Recorded billing evidence | Category |
| --- | --- |
| Allowance available, extra usage disabled, and credit use explicitly recorded as false | **Included allowance** |
| Credit use explicitly recorded as true and extra usage not recorded as disabled | **Charged credits** |
| Every other combination, including conflicting or unknown observations | **Unknown** |

In particular, available allowance with extra usage enabled and `usesCredits: false` or `null` is **Unknown**, not **Included allowance** and not missing evidence. No credit use so far does not rule out charging on the next submission. Separate charged or unknown authorization remains tied to the current evidence revision, binding, and route selections, and cannot outlive the evidence. It neither substitutes for affirmative workspace permission nor enables work by itself.

Changing the binding, disconnecting, recording withdrawal or denial, or replacing the permission or billing evidence invalidates stale grants and authorizations through the writer's generation fence. Route or profile changes require a matching grant for the new selections; they do not transfer policy to a different binding. At enablement, resume, and final admission, check the current evidence revision, scope, positive permission, billing category, and expiry against the writer clock. Include the earliest applicable expiry in the handoff permit, and recheck before yielding the prompt and at publication. Expiry while queued cannot send; a response received after permission expires may settle known usage but cannot publish. Renewing evidence requires a fresh owner observation and explicit enable or resume under current policy; it does not clear an ambiguous-send hold.

#### Installed adapter and admission

1. Use the supported published Claude Code executable with the pinned Agent SDK. Verify the supported version pair and exact model; the initial evidence covers the versions and model above. Use a bounded private subprocess, an isolated working directory, and an allowlisted environment carrying only what the runtime needs for named-seat sign-in and execution. Keep credential bytes in the runtime. Exclude inherited API keys, provider and endpoint overrides, redirecting proxies, tools, connectors and MCP, plugins, hooks, project settings and instructions, persisted or resumed sessions, and auth, model, provider, and paid fallback. A missing binary, unsupported version, or unverifiable isolation makes the route unavailable.
2. Inspect without producing a user turn. For each dispatch, prepare a fresh, prompt-free execution session and check its first-party Team identity, account and organization, and exact selected model against the stored binding. A model listing establishes availability, not the chosen execution model. Use the same checked session for submission; do not reopen an unchecked one or lend it to another call. Verify recipe framing, context headroom, and effective completion controls before handoff. If a required control cannot be established, block the affected binding or recipe rather than assuming the control or dropping inputs.
3. At final admission, reuse the writer's scoped opt-in, input holds, and binding and route fences. Recheck prepared session evidence, exact profile and route revisions, current permission and billing evidence and authorization, source access, and lease. Serialize the final decision and handoff with disconnect, revocation, and route changes. Commit the reservation and possible-send record before yielding the prompt to the checked session. Do not hold a writer transaction over inference.
4. Publish only a complete, positively attributable terminal reply that passes the existing parser, domain validation, and current source, route, and publication guards. Do not publish intermediate text, fragments, or a response with uncertain terminal state, account, model, or billing path. Internal continuation can yield an admissible final result if it is complete, attributable, and valid. Abort and close on invalidation or timeout as cleanup, not as evidence that upstream requests stopped. A stale completion can settle known usage against the original reservation but cannot publish or declare recovery.

#### Submission bounds and recovery

The owner approved a **submission-level contract for Claude Team** in the Autocatalyst human scope review of this run on 2026-12-16 at 00:34:15 UTC, feedback `fb_e2a9445c-e98e-4958-bfb1-e4f80411dcda` (human message `c5c7b5e1-7e30-4d04-9b10-664571ce6279`). Record that reference in the companion **ADR-016 — Claude Team submission admission**, alongside [ADR-006](../adrs/adr-006-ai-provider-configuration.md). Record the allowed target, durable submission bounds, same-session checks, ambiguity and publication fences, no upstream-request or dollar ceiling, and unknown actual debit. This exception applies only to Claude Team through the published runtime; other providers do not inherit it. Future expansion requires a separate reviewed decision.

One submission is one Accomplice handoff of a task prompt to a checked runtime session. Claude Code may make several upstream requests for that submission; the adapter does not require a hard upstream-request ceiling or a proven fence in front of every internal request. Earlier loopback stop sequences observed one, two, and four provider POSTs and additional POSTs after abort. These are observations, not bounds. SDK turns and stream events are not proof of how many upstream requests occurred.

Keep the writer's durable budget enforcement on Accomplice submissions. For a regular Team split allow one consumed or possibly consumed submission for unchanged input; proven pre-send non-consumption does not consume that allowance. For other Team recipes retain the candidate's bounded two-reservation policy and existing eligible repair conditions. Do not add a follow-up because Claude Code reports a continuation or telemetry is incomplete. Preserve logical-input identity across job recreation and restart. A regular Team split's stop must not reset on a Team model, profile, or account edit alone. Do not change API-key budgets or retry rules.

Keep ambiguous inputs held across restart and route changes, including a crash after reservation where handoff cannot be ruled out. Do not release that reservation or replay the input without affirmative evidence of non-consumption. Keep definite pre-send failure, explicit quota rejection, and attributable invalid replies separate from possible sends. Reuse scoped pauses, fresh binding checks, explicit recovery, and the candidate's quota and consent checks. Disconnect or revocation closes matching permits and invalidates publication. Preserve queued work and the last permitted result.

#### Regular Team split cap and invalid replies

Apply exactly 16,384 output tokens only to regular split scans on Claude Team. The candidate labels regular scans and cut rechecks `grouping-split`; distinguish them at the writer and carry the recipe identity through readiness, reservation, broker, and adapter. Use the same limit for profile compatibility, framed context, and handoff. Do not silently clamp a Team split, trim its input, or select another model to make it fit. Pair judgments, cut rechecks, other recipes, and API-key cap resolution retain prior limits. Keep reviewed IDs, bounded windowing, overlap, context-only messages, and input selection unchanged.

For truncated, malformed, schema-invalid, or semantically invalid regular Team split replies, settle attributable usage and suppress repair or automatic resubmission of the unchanged Team window. A semantic rejection includes failure of exact partition, anchor, boundary, or witness checks. Record the stop in guarded settlement, or in the guarded placement transaction if rejection depends on placement. Preserve grouping, cuts, links, reviewed flags, cursor, and watermark. Do not pause unrelated work or let stale attempts stamp superseding work. A material change to the selected inputs can trigger reevaluation through existing wakes. An append outside a bounded window is not material if the selection and validation basis stay the same; do not skip the failed window to reach later messages.

After a settled, attributable invalid Team reply, an explicit committed owner route change may send an unchanged pending window through normal API-key admission at its prior cap and repair policy. This is not automatic fallback. Returning to Team with the same pending input does not erase its Team stop. An ambiguous or possibly sent input stays held across routes, even after an explicit route change.

#### Usage and soft estimates

Reuse the usage ledger and projections. Distinguish a reservation, a confirmed Accomplice handoff, and an indeterminate handoff. Do not count a definite pre-send attempt as a submission or turn an unknown crash boundary into an exact count. Record valid reported input, output, and cache counters without double-counting cumulative and per-event values or reported thinking. Show attributable continuation observations separately from submission counts and label them as observations, not total provider requests. Missing continuation evidence is unknown. Record safe recipe attribution, effective cap, and outcome; never log prompts, raw replies, credentials, or private input fingerprints.

When the exact model has a supported list price and the required measurements are present and disjoint, show a **list-price estimate for reported usage**. Do not substitute another model's rate or price missing counters as zero. An estimate, allowance attestation, or SDK cost estimate is not actual debit. Keep actual Team billing unknown unless independently reported as actual billing. Preserve existing API-key and local embedding accounting. The estimate does not gate dispatch or implement a cost ceiling; project-wide configurable budgets and spend controls belong to #108.

#### Verification and publication boundaries

Use disposable fixtures and fake provider I/O only. Run through the installed adapter with an injected fixture executable or SDK boundary where practical: verify version selection, environment and option construction, no-prompt session check, same-session handoff, writer admission, terminal parsing, and cleanup. Keep injection limited to test composition. Use a broker-only fake for focused writer races, not as the sole installed-path proof. Test current, absent, expired, and different-binding attestations, including expiry between preparation and handoff, and prove sign-in alone cannot supply permission. Exercise all billing categories, including available allowance with extra usage enabled and no credit use, and verify separate authorization scope and expiry. Cover version and identity mismatch, forbidden auth and tool use, quota, restart, disconnect, revocation, ambiguous dispatch, and no fallback.

Use fake continuation events and requests to prove one handoff can lead to multiple internal requests, including activity after abort, without becoming multiple Accomplice submissions or publishing an uncertain or partial result. Publish a normal summary through the checked adapter. Port the saved split fixtures: verify exactly 16,384 at handoff, publication in the simulated 5,000-token case, and a valid multi-segment partition. Cover all four invalid-result classes, unrelated progress, a failed continuation after checked progress, an unchanged append, material reevaluation, and a deliberate API-key reroute that cannot bypass ambiguity. Compare API-key splits with explicit 4,096 and 8,192 caps and unset caps against main's wire behavior. Preserve pair and cut controls and embedding routes. Verify disposable fresh and upgrade stores using staged migration checks.

**Keep #104 open.** The issue-linked host's `packages/core/src/pr-content.ts` adds `Closes <issue URL>` by default, and `pr-open-handler.ts` uses that content for direct publication and draft promotion. Neutral summary prose or post-publication editing does not prevent that closing link. Keep the issue association for traceability, but require a host-enforced non-closing path. Before any eventual publication, exercise each enabled create, body update, and promotion path with a fake code-host transport. Inspect the actual outgoing body and candidate commit messages for auto-closing references to #104, and verify that unsafe content is rejected before any remote write. A neutral `Refs #104` is acceptable. If the host cannot enforce this, stop before publication, including draft creation and promotion, and keep the verified candidate unpublished. This is a publication gate, not a new Accomplice code task or a prerequisite to writing local implementation after spec approval.

After spec approval and authorized implementation, target an independently reviewed PR with `pnpm verify` and required CI green. Report unrun checks and reasons. Keep merge coordination separate. No shared verification, implementation, live inference, real Slack access, real account changes, service enablement, deployment, rollout, push, PR publication, release, or merge is authorized at this spec gate. ChatGPT Business remains gated. Claude Platform linked billing, Gemini (#105), full-import spend and reliability (#88/#91), routine input narrowing (#111), and configurable spend controls (#108) remain out of scope.

## Task list

*(Planning only. Autocatalyst pauses at `spec.human_review`; publication and merge have separate gates.)*

- [ ] **Story: Restore the candidate without losing current-main safeguards**
  - [ ] **Task: Verify the bundle and reconcile the baseline**
    - **Description**: Verify the bundle and prerequisite, restore the exact preserved candidate in the host-owned workspace, and reconcile overlapping code and migration metadata against approved main.
    - **Acceptance criteria**:
      - [ ] Record the bundle, exact candidate, prerequisite, and main comparison. Leave the canceled occurrence unchanged.
      - [ ] Fresh and upgrade fixtures preserve the first-evidence gate, model freshness, existing routing and credentials, and current CI safeguards without migration collisions.
    - **Dependencies**: None

- [ ] **Story: Run installed Team work on the checked named seat**
  - [ ] **Task: Prepare and validate the installed runtime session**
    - **Description**: Replace the preparation stub with a checked Claude Code and Agent SDK session. Restrict the subprocess, check the prompt-free session, and hand off on that same session.
    - **Acceptance criteria**:
      - [ ] An injected installed-path fixture verifies executable and SDK selection, isolated options, no inherited keys or provider overrides, no tools or connectors, and zero prompts before verification.
      - [ ] A mismatched or unverifiable account, workspace, model, version, or capability prevents handoff. A matching fixture uses the checked session through completion without reopening or falling back.
    - **Dependencies**: Task: Verify the bundle and reconcile the baseline
  - [ ] **Task: Record and validate binding-scoped workspace attestations**
    - **Description**: Extend the candidate's Settings policy action and readiness projection with the accepted sources, binding scope, evidence revision, and writer-computed expiry.
    - **Acceptance criteria**:
      - [ ] A current affirmative attestation for the checked binding passes the policy check. Absent, expired, denied, and different-binding evidence prevent enablement or handoff even when the SDK session is valid. Inspection and restart do not refresh expiry.
      - [ ] Table-driven tests cover every supported combination of allowance, extra usage, and credit-use observations against the category mapping. In particular, available allowance with extra usage enabled and credit use false or unknown displays **Unknown**. Enablement and handoff remain blocked until matching unknown-exposure authorization and explicit enablement are both present; with both and all other guards satisfied, the fake handoff succeeds without recording an actual charge.
      - [ ] Charged and unknown need separate matching authorization. Changing or expiring evidence invalidates stale grants and exposes the recovery action; fixtures exercise expiry between preparation and handoff.
    - **Dependencies**: Task: Verify the bundle and reconcile the baseline
  - [ ] **Task: Bind opt-in and durable admission to the prepared session**
    - **Description**: Fence evidence, authorization, route, and prepared binding through handoff. Settle results under the existing publication guards and preserve possible-send holds.
    - **Acceptance criteria**:
      - [ ] Valid current evidence and explicit enablement publish a background summary through the fake installed path. The possible-send reservation commits before handoff.
      - [ ] Binding or permission races prevent stale send or publication. Restart, quota, disconnect, revocation, and ambiguity preserve holds without fallback or replay.
    - **Dependencies**: Task: Prepare and validate the installed runtime session; Task: Record and validate binding-scoped workspace attestations

- [ ] **Story: Fix regular Team split scans without changing API-key jobs**
  - [ ] **Task: Carry the Team-only split cap to execution**
    - **Description**: Identify regular scans separately from cut rechecks and apply the recipe cap in compatibility checks and installed handoff.
    - **Acceptance criteria**:
      - [ ] A regular Team split sends exactly 16,384 with identical window selection. The 5,000-token fixture and a valid multi-segment reply publish under current guards.
      - [ ] Team pair and cut limits are unchanged. Explicit 4,096 and 8,192 API-key caps and unset profiles match main at the wire boundary, without profile rewrites or new API-key holds.
    - **Dependencies**: Task: Bind opt-in and durable admission to the prepared session
  - [ ] **Task: Stop invalid Team windows without repair or lost progress**
    - **Description**: Port the saved failure tests and reuse scoped holds and writer guards to stop unchanged Team inputs while preserving unrelated work.
    - **Acceptance criteria**:
      - [ ] Truncated, malformed, schema-invalid, and semantic-invalid replies cause one Team submission, no repair, and no grouping or progress change, including in a failed continuation. An unrelated summary still publishes.
      - [ ] Restart, a Team profile change, or an unchanged append does not resubmit. A material edit allows fresh gated work. An explicit API-key reroute after known invalid output uses its prior cap, and no reroute bypasses ambiguity.
    - **Dependencies**: Task: Carry the Team-only split cap to execution

- [ ] **Story: Report usage and document the Team-only policy**
  - [ ] **Task: Separate handoffs, continuation, token reports, and estimates**
    - **Description**: Reuse usage and rate logic to expose the distinct signals without inferring provider counts or actual debit.
    - **Acceptance criteria**:
      - [ ] One handoff with multiple fake provider requests reports one submission. Observed continuation is separate, abort is not evidence of no further activity, and missing observations are not replaced with zero.
      - [ ] Complete measured usage for a known exact rate yields a labeled soft estimate. Missing rates or measurements leave it unknown; it never becomes a Team charge. Existing metered and local accounting stay unchanged.
    - **Dependencies**: Task: Bind opt-in and durable admission to the prepared session
  - [ ] **Task: Record the approved Team submission contract**
    - **Description**: Draft the companion ADR alongside ADR-006 for human review and index the approved decision.
    - **Acceptance criteria**:
      - [ ] The ADR cites the 00:34:15 UTC scope decision by feedback and human message ID, names the Team-only boundary, and states submission caps, ambiguous-send and publication fences, no upstream-request or dollar ceiling, and unknown actual debit.
      - [ ] It does not relax any other provider's controls or authorize installed rollout or live qualification.
    - **Dependencies**: Task: Bind opt-in and durable admission to the prepared session

- [ ] **Story: Prepare a reviewed and green PR without closing #104**
  - [ ] **Task: Record installed-path verification and review evidence**
    - **Description**: After approval, run normal checks and independent review with disposable data and fakes. Verify the host's non-closing publication guard before any remote publication effect.
    - **Acceptance criteria**:
      - [ ] Record `pnpm verify`, required CI, and independent review results; report any unrun checks and why. Evidence includes the installed adapter with an injected runtime boundary, not only a broker fake.
      - [ ] Fake code-host checks inspect actual outgoing bodies on every enabled create, update, and promotion path and check candidate commit messages. No #104 closing reference can be sent. If the host cannot enforce the guard, stop before any remote publication and keep the candidate unpublished.
      - [ ] PR evidence distinguishes delivered Team behavior from gated ChatGPT Business, records unknown debit and continuation limits, and leaves #104 open. No live probe, account change, deployment, or rollout occurs; merge awaits separate coordination.
    - **Dependencies**: Task: Stop invalid Team windows without repair or lost progress; Task: Separate handoffs, continuation, token reports, and estimates; Task: Record the approved Team submission contract
