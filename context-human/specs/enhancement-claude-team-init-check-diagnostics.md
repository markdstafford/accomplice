---
created: 2026-12-16
last_updated: 2026-12-16
status: approved
issue: 134
specced_by: autocatalyst
---
# Enhancement: Identify failed Claude Team initialization checks

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md) owns task routing and usage. This enhancement extends only the private `invalid-init` diagnostic added by [#123: Distinguish Claude Team runtime rejections](enhancement-claude-team-runtime-rejection-diagnostics.md). It does not change the checked Claude Team session or admission rules.

## What

When a Claude Team session is rejected as `invalid-init`, the existing private service log identifies which initialization checks failed using a short list of fixed codes. The entry still reports `invalid-init`, its stage, whether the adapter observed prompt handoff, and the number of observed stream starts. No runtime values appear in the new detail, and no other rejection entry changes shape.

## Why

A synthetic summary on `d8182ce` produced `invalid-init` after observed handoff, with zero observed stream starts and a held reservation. The entry did not identify the failed check, and it did not establish the actual cost. Naming the check lets an operator investigate a future occurrence without repeating a potentially consumed submission or inspecting its raw event. This change cannot recover detail from an existing log line.

## User stories

- An operator can distinguish a failed field check from a repeated initialization using the existing private log.
- An operator can see multiple failed checks on one initialization without reading runtime values or submitting the input again.
- An account owner can rely on the same hold and publication rules whether the diagnostic arrives, is discarded, or cannot be written.

## Design changes

Not applicable — this is a service-only change. No changes to Settings, Usage, public statuses, or recovery actions. A check code describes what the adapter rejected, not the root cause. Observed prompt handoff is not upstream receipt, and zero observed stream starts does not establish zero consumption or cost.

## Technical changes

### Affected files

- `apps/service/src/claude-inspect.ts` — derive codes from the existing initialization parse at the existing rejection branch; project the detail at private worker egress without putting completion delivery at risk.
- `apps/service/src/claude-diagnostics.ts` — define the closed vocabulary, validate the reason-specific record, and project the safe list for private logging. Keep the existing `ClaudeHandoff` validation and append wiring in `claude-runtime.ts` and `boot.ts`.
- `apps/service/src/claude-inspect.test.ts`, `claude-runtime.test.ts`, and `claude-private-worker.test-support.mjs` — cover the check mapping, unchanged classification, and private reply delivery when worker-side diagnostic projection succeeds, rejects the detail, or throws.
- `apps/service/src/claude-events.test-support.mjs`, `ai-process.test-support.mjs`, and `ai-process.int.test.ts` — extend the emitted-service fixtures for post-handoff rejection, valid initialization, exact log output, and settlement with and without diagnostic delivery.
- `context-agent/wiki/ai.md`, `context-agent/wiki/code-map.md`, and `context-agent/decisions/claude-runtime-rejection-diagnostics.md` — record the reason-specific contract and its limits alongside the separately approved implementation.

### Changes

#### Classification and code mapping

Keep the existing outer event parse, changed-session guard, initialization parse, and rejection condition in their current order. Derive detail only after the existing condition selects `invalid-init`. Read issue paths from that same initialization parse result; do not parse again, add a second set of predicates, or inspect the raw event to explain a failure. Match only exact single-field paths from the table. Emit the corresponding literal code, never the path itself or an issue object.

| Code, in output order | Existing check or condition |
| --- | --- |
| `session-id` | The init parse fails the nonempty `session_id` check. |
| `claude-code-version` | `claude_code_version` does not match the pinned version. |
| `model` | `model` does not match the exact candidate. |
| `api-key-source` | `apiKeySource` is not one of the accepted literals, `none` and `oauth`. |
| `tools` | `tools` fails the required empty-array check. |
| `mcp-servers` | `mcp_servers` fails the required empty-array check. |
| `plugins` | `plugins` fails the optional empty-array check. |
| `skills` | `skills` fails the optional empty-array check. |
| `duplicate-init` | A session is already established when this event reaches the init rejection branch. |
| `unknown-init-check` | The init parse failed but reported no issues, an issue has no exact mapped path, or diagnostic mapping of the failure could not be completed. |

Collect each code once and emit the list in table order, independent of validator issue order. A repeated init with invalid fields includes both the mapped field codes and `duplicate-init` if it reaches this branch. An unmapped issue contributes `unknown-init-check` without replacing checks that were identified. If diagnostic extraction fails, contain it within the diagnostic path: use the fixed fallback when possible, retaining any known duplicate, or omit the diagnostic if it cannot be built safely. Do not let it change the completion.

An already-established session followed by a different nonempty session ID still returns `session-changed`, even if that event would fail the init parse. It carries no init detail. An event that fails the outer parse, such as one with a non-string `session_id`, remains `ambiguous`; a missing or empty `session_id` can pass the outer parse and fail the init check. Valid initialization still accepts `none` and `oauth`, and still accepts `plugins` and `skills` absent or empty. Do not change accepted values, optionality, runtime pins, launch configuration, or the classification of any other event.

#### Private reply and log contract

Use the existing private submit reply and `ClaudeHandoff` appender. Add `initCheckCodes` only to `reasonCode: 'invalid-init'`, with `stage: 'init'`. For that reason require a dense array of 1–10 unique literal codes in table order. Keep the four existing fields and their meanings. For every other reason, the record remains exactly the original four fields. For example, a synthetic model-only rejection after prompt yield and before any start writes this single JSON line:

```json
{"event":"claude-team-runtime-rejection","reasonCode":"invalid-init","stage":"init","handoffObserved":true,"observedStreamStarts":0,"initCheckCodes":["model"]}
```

In `serveClaudeWorker`, build the rejection reply with the original `kind` and `handedOff` before reading the optional diagnostic. Isolate reading, validating, and projecting the diagnostic from sending the completion. Attach the field only if projection succeeds; only a fresh list of fixed literals may cross as init detail. If the diagnostic is missing, validation rejects it, or reading or projecting it throws, omit only `diagnostic` and send `{kind, handedOff}` unchanged in the same submit reply. Do not disconnect the worker, swallow the reply, change the handoff marker, or log the exception because of a diagnostic failure. Send once, outside that diagnostic-only error handler. Genuine submit and IPC failures retain their existing handling.

At the common parent boundary, apply the existing exact-key, reason/stage, handoff consistency, and count checks, with the fifth key required only for `invalid-init`. Reject missing or extra keys, the new key on any other reason, and lists with the wrong type, wrong length, unknown or non-string elements, holes, extra own properties, duplicates, or noncanonical order. Validate unknown metadata at runtime, not just with a TypeScript type. Check the bound before reading elements and copy validated literals to a fresh array. Do not repair malformed incoming metadata into a loggable record or turn it into `unknown-init-check`; that code is for an already-classified init failure at the adapter. An old-shape `invalid-init` reply without detail loses only its diagnostic, not its rejection or hold. No mixed-version compatibility work is in scope.

At serialization, explicitly project the fixed fields and a fresh checked list; do not serialize a caller-owned array or object. Never forward raw values, identifiers, paths, issue messages or errors, arbitrary keys, payloads, prompts, output, or exception text. A well-formed private record can name only allowed checks; validation does not independently prove that the checks ran. The existing boot-owned `service.log` remains the only destination. Keep the current best-effort append outside the handoff lock and settlement; a missing descriptor, invalid diagnostic, or failed sink cannot trigger a retry, a secondary log, or a different result. No new channel, file, metric, public API, or database field.

#### Settlement and scope

Only the original completion and handoff marker drive accounting. Preserve the `identity-or-billing` outcome, pause and recheck behavior, held reservation and input budget, recorded handoff, unknown usage and cost, and existing provider error code. Continue counting observed starts separately from accepted starts. Do not retry or fall back on unchanged held input, publish rejected output, or replace the last permitted result. Keep the existing constraints in [ADR-006](../adrs/adr-006-ai-provider-configuration.md) and [ADR-016](../adrs/adr-016-claude-team-submission-admission.md). Live qualification, compatibility fixes, and any change to billing, admission, recovery, or publication are out of scope.

#### Alternatives and risks

Logging validator errors would expose runtime detail and tie the record to validator internals. Rechecking raw fields for diagnosis could drift from the real validation. Mapping only the existing parse's issue paths avoids both; synthetic tests for all eight checks, changed-session precedence, and unmappable paths guard against silent drift. Tests at worker egress, the parent validator, and the log sink guard against leaking untrusted detail. Exercise a throwing diagnostic in the worker because the worker's existing outer catch would otherwise disconnect and make the rejection look like a lost reply. If the change needs a new destination or a different rejection decision, return to review rather than expanding scope.

#### Verification after approval

Use only invented events, fake transports, and disposable directories and databases. Exercise actual private IPC with a fixture child running `serveClaudeWorker`. Compare a valid post-handoff rejection with the same rejection from fixture seats whose diagnostic is malformed or throws during access or projection. The parent must receive exactly the bare rejection with `handedOff: true` on the failure paths, not the lost-reply outcome. Check the unchanged parent outcome and no log entry. Verify settlement for that bare reply in the emitted-service fixture, which exercises the database writer and production appender.

In the emitted test, yield the prompt before a rejected init, emit no stream starts, and compare the same rejection with accepted, absent, malformed, and failing-sink diagnostics. Assert the exact successful append and the unchanged settlement, hold, pause, publication, and no-retry behavior. Include a valid `none` init with empty skills and plugins followed by a successful result and no rejection entry. Retain the existing pre-handoff case and other-reason regressions. Use distinct sensitive-looking sentinels, including in the throwing worker diagnostic, and assert they are absent from captured replies, log lines, and stdout/stderr without echoing them on failure. No live adapter or billing calls, credentials, populated profile, installed-service operations, or Slack access.

Authoring was read-only. The checkout matched `d8182ce`, and `git diff --check` reported no issues in the unchanged checkout. No builds or tests ran. `pnpm verify` groups (`static-unit`, `browser`, `integration`, `native-mac`, and `packaging`) are unrun at this review gate. After approval, run the focused fixtures and `pnpm verify` where authorized and offline-capable. Report each group's result or exact blocker, including the existing selected-host packaging safety gate; do not bypass it or count skips as passes.

## Task list

Planning only. Autocatalyst pauses at `spec.human_review`; this list does not authorize implementation.

- [ ] **Story: Identify failed initialization checks without exposing runtime data**
  - [ ] **Task: Derive fixed codes at the existing init rejection**
    - **Description**: Map issue paths from the existing init parse and record the existing duplicate condition without changing validation, guard order, or observations.
    - **Acceptance criteria**:
      - [ ] Each of the eight field checks produces exactly its mapped code. Mixed, repeated, and permuted issues produce a deduplicated list in table order; unmapped or empty failure details produce the fixed fallback without forwarding issue data.
      - [ ] Valid same-session duplicate init produces only `duplicate-init`; invalid same-session duplicate init also lists its failed fields. Changed-session init wins with the original four fields. Non-string session IDs rejected by the outer parse remain `ambiguous` with no diagnostic.
      - [ ] Valid current-shape init with `none` and empty `skills` and `plugins` passes. Existing `oauth` and omitted optional arrays still pass. No new validation runs to derive the detail.
    - **Dependencies**: None
  - [ ] **Task: Validate and project the list across the private boundary**
    - **Description**: Extend the service-private diagnostic contract, worker projection, parent validation, and final serialization for `invalid-init`. Keep diagnostic errors separate from completion delivery.
    - **Acceptance criteria**:
      - [ ] A fixture child exercises production projection and actual IPC with a valid list. The parent appends exactly the projected record once; other reasons keep the four-field shape.
      - [ ] A fixture child returns the same post-handoff `identity-or-billing` rejection with a malformed diagnostic and with a diagnostic that throws when accessed or projected. In both cases the parent receives exactly `{kind: 'identity-or-billing', handedOff: true}` without `diagnostic`, returns the same failure with confirmed handoff as the valid case, and appends nothing. A disconnect in place of delivering the reply fails the test.
      - [ ] Forged private replies and injected metadata with missing detail, invalid shapes, unknown strings, objects, holes, extra keys, duplicates, wrong order, or oversized lists cannot reach the log. Detail attached to a non-init reason is rejected. The original completion is unchanged.
      - [ ] The log serializes a fresh list of verified literals only. Sentinel values, keys, and exception text do not appear in the captured worker reply, log, or stdout/stderr. A failed sink does not fall back to another destination.
    - **Dependencies**: Task: Derive fixed codes at the existing init rejection

- [ ] **Story: Preserve held submissions and verify the private output offline**
  - [ ] **Task: Verify emitted diagnostics and settlement**
    - **Description**: Extend the existing emitted-service summary fixture, using the production appender and disposable log, to reproduce the reported observation shape without accessing a real runtime or account.
    - **Acceptance criteria**:
      - [ ] The model-only post-handoff fixture produces exactly the JSON line specified above, including literal `true` and `0`. The existing pre-handoff case retains `false`, and unrelated reasons retain their exact output or absence of output.
      - [ ] Settle the post-handoff bare reply that the IPC fixture verifies on worker projection failure. It produces no log entry and keeps the same confirmed handoff and held reservation as the reply with a valid diagnostic. Also verify malformed metadata at the parent boundary and a failing sink. Across these cases the input budget remains consumed or possibly consumed, usage stays indeterminate, tokens and cost stay unknown, and recheck preserves the pause. Advancing the fixture scheduler does not retry or fall back. Rejected output cannot publish or replace a prior permitted result.
      - [ ] A valid synthetic `none` init with empty skills and plugins completes and publishes normally without a rejection entry. Captured outputs contain none of the supplied sentinels.
    - **Dependencies**: Task: Validate and project the list across the private boundary
  - [ ] **Task: Record the diagnostic contract and verification**
    - **Description**: Update the agent AI notes, code map, and existing decision record with the reason-specific list, its fallback, and the unchanged boundary between diagnostics and settlement.
    - **Acceptance criteria**:
      - [ ] Agent notes identify the code source, ordering, private path, delivery of the original completion when projection fails, and limits of handoff and start observations without storing runtime data.
      - [ ] Record focused test results and `pnpm verify` results or blockers by group. No unrun check is reported as passed, and no live service, credential, billing, populated profile, or Slack access occurs.
    - **Dependencies**: Task: Verify emitted diagnostics and settlement
