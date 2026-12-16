---
created: 2026-12-16
last_updated: 2026-12-16
status: complete
issue: 123
specced_by: autocatalyst
---
# Enhancement: Distinguish Claude Team runtime rejections

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md) owns task routing and usage. [Installed Claude Team and split scans](enhancement-claude-team-split-scan-pr.md) adds the checked Team session, submission accounting, and holds. This enhancement starts at merged #125 (`1bf9300`) and changes only #123 runtime diagnostics. The [#122 preflight fix](enhancement-claude-team-sign-in-detection.md) is unchanged.

## What

When the installed Claude Team adapter returns `identity-or-billing` from one of seven runtime checks, the operator can see which check rejected the event in the existing private service log. The entry reports a fixed reason code, a coarse stage, whether the adapter observed prompt handoff, and how many stream starts it observed. The same outcome and hold apply whether or not the entry is available.

## Why

A synthetic summary passed preflight but was held after the adapter returned `identity-or-billing`. That outcome did not identify which check fired or establish upstream receipt or debit. Naming the check lets the operator investigate without repeating a submission that may already have been consumed.

## User stories

- The operator can distinguish the seven runtime checks without replaying the input.
- The operator can distinguish an observed handoff, no observed handoff, and an unknown handoff without treating any of them as a provider receipt.
- The account owner can rely on the same hold and publication rules even when diagnostics are missing or the log cannot be written.

## Design changes

*(Not applicable — this is a service-only change.)* No change to Settings, Usage, statuses, recovery actions, or any other user-facing surface. The private log entry names the rejecting check, not its root cause. In particular, an assistant error code does not establish a billing failure or authorize a retry.

## Technical changes

### Affected files

- `apps/service/src/claude-inspect.ts` — attach diagnostics at the seven existing returns, track observed starts separately from accepted starts, and project the rejection reply at private worker egress.
- `apps/service/src/claude-runtime.ts` — let the parent-side `ClaudeHandoff` accept an optional diagnostic appender, validate optional submit metadata, and keep it out of the broker outcome.
- `apps/service/src/claude-diagnostics.ts` — define the closed record contract, projection, and best-effort appender for the existing private log.
- `apps/service/src/boot.ts` — give the `ClaudeHandoff` instances for both the installed and injected runtime paths the same boot-owned log appender.
- `apps/service/src/claude-inspect.test.ts`, `claude-runtime.test.ts`, and test-only private worker fixtures — cover invented events, private IPC, malformed metadata, and appender failures.
- `apps/service/src/ai-process.int.test.ts` and `ai-process.test-support.mjs` — cover the emitted adapter, broker, database writer, and a disposable file using the production appender. Add `claude-diagnostics-boot.int.test.ts` and an adjacent test-only launcher to cover the real `boot()` wiring separately.
- `context-agent/wiki/ai.md`, `context-agent/wiki/code-map.md`, and `context-agent/decisions/` — record the path, constraints, and narrow technical decision alongside authorized implementation.

### Changes

#### Scope and invariants

Keep the [provider routing contract](../adrs/adr-006-ai-provider-configuration.md) and the owner-approved submission limits recorded in [ADR-016](../adrs/adr-016-claude-team-submission-admission.md). Keep all current guard predicates and their order, including preflight, same-session and exact-model checks, launch isolation, identity, permission, billing evidence, route and exposure authorization, reservation and generation fences, and publication checks. Do not change the public API, client, schema, usage ledger, dependencies, or any other provider route. No new service, endpoint, runtime file or other persisted artifact, log stream, metrics, alerts, or log shipping. The only wire change is optional metadata on the existing service-private submit reply.

#### Reason codes and stages

Use this closed mapping. It names the first existing rejection branch taken by `terminal()`, not every defect in the event. Do not run later checks to fill in an entry.

| Existing rejection | `reasonCode` | `stage` |
| --- | --- | --- |
| Nonempty event session ID differs from the established session ID | `session-changed` | `session` |
| Initialization fails the current validation or repeats with the same session | `invalid-init` | `init` |
| `message_start` in a checked stream fails the exact-model message check | `invalid-stream-model` | `stream` |
| `content_block_start` in a checked stream fails block parsing or the block-type allowlist | `invalid-content-block` | `stream` |
| The assistant error matches the existing four-value rejection check | `assistant-error` | `assistant` |
| The assistant message without an error fails the existing model/content check | `invalid-assistant-payload` | `assistant` |
| An otherwise eligible terminal result fails the existing `modelUsage` entry check | `invalid-terminal-model-usage` | `result` |

A repeated init with a changed session still takes `session-changed`. A malformed result that fails the earlier success schema remains `ambiguous`, not `invalid-terminal-model-usage`. Quota, unrelated ambiguity, timeout, cancellation, lost worker reply, preflight/pre-send failure, and attributable completion (including refusal or truncation) do not get a #123 entry.

#### Record and observation semantics

The diagnostic has four fields: `reasonCode`, `stage`, `handoffObserved` (`true`, `false`, or `null`), and `observedStreamStarts` (a nonnegative safe integer or `null`). An explicit `null` means unknown; never replace it with `false` or `0`. Missing or invalid metadata does not produce an entry.

- **Handoff:** Snapshot the existing prompt-yield marker once at rejection and use that value for both the reply's `handedOff` and the diagnostic. `false` means the adapter had not observed prompt yield at that point. `true` means it observed its own prompt yield, not that the upstream system received, processed, or charged for the prompt. A lost reply retains the existing indeterminate accounting where applicable, without a #123 entry.
- **Observed starts:** Start a diagnostic-only counter at zero for each `terminal()` run. After the existing outer event parse succeeds, count each `stream_event` whose nested event has a literal `message_start` discriminator. Observe that discriminator before the existing session/model checks. Count a recognizable start even if its session or model is rejected or its message body is absent. Do not count an event after the first terminal return, with a failed outer parse, or without a recognizable start discriminator. Count frames, not distinct requests or sessions. If incrementing would exceed `Number.MAX_SAFE_INTEGER`, set the count to `null` for the rest of the run. A missing or nonmatching discriminator adds nothing; it does not turn the count into `null`. Keep the observation separate from the classifier so it cannot change the rejection branch or outcome.
- **Accepted starts:** Keep `streams`, its increment site, and `lastStop` handling unchanged. The quota zero-start check, terminal success, and continuation accounting still use the existing accepted-start count. Never derive continuation, tokens, consumption, upstream receipt, or debit from the diagnostic count.

#### Private reply, parent projection, and log wiring

1. At the SDK boundary, construct diagnostics only from the fixed branch constant and the two adapter-owned observations. Do not spread, stringify, or forward SDK events into the diagnostic. At private worker egress, explicitly construct the rejection reply with the existing `kind` and `handedOff` and the optional four-field diagnostic. Send it in the same reply, not a second IPC message. Keep preparation, other completions, deadlines, and child launch and cleanup unchanged.
2. Use `ClaudeHandoff` as the common parent-side boundary for both the installed worker reply and an injected checked runtime. After the existing submit resolves and outside the handoff lock, consider metadata only on `identity-or-billing`. Validate the exact four-field object and allowed code/stage pair. Reject extra or missing keys, unsupported values, coercible strings, negative, fractional or unsafe counts, and handoff metadata inconsistent with the original reply. If the original handoff is known, require the same literal boolean; if it is unknown, require explicit `null`. Project a fresh record with only the four validated fields. The appender receives that record, not the completion. Do not forward diagnostic metadata to `CallResult`, the database writer, usage, or public projections. Invalid or missing metadata drops only the diagnostic; do not change handling of the original completion or transport failure.
3. Give `ClaudeHandoff` an optional constructor argument for the diagnostic appender. In `boot()`, after opening the existing private `service.log`, create the appender with a getter for the boot-owned open descriptor. Select the runtime with the current precedence (`injected.claudeRuntime`, otherwise the installed runtime when not in memory mode, otherwise no Team runtime), then construct `new ClaudeHandoff(appendDiagnostic)` for whichever runtime is selected. An injected runtime receives no descriptor and needs no new boot dependency or test-only production branch. Keep the descriptor available only until shutdown reaches log closure: clear the live reference before closing it so a queued append cannot write through a stale descriptor.
4. Schedule at most one best-effort append per accepted record after determining the existing outcome. Do not await the append or run it under the handoff lock or in database settlement. The appender checks the live descriptor at append time, explicitly projects the four fields again at serialization, and writes one JSON line with the fixed `event` marker `claude-team-runtime-rejection`. Use only the already-open owner-private `service.log` (`~/Library/Logs/Accomplice/service.log` when installed); do not reopen it, add logger metadata, or route this entry through the generic stderr fallback. If the appender or descriptor is absent, shutdown invalidates the descriptor, or the write fails, drop the entry. Contain exceptions and any sink rejection without retrying, logging the error, or routing to another destination. Keep ordinary startup and logging behavior unchanged.

No raw event, payload, arbitrary provider key or value, session or request identifier, model string, account detail, credential, prompt, output, or exception text may enter this entry or any new logging path. Diagnostic validation does not replace event validation. Do not widen the environment, SDK logging, or process streams for diagnosis.

#### Preserve outcomes and holds

Only the original completion and handoff marker drive the broker outcome, database writer, and usage. An `identity-or-billing` result retains the existing ambiguous pause and recheck behavior, held reservation, consumed-or-possibly-consumed input budget, indeterminate usage outcome, unknown tokens, continuation and cost, and existing general provider error code. Preserve the recorded handoff distinction (`confirmed`, `not-sent`, or `indeterminate`): even `not-sent` on this classification does not turn the outcome into `pre-send` or release the hold. Do not publish rejected content, replace the last permitted result, clear a hold, or allow fallback or automatic replay. Quota retains its distinct settlement and non-consumption treatment. Successful results still publish only through the current guards, with unchanged usage and continuation accounting and unknown actual Team debit.

#### Alternatives and review risks

Putting branch codes into the usage ledger would create a persisted contract and risk mixing diagnostics with recovery policy. Logging from the private worker would require opening or forwarding another stream and widen the logging boundary. Approve only the existing private reply and boot-owned `service.log` path. No material architecture change is expected; if implementation needs a new IPC channel, API, persisted artifact, log destination, or runtime access, stop and return the proposal for review before proceeding.

#### Verification after separate approval

Use invented SDK events, fake transports, and disposable directories and databases. Use a fixture-only child to exercise real IPC with the production worker reply projection and parent-side handling. In `ai-process.int.test.ts`, drive all seven branches through the emitted adapter, broker, and database writer to a disposable file opened with `openPrivateLog` and written by the production diagnostic appender. Verify the exact JSON entry, both handoff values where reachable, first and later rejected starts, and a changed-session start. This fixture constructs the broker directly and does not prove `boot()` wiring.

In `claude-diagnostics-boot.int.test.ts`, launch emitted `boot('development')` in an isolated test process with a disposable account home and data directory, the existing in-memory secret stores with an invented access secret, rejecting fake provider transports, and a checked runtime supplied through `BootDependencies.claudeRuntime`. Use existing fixture hooks and the loopback service to configure and trigger one invented eligible summary that reaches a rejection after handoff. Assert the database hold and exact JSON entry in the `service.log` opened by `boot()` in the fixture data directory. Do not install a test appender in this fixture: omitting the appender argument in `boot()` must fail the destination assertion. This is a disposable test process, not an installed-service restart.

Scan the complete captured log and diagnostic outputs for distinct sensitive-looking sentinels and arbitrary provider field names. Compare outcomes and database state with valid, absent, invalid, and failing-sink diagnostics. Include a zero-accepted-start quota result, unrelated ambiguity with unknown handoff where reachable, and a successful summary with multiple accepted starts. Advancing the fixture scheduler for unchanged held input must not make another submission or fallback call. No live inference, real credentials or app data, original-submission replay, real account or service changes, installed service restart, or deployment.

**Authoring verification:** Read-only inspection confirmed `HEAD` is `1bf9300`; `git diff --check` reported no issues in the unchanged checkout. No tests or builds ran. `pnpm verify` was not run: `static-unit`, `browser`, `integration`, `native-mac`, and `packaging` are unrun at this spec-only gate. Mac tests and builds require separate approval after the spec. Selected host packaging has its own verifier safety blocker; do not bypass it. After implementation and verification authorization, run the focused tests and `pnpm verify` where authorized and offline-capable. Record each group's result or exact blocker; skips and blockers are not passes.

## Task list

*(Planning only. Autocatalyst pauses at `spec.human_review`; this list does not authorize implementation or verification.)*

- [ ] **Story: Identify the check that rejected a Claude Team runtime event**
  - [ ] **Task: Project the seven adapter rejection records**
    - **Description**: Add the fixed code/stage mapping and diagnostic-only counter at the existing rejection sites. Keep the classifier, accepted-start counter, and handoff accounting unchanged.
    - **Acceptance criteria**:
      - [ ] Invented events hit all seven branches with distinct codes and the specified stages; overlapping predicates take the same first branch as before.
      - [ ] Controlled prompt yield proves both handoff snapshots where reachable. Count the first rejected start, a rejected start after an accepted start, and a recognizable start on the wrong session. No observed starts records zero. Verify the overflow rule by testing an increment at the safe-integer limit without generating a long stream.
      - [ ] Quota, attributable success, and unrelated ambiguity retain their original outcomes and carry no rejection diagnostic.
    - **Dependencies**: None
  - [ ] **Task: Validate private replies and append the local record**
    - **Description**: Carry the projected metadata on the existing private submit reply. Validate it in `ClaudeHandoff`, and pass only the fresh projection to the optional diagnostic appender.
    - **Acceptance criteria**:
      - [ ] A fixture-only private child exercises the real submit reply transport and production projections. The accepted record writes one exact JSON line to a disposable private log through the production appender.
      - [ ] Missing, malformed, extra-field, mismatched code/stage, contradictory handoff, and out-of-range metadata produce no entry and leave the original outcome unchanged. Inject explicit `null` values at the parent boundary and verify they are preserved in the log. Prepare, non-target, lost, and expired replies produce no entries.
      - [ ] Missing or failing appender and an invalidated descriptor cannot change the outcome, emit exception text, or write to a secondary destination. No raw data or arbitrary provider fields enter the diagnostic.
    - **Dependencies**: Task: Project the seven adapter rejection records

- [ ] **Story: Verify the real destination and preserve held submissions**
  - [ ] **Task: Wire and test the boot-owned destination**
    - **Description**: Construct the shared `ClaudeHandoff` with the private log appender after opening `service.log`. Add the separate emitted `boot()` test with an injected checked runtime and disposable settings.
    - **Acceptance criteria**:
      - [ ] The installed and injected runtime selections use the same parent-side wiring; no runtime is enabled by default in memory mode. The appender stops using the descriptor before it closes.
      - [ ] The fixture boots with in-memory secrets and fake transports, admits one invented summary, and reads the exact rejection entry from the log opened by `boot()`. Removing the `boot()` appender argument fails the log assertion. No test-provided appender or live runtime can satisfy the test.
    - **Dependencies**: Task: Validate private replies and append the local record
  - [ ] **Task: Verify emitted destination and database outcomes**
    - **Description**: Extend the directly composed emitted-service fixture with invented event cases. Read the production-format disposable log, the database writer's settlement state, and the resulting publication state.
    - **Acceptance criteria**:
      - [ ] Each rejection logs the expected four fields and fixed marker once. Full captured diagnostic output, service log, and stdout/stderr contain no injected sensitive sentinel or arbitrary provider field name. Include sentinels in events, account/model fields, prompts/outputs, and failing appender exceptions without echoing them in test failures.
      - [ ] Valid, absent, invalid, and failing-sink diagnostics leave the same hold, pause and recheck, reservation budget, indeterminate outcome, unknown usage/debit, and recorded handoff. Rejected content never publishes or replaces the last permitted result. Scheduling unchanged held input causes no new submission or fallback.
      - [ ] Quota still settles with the existing non-consumption treatment; unrelated ambiguity still holds; a valid summary publishes with the expected token and continuation accounting. None emits a #123 entry.
    - **Dependencies**: Task: Validate private replies and append the local record
  - [ ] **Task: Document the boundary and report verification**
    - **Description**: Record the safe path and assumptions in the agent wiki, code map, and decision record, then report authorized verification by group.
    - **Acceptance criteria**:
      - [ ] Agent docs identify the allowlist, boot-owned destination, handoff and counter semantics, and why diagnostics cannot alter settlement or replay eligibility.
      - [ ] Record focused test results and `pnpm verify` results or blockers by group. Do not call an unrun group passed. No live or installed-service operations, real credential access, replay, deployment, or unapproved Mac tests or builds occur.
    - **Dependencies**: Task: Wire and test the boot-owned destination; Task: Verify emitted destination and database outcomes
