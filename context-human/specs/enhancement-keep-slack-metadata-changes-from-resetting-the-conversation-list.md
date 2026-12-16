---
created: 2026-12-16
last_updated: 2026-12-16
status: complete
issue: 124
specced_by: autocatalyst
---
# Enhancement: Keep Slack metadata changes from resetting the conversation list

## Parent feature

[Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md) accepts events durably, checks access after an interruption, and recovers the history Slack can provide. This enhancement preserves those guarantees and the selection and withdrawal behavior of [Live views, preview, and list actions](feature-live-views.md).

## What

When Slack changes only a message's locale and Accomplice can verify that no stored message content needs to change, the conversation list stays open at the reader's current position. This includes ordinary Slack callbacks that omit files, reactions, and reply count from both message copies when the committed original supports the same conclusion. A change awaiting access does not restart the check underway. If a change could affect stored content and cannot be ordered, Accomplice uses existing recovery instead of applying it as an edit. Lost access immediately removes affected material.

## Why

A false interruption can make the reader lose their place even when the same rows come back. The offline decoder probe in #124 reproduced a gap both for an unchanged-text locale update without `edited` and for an unordered text change. The trial measurements associate rejected stream batches with access resets but do not identify the live Slack subtype. The full synthetic service reproduction remains to be run.

## User stories

- Priya can keep reading the selected conversation at the same scroll position when Slack sends or redelivers an ordinary, verified locale update.
- Enzo can see real edits without a list reset and can trust that late callbacks do not replace newer text or restore a deleted message.
- Curtis can trust that lost access removes affected rows, previews, and derived values, even if he reconnects or reloads.

## Design changes

*(Added by design specs stage — delta on the parent feature.)*

```mermaid
flowchart TD
    A[Open All, select a row, and scroll] --> B{What can Accomplice establish?}
    B -->|Verified locale-only update| C[Keep the list and preview at the same position]
    B -->|Ordinary post or valid edit| D[Apply the normal live update]
    B -->|Locale candidate awaiting access| H[Continue the access check without restarting it]
    B -->|Genuine coverage gap| E[Withhold unsafe Slack-supported results and check access]
    E --> F[Restore only authorized results through existing recovery]
    B -->|Confirmed access loss| G[Immediately remove affected content and derived values]
```

No new component, copy, or loading state. A verified locale update does not move a row, change unread state, or invalidate the preview. Ordinary posts and edits still use the existing movement and selection rules. Preserve the existing reconnecting and withdrawal behavior: scroll continuity never justifies rendering withheld content. No production Mac UI or replay changes are planned.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `packages/source-slack/src/live/event.ts`, `event.test.ts`, `socket.ts`, and `socket.test.ts` — classify candidates before shared parsing and carry fixed rejection or transport causes.
- `packages/source-slack/src/live/intake.ts` — corroborate paired omissions against committed state, stage candidates under existing access gates, settle them in the writer, and report committed gap starts.
- `packages/source-slack/src/session.ts` and `apps/service/src/sources/live.ts` — reuse local post-commit Slack diagnostics and the existing staged acknowledgement lookup; remove the duplicate coordinator gap-start log.
- `apps/service/src/sources/source-live-recovery.int.test.ts`, `source-live-gap.test-support.ts`, and `sources.test-support.ts` in the same directory — exercise the synthetic wire, emitted writer, access traversal, recovery, and service view boundaries.
- `apps/mac/src/settings/browser.int.test.ts` and its existing browser fixture — prove continuity and withdrawal with synthetic view transport.
- `context-agent/wiki/slack-live-coverage.md` and `context-agent/wiki/code-map.md` — record the proof, pending and receipt behavior, and diagnostic path with the implementation.

### Changes

*(Added by tech specs stage — delta on the parent feature.)*

#### Baseline and scope

The code baseline is `origin/main` at `1bf930007acd04723c532e107887d1886b38bd05`; the current branch adds only the prior spec. On main, `read.ts` rejects `message_changed` without nested `message.edited`. The live decoder reports a gap before the writer records a receipt. Closing and reopening the source access gate can invalidate the view. The Mac correctly withholds rows when the stream is rejected; changing that response would mask genuine access loss.

Keep the manual Socket Mode acknowledgement, SQLite writer, and authorized snapshot and replay boundaries from ADRs [004](../adrs/adr-004-persistence.md), [005](../adrs/adr-005-api-and-live-updates.md), and [008](../adrs/adr-008-slack-integration.md). A **receipt** is the durable record keyed by source and Slack `event_id`. It records that intake settled a delivery, not that its payload changed a message; confirmed access denials already use receipts without applying content. A **gap** is a break in trusted live coverage. In a healthy confirmed place, a verified sparse locale event adds one receipt without a Slack read, content change, gap start, access scan, stream rejection, or replacement snapshot.

Keep #121 and #126 parked. Do not copy or depend on either, add periodic reconciliation or a scheduler, widen history windows, change #61 or any access policy, or add storage schema changes, public API changes, dependencies, or broad telemetry. Keep the shared `slackMessage` parser, backfill, and ordinary revision semantics unchanged. Stop for a human decision before expanding the approved wire profile or guaranteeing recovery outside existing coverage.

#### Classify the raw pair before shared parsing

1. Validate the Socket Mode frame and callback bounds, then use the existing app, workspace, and non-bot user authorization checks. The author and outer team field do not establish authorization. Keep terminal attribution drops distinct from accepted events and malformed in-scope deliveries. Leave ordinary posts, valid timestamped edits, replies, reactions, deletions, and access events on their existing paths. A supplied but malformed edit is not a missing edit.
2. For `message_changed` without nested `edited`, inspect the raw wrapper, `message`, and `previous_message`. Require two ordinary standalone user-message copies, each with explicit `type: message`, the same valid `user`, the same exact original `ts` string, and the same bounded plain `text` string. Compare the raw text, not trimmed or rendered text. Require one genuine locale difference: two different valid bounded values, or addition or removal of one valid value. Identity comes from the authorized source, channel, and exact nested timestamp, not the wrapper's `ts` or `event_ts`. Optional nested channel evidence must agree with the wrapper and be present on both copies or neither.
3. Allow `files`, `reactions`, and `reply_count` to be omitted on both copies. Also allow matching explicit empty arrays for `files` or `reactions`, and matching explicit zero for `reply_count`. Check presence and value for each field independently; a field appearing on only one copy is ambiguous even if its value is empty or zero. Reject nulls, nonempty arrays, nonzero counts, and any parent, latest-reply, inner-subtype, bot/app, AMP relay, or place-activity evidence outside this profile. Use closed, bounded allowlists on the wrapper and both copies. An unknown field is not harmless merely because both copies carry it.
4. Allow Boolean `hidden: true` on the outer `message_changed` wrapper because it marks the change notice, not either message's visibility. Absent or Boolean `false` is also allowed there. On each nested copy, `hidden` must be absent or explicit `false`. On all three objects, `deleted` and `is_deleted` must be absent or explicit `false`. Reject malformed flags, deletion markers, `edited` on either nested copy in this branch, conflicting identities, and other visibility evidence outside the allowlist.
5. Send only a pair passing these checks to the writer as a bounded internal candidate with its event identity, validated callback time, exact place and original timestamp, and evidence for the committed-state check. It carries no message revision. The decoder does not turn omissions into empty arrays or zero counts and never sends the candidate to the ordinary upsert. Other attributable, unorderable changes use conservative recovery as rejected known events. No wrapper or delivery timestamp can stand in for edit evidence.

#### Corroborate omissions against committed state

For a valid attributed delivery, honor an existing receipt before repeating proof. For a new candidate, use the existing binding and connection fences and require a fresh, open source gate and current confirmed place access before allowing the no-content path. Confirmed denial and obsolete binding keep their existing dispositions. In the same writer transaction that settles the candidate, check the following:

| Evidence | Required committed baseline |
| --- | --- |
| Identity and edit state | The exact `messageKey(channel, ts)` resolves under the active source and place to a present, non-missing original. The original timestamp, source time, and author match. There is no known edit or explicit or inferred tombstone. A missing message, stale copy, or contradictory status fails proof. |
| Text and source references | Raw text agrees with the stored original. The ordinary mapping of that text and identity agrees with stored text, permalink, mentions, links, and source-derived references. For the initial plain-text profile there is no structured mention, link, or reference evidence. A differing or unaccounted source field fails proof; later local reference resolution is not Slack content. |
| Files and reactions | The stored attachment names and reactions are empty, and the separately stored reaction state has no live reaction. Removal-order markers are not live reactions and must remain untouched. |
| Thread | The stored message has no parent or known replies. Separately stored thread state has no latest reply, positive count, or unresolved count; a missing thread row or a row explicitly confirming zero replies with no latest reply is consistent. An existing child or contradictory thread evidence fails proof even if the message row looks standalone. |

Paired omission is not a claim that a Slack callback contains a full snapshot. The mapper already distinguishes omission in a full message from omission in a partial envelope. The live proof instead combines the same explicit identity and plain text on both sides, a real locale delta, matching presence for every allowed material field, and a current committed original with no contrary material or thread state. It proves that the allowed callback proposes no change to stored content under that baseline. It does not infer remote deletion, manufacture emptiness, or clear any omitted value. The writer preserves every existing message field, including revision and order evidence. If the committed state cannot corroborate the pair, treat the callback as ambiguous rather than harmless.

#### Stage, settle, and acknowledge

- **Source gate held or place not yet confirmed:** Store the candidate in the existing `slackPendingEvents` payload under the same row and byte caps as ordinary events. Use the current `gapRunId` for gap-held intake and the existing scoped membership path for an unconfirmed place on an open source. A duplicate shares the pending row. Do not restart or advance the scan, retire its job, change its generation, replace its run, close the socket, or count a gap merely because the candidate arrived. Staging writes no receipt, publishes no content, and sends no ack. Overflow or staging failure still uses genuine recovery.
- **Drain after an access decision:** Recheck binding, freshness, place access, and the committed baseline before choosing a disposition. A partial traversal cannot establish denial; authoritative denial takes the existing no-content disposition. Remove obsolete pending work without accepting it. The generic drain must not receipt a candidate before choosing its disposition or pass it to the ordinary upsert. Keep existing drain accounting so recovery cannot finish ahead of pending disposition.
- **Verified locale-only:** Write the receipt and remove any pending entry in the same transaction. Apart from receipt and pending bookkeeping, write no records, references, reactions, thread state, revisions, observation order, change-log entries, or downstream jobs. Acknowledge after commit using the normal committed result or `#ackStaged` receipt lookup.
- **Failed proof already accounted for by the current gap:** This applies only to an authorized candidate staged against that same current, fenced gap run, whose validated callback time lies within the actual interruption interval, not merely the overlap. Keep that run responsible for recovery under its existing limits. Write one **terminal no-content receipt** in `slack_event_receipt` and remove the pending row atomically. Use the existing source and `event_id` key and expiry, with no new column or marker. The receipt settles the envelope, not the message. Do not apply the payload, mark proof successful, claim repair, or start another gap. `#ackStaged` sends an ack only after the receipt is visible as committed. An attributed redelivery with the same `event_id` and a new envelope ID then takes the existing duplicate path, including after the run completes. It receives an ack without another proof, reset, or gap count.
- **Failed proof not accounted for by that run:** Do not write a receipt, acknowledge the envelope, or apply its payload. Use the existing fenced gap transition, including when failure is discovered by scoped drain. Stop draining under the old access generation and let the existing coordinator refresh and reconnect after the transition. Callback time decides only which interruption can account for the delivery; it never orders content.

If receipt insertion or pending removal fails, neither change commits and no ack is sent. Keep existing drain retry and failure handling. A lost ack after commit is safe within the existing receipt horizon for both verified and terminal no-content dispositions. Retention and ordinary event-age handling after expiry are unchanged. The terminal rule is limited to eligible staged candidates; it does not apply to malformed or rejected raw callbacks, mismatched runs, or deliveries outside the covered interval. A valid pair with the three fields omitted on both sides is eligible for staging; paired omission alone is neither verification nor rejection.

#### Reconcile ambiguity without claiming complete repair

Use the existing gap machinery in `live/intake.ts` and `catch-up/recovery.ts`. On a genuine gap, close the source gate. On trusted reopening, complete the fenced membership traversal and commit losses before releasing it. Incomplete, restricted, or rate-limited reads cannot establish absence or justify serving withheld content. Preserve ordinary leave, channel deletion, and credential revocation handling. Existing publication checks must prevent withheld or withdrawn material from leaking through rows, previews, derived values, search, originals, replay, or replacement snapshots.

After checking access, the run rereads permitted history within the gap and overlap, expands eligible known or discovered threads, and searches for evidence of older replies. An authoritative read can repair the exact affected message if the range or thread read reaches it. Keep existing revision, tombstone, and complete-read absence rules. A partial read cannot prove deletion. Older standalone posts and undiscovered older replies may not be reachable; do not apply the callback, infer deletion, or claim repair in those cases. Preserve existing reported limits for edits, deletions, older replies, and limited reads. A terminal receipt does not remove these limits. Do not widen a read or add a targeted scheduler.

#### Gap diagnostics

Use one fixed reason per committed gap start: `malformed-envelope` for malformed frame or callback structure; `rejected-known-event` for a recognized family that cannot safely settle and starts a gap; `writer-failure` for a failed intake write that leads to recovery; `queue-overflow` for dropped intake at coordinator or durable staging limits; `transport-loss` for loss of trusted transport, including transport-observed clock discontinuity; `unknown` for all other starts. Keep the codes separate from user-facing coverage reasons. A diagnostic does not decide whether recovery is required.

Emit only `{ code: 'live-gap-opened', reason }` at the writer's durable initiation via `SlackSession.afterCommit` and the existing local Slack debug path. The same hold counts once. Staging, terminal disposition under an existing run, receipt-backed redelivery, healthy handover, obsolete generations, and rolled-back transitions do not count as new starts. A separate break after trusted access resumes can count again. Do not emit raw fields, identifiers, content, exception text, or dynamic labels. No persistent counter, export, dashboard, or alert.

#### Verification in PR CI

| Existing group and fixture | Planned synthetic test |
| --- | --- |
| `static-unit` — connector `packages/source-slack/src/live/event.test.ts` and `socket.test.ts` | **Classifies the ordinary sparse locale pair before shared parsing.** Use outer `hidden: true`, explicit matching nested identity and plain text, different locales, no nested `edited`, and paired omission of `files`, `reactions`, and `reply_count`. Assert a revision-free candidate with exact timestamp strings. Vary each material field's presence on only one side, including explicit empty or zero versus absent. Reject changed text, equal locales, conflicting identity, nested hidden or deletion flags, unknown fields, and malformed edit evidence. Preserve attribution drops, strict history and replies parsing, ordinary append/edit/reply/reaction/deletion controls, and malformed-wire versus transport-loss classification. |
| `integration` — service `apps/service/src/sources/source-live-recovery.int.test.ts` | **Receipts the sparse #124 locale change without resetting All.** Establish a settled authorized All subscription and deliver an ordinary append establishing a matching committed original. Send the sparse locale pair above with later `event_ts`, redeliver the same `event_id` with a new envelope ID, and send a valid timestamped edit as a control. Assert one locale receipt and durable-before-wire ack, no locale-triggered message, thread, reaction, attachment, reference, revision, or order write, and no new access scan, gap, stream rejection, or replacement snapshot before or after redelivery. Assert the ordinary edit still reaches All. Exercise a failed receipt write and a lost ack after commit. |
| `integration` — same service file | **Rejects sparse pairs when committed state contradicts them.** Vary the committed baseline independently: missing original, mismatched identity or text, newer edit, tombstone, attachment, active reaction, stored parent, stored reply, and contrary separate thread state. A sparse pair alone must not produce a verified receipt, clear data, or resurrect the row. Include a changed-presence raw case and a lost-access case. Confirm that uncovered ambiguity uses recovery, while denied material cannot reappear. |
| `integration` — same service file | **Stages without restarting access and acknowledges a gap-owned rejection after commit.** Pause a paged membership traversal and deliver a candidate and duplicate. Assert one pending row, no receipt, ack, or publication, and unchanged scan cursor, run, access generation, job, socket, and gap count. Cover verified drain, authoritative denial, and scoped confirmation. Separately fail proof for an authorized staged candidate whose callback time lies within the same actual gap. Prove no partial pending removal or ack before terminal commit. Drop the committed ack at the fake peer without closing the socket. After the run finishes and All settles, redeliver the same event under a new envelope ID and assert duplicate ack, the same one receipt, and no new access check, replacement snapshot, or gap start. |
| `integration` — same service file | **Recovers unordered content and preserves withdrawal.** Repair an in-range unordered text change only by authorized read, and preserve the coverage limit for an out-of-range target. Assert holdback during the access check, immediate confirmed withdrawal from All, preview and derived material, and no restore in a replacement snapshot. Exercise the six diagnostic reasons, repeated observations in one incident, and a later independent break. |
| `browser` — Mac `apps/mac/src/settings/browser.int.test.ts` | **Keeps selection and scroll on a healthy All stream and clears withdrawn content.** Use the real client web fixture with synthetic transport. Select a visible row at nonzero scroll. Drive normal append and edit batches that do not remove the selected row and a receipt-only case with no row event. Assert the same mounted list, selected ref, preview, fixed-geometry scroll offset, and no replacement request. Separately inject holdback and withdrawal with the preview open; assert immediate removal and no restore on replacement. |

Use an injected Slack socket and Web API, emitted writer faults, and deterministic barriers rather than sleeps. No live Slack, credentials, external calls, real model calls, or installed app are needed. This authoring step did not run verification or begin implementation. After approval, run `pnpm verify` where it can write build and fixture state, and distinguish blocked groups from passes.

#### Alternatives and risks

- **Require explicit empty fields in every locale update.** That leaves the ordinary sparse #124 case broken. Accept paired omission only when the raw identity and text evidence and the committed baseline support a no-content receipt.
- **Treat every omitted field as empty, relax shared parsing, or synthesize a revision.** This could clear stored material or apply unordered content. The receipt-only path assigns no omitted value and writes no message.
- **Restart recovery on pending access or acknowledge before disposition.** Restarting loses scan progress; early ack can lose the delivery before durable handling. Stage and verify at drain. Use the existing receipt for a terminal gap-owned decision so a retry does not reopen recovery.
- **Accept more Slack shapes to cover the trial.** The actual trial subtype remains unknown. Fail closed for evidence outside the profile. A broader proof profile or guaranteed recovery of older targets needs a separate decision.

## Task list

*(Added by task decomposition stage. Planning only; implementation requires explicit approval.)*

- [ ] **Story: Keep ordinary sparse locale updates from changing the message**
  - [ ] **Task: Classify the ordinary sparse locale pair**
    - **Description**: Add the bounded live-only candidate after attribution and before shared parsing. Compare exact nested identity, raw plain text, locale delta, and material-field presence without filling omissions.
    - **Acceptance criteria**:
      - [ ] A pair with outer `hidden: true`, identical explicit identity and plain text, a genuine locale change, and paired omission of files, reactions, and reply count reaches the writer without a revision.
      - [ ] One-sided material presence, changed text, uncertain identity, nested hidden or deletion evidence, and unknown fields do not qualify. Ordinary event controls and strict backfill parsing remain unchanged.
    - **Dependencies**: None
  - [ ] **Task: Corroborate and settle through durable intake and pending drain**
    - **Description**: Check the current authorized committed original and separate reaction and thread state. Use existing staging, receipt, duplicate, and terminal disposition paths.
    - **Acceptance criteria**:
      - [ ] A matching sparse pair writes only a receipt and any pending bookkeeping. A missing or contrary committed field cannot be cleared, overwritten, or resurrected by the candidate.
      - [ ] Waiting for access neither acknowledges nor restarts the scan. Drain rechecks proof. A gap-owned terminal receipt and pending removal commit atomically before ack; uncovered failure uses recovery without either receipt or ack.
    - **Dependencies**: Task: Classify the ordinary sparse locale pair
- [ ] **Story: Keep recovery safe and count its causes**
  - [ ] **Task: Count gap starts in local diagnostics**
    - **Description**: Carry fixed causes to one post-commit diagnostic at the writer's gap initiation.
    - **Acceptance criteria**:
      - [ ] The six buckets are distinguishable, with one count per incident and no extra count for terminal disposition or duplicate retry.
      - [ ] Obsolete and rolled-back transitions do not count, and the payload contains only the fixed code and enum reason.
    - **Dependencies**: Task: Classify the ordinary sparse locale pair; Task: Corroborate and settle through durable intake and pending drain
  - [ ] **Task: Prove sparse intake and safe recovery in service CI**
    - **Description**: Extend the synthetic service fixture with the ordinary #124 sparse pair, a real All subscription, wire ack observations, paused access pages, and authoritative recovery reads.
    - **Acceptance criteria**:
      - [ ] The ordinary sparse pair and its redelivery cause no new gap, access scan, stream rejection, or replacement snapshot. The append and timestamped edit controls remain live.
      - [ ] Contrary committed evidence does not produce a verified receipt. A pending candidate does not reset its scan or socket, and retry of a gap-owned terminal receipt after recovery does not reopen All.
      - [ ] Authorized in-range recovery, out-of-range limits, immediate withdrawal, and genuine malformed, writer-failure, overflow, and transport gaps remain observable in the existing fixtures.
    - **Dependencies**: Task: Corroborate and settle through durable intake and pending drain; Task: Count gap starts in local diagnostics
- [ ] **Story: Keep the reader's place when coverage stays live**
  - [ ] **Task: Prove list continuity and withdrawal in browser CI**
    - **Description**: Drive the existing synthetic All fixture and observe list mount, selection, scroll, preview, and replacement requests.
    - **Acceptance criteria**:
      - [ ] Healthy traffic preserves the mounted list, selection, and fixed-geometry scroll position without a replacement snapshot.
      - [ ] Holdback removes unsafe content and a replacement cannot restore it.
    - **Dependencies**: None
  - [ ] **Task: Record scope and verify the change**
    - **Description**: Record the paired-omission proof, drain and acknowledgement rules, and diagnostic path in agent documentation. Run repository verification after implementation.
    - **Acceptance criteria**:
      - [ ] Agent documentation distinguishes omission from emptiness and a settled receipt from proof that content was applied or repaired.
      - [ ] Connector, service, and browser cases run in the named required PR CI groups. Report `pnpm verify` results without counting an unrun group as passed.
    - **Dependencies**: Task: Prove sparse intake and safe recovery in service CI; Task: Prove list continuity and withdrawal in browser CI
