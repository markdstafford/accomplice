---
created: 2026-12-16
last_updated: 2026-12-16
status: draft
issue: 124
specced_by: autocatalyst
---
# Enhancement: Keep Slack metadata changes from resetting the conversation list

## Parent feature

[Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md) accepts events durably, checks access after an interruption, and recovers the history Slack can provide. This enhancement preserves those guarantees and the selection and withdrawal behavior of [Live views, preview, and list actions](feature-live-views.md).

## What

When Slack changes only a message's locale and Accomplice can verify that nothing it stores changed, the conversation list stays open at the reader's current position. A change waiting for access confirmation does not restart the check underway. If an update could change stored content but cannot be ordered, Accomplice uses its existing recovery process instead of applying the update as an edit. Material the reader can no longer access disappears and does not return in a reload.

## Why

A false interruption can make the reader lose their place even when the same rows come back. The offline decoder probe in #124 reproduced a gap both for an unchanged-text locale update without `edited` and for an unordered text change. The trial measurements associate rejected stream batches with access resets; they do not identify the Slack subtype that caused the live resets. The full synthetic service reproduction remains to be run.

## User stories

- Priya can keep reading the selected conversation at the same scroll position when a verified locale update arrives or Slack delivers it again.
- Enzo can see real edits without a list reset and can trust that late deliveries do not replace newer text or restore a deleted message.
- Curtis can trust that lost access removes affected rows, previews, and derived values, even if he reconnects or the view reloads.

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

No new component, copy, or loading state. A verified locale update does not move a row, change unread state, or invalidate the preview. Ordinary posts and edits still use the existing row movement and selection rules. Preserve the existing reconnecting and withdrawal behavior: scroll continuity never justifies rendering withheld content. No production Mac UI or replay changes are planned.

## Technical changes

### Affected files

*(Populated during tech specs stage.)*

- `packages/source-slack/src/live/event.ts`, `event.test.ts`, `socket.ts`, and `socket.test.ts` — classify raw events before shared parsing and carry fixed rejection or transport causes.
- `packages/source-slack/src/live/intake.ts` — stage candidates under the existing access gates, verify and settle them in the writer, and report committed gap starts.
- `packages/source-slack/src/session.ts` and `apps/service/src/sources/live.ts` — reuse the local post-commit Slack diagnostic path and existing staged acknowledgement lookup; remove the duplicate coordinator gap-start log.
- `apps/service/src/sources/source-live-recovery.int.test.ts`, `source-live-gap.test-support.ts`, and `sources.test-support.ts` in the same directory — exercise the synthetic wire, emitted writer, access traversal, recovery, and service view boundaries.
- `apps/mac/src/settings/browser.int.test.ts` and its existing browser fixture — prove list continuity and withdrawal with synthetic view transport.
- `context-agent/wiki/slack-live-coverage.md` and `context-agent/wiki/code-map.md` — document the proof, pending and receipt behavior, and diagnostic path with the implementation.

### Changes

*(Added by tech specs stage — delta on the parent feature.)*

#### Baseline and scope

The workspace's `HEAD` and `origin/main` both resolve to `1bf930007acd04723c532e107887d1886b38bd05`. On that base, `read.ts` rejects `message_changed` without `message.edited`. The live decoder reports a gap before the writer can record a receipt. Closing and reopening the source access gate can invalidate the view. The Mac correctly withholds rows when the stream is rejected; changing that response would mask genuine access loss.

Keep the manual Socket Mode acknowledgement, SQLite writer, and authorized snapshot and replay boundaries from ADRs [004](../adrs/adr-004-persistence.md), [005](../adrs/adr-005-api-and-live-updates.md), and [008](../adrs/adr-008-slack-integration.md). A **receipt** is the durable record keyed by source and Slack `event_id`. It records that intake settled a delivery, not that its payload changed a message; confirmed access denials already use receipts without applying content. A **gap** is a break in trusted live coverage. In a healthy confirmed place, a verified locale event adds one receipt and causes no Slack read, content change, gap start, access scan, stream rejection, or replacement snapshot.

Keep #121 and #126 parked. Do not copy or depend on either, add periodic reconciliation or a scheduler, widen history windows, change #61 or any access policy, or add storage schema changes, public API changes, dependencies, or broad telemetry. Keep the shared `slackMessage` parser, backfill, and ordinary revision semantics unchanged. Stop for a human decision before expanding the accepted wire profile or guaranteeing recovery outside existing coverage.

#### Classify before parsing away evidence

1. Validate the Socket Mode frame and callback bounds, then use the existing app, workspace, and non-bot user authorization checks. The author and outer team field do not establish authorization. Keep terminal attribution drops distinct from accepted events and malformed in-scope deliveries.
2. Leave ordinary posts, valid timestamped edits, replies, reactions, deletions, and access events on their existing paths. A supplied but malformed edit is not a missing edit. For `message_changed` without nested `edited`, inspect the raw wrapper and both `message` and `previous_message` before shared parsing. Emit a distinct internal candidate with the event identity, callback time, exact place and original timestamp, and bounded evidence for the writer check. It has no revision and never enters the ordinary message upsert. Do not use `event_ts`, callback time, or the wall clock as an edit revision.
3. Require two ordinary standalone user-message copies. Each must contain `type: message`, the same exact original `ts`, the same valid explicit `user`, the same explicit `text`, explicit empty `files` and `reactions` arrays, and `reply_count: 0`. Require no parent, latest reply, inner subtype, bot or app identity, AMP relay metadata, or place-activity payload. Compare field presence and values; only a valid bounded `locale` may differ, including its addition or removal. Use closed, bounded allowlists on the wrapper and both nested copies, and reject unknown fields even when equal. Optional nested channel evidence must agree with the wrapper and must not appear or disappear between the copies. Wrapper `ts` and `event_ts` do not establish message identity; compare the nested timestamp strings exactly without rounding.
4. Allow Boolean `hidden: true` on the outer `type: message`, `subtype: message_changed` wrapper. It marks the change notice, not the visibility of either nested message. Absent or Boolean `false` on that wrapper is also allowed; non-Boolean values are rejected. On each nested copy, `hidden` must be absent or explicit `false`. On all three objects, `deleted` and `is_deleted` must be absent or explicit `false`. Reject deletion markers, `edited` on either copy in this branch, conflicting identity, or other visibility or thread evidence outside the allowlist. The positive fixture uses outer `hidden: true`.
5. Send other attributable, unorderable changes to conservative recovery as rejected known events. The literal #124 step-2 fixture, with identical text and changed locale but without explicit file, reaction, and reply evidence, still opens a gap on a healthy source. The augmented positive fixture adds that evidence. Equal mapped text alone cannot rule out changes to attachments, authors, parent placement, or source references.

#### Stage and verify

Use the existing writer binding and connection fences, receipt expiry, event-age checks, and pending-event deduplication. Check the existing receipt for a valid, attributed delivery before repeating verification against the message. Confirmed place denial and obsolete binding keep their existing dispositions; neither is a verified locale update.

- **Fresh gate and confirmed place:** Verify immediately in the writer. Look up the row by source, place, and exact nested timestamp with `messageKey`. Require a present, non-missing original with no known edit or tombstone. Compare original identity, author, mapped link, text, mentions, links, and source reference fields against the committed row. Compare reference position, namespace, identifier, label, and native event, not later local resolution state. Require no stored parent, known replies, positive thread metadata, reactions, or attachment names; check separate thread state as well as the message row. A missing row, newer edit, deletion, or mismatch fails verification. Two matching stale copies are not evidence of current state.
- **Source gate held or place not yet confirmed:** Store the bounded candidate in the existing `slackPendingEvents` payload under the same row and byte caps as ordinary events. Use the current `gapRunId` for gap-held intake and the existing scoped membership path for an unconfirmed place on an open source. Do not restart or advance the scan, retire its job, change its generation, replace its run, close the socket, or count a gap merely because the candidate arrived. A duplicate while pending shares the staged row. Staging writes no receipt, publishes no content, and sends no ack. Overflow or staging failure still uses genuine recovery.
- **Drain after an access decision:** Recheck binding, freshness, place denial, and committed message evidence before disposition. A partial traversal cannot establish denial; authoritative denial takes the existing no-content disposition. Remove obsolete pending work without accepting it. For an authorized candidate, perform the same proof as the immediate path before choosing a disposition. The generic drain must not receipt the candidate first or pass it to the ordinary upsert. Keep staged rows in existing drain accounting so recovery cannot finish ahead of their disposition.

#### Settle and acknowledge

- **Verified locale-only:** Write the receipt and remove any pending entry in the same transaction. Apart from receipt and pending bookkeeping, write no records, thread state, reactions, references, revisions, observation order, change-log entries, or downstream jobs. Acknowledge after commit using the normal committed result or `#ackStaged` receipt lookup.
- **Failed proof already accounted for by the current gap:** This applies only to an authorized candidate staged against that same current, fenced gap run, whose validated callback time lies within the actual interruption interval, not merely the overlap. Keep that run responsible for recovery under its existing limits. In the drain transaction, write one **terminal no-content receipt** in `slack_event_receipt` and remove the pending row atomically. The receipt uses the existing source and `event_id` key and expiry, with no new column or separate marker. It settles the envelope, not the message: do not apply the payload, mark the proof successful, claim repair, or start another gap. The existing `#ackStaged` lookup sends a normal Socket Mode ack only after the receipt is visible as committed. Once settled, an attributed redelivery with the same `event_id` and a new envelope ID takes the existing duplicate path, including after the run completes. It receives an ack without rerunning proof, resetting the view, or counting a gap. If receipt insertion or pending removal fails, neither change commits and no ack is sent; use the existing drain retry and failure handling.
- **Failed proof not accounted for by that run:** Do not write a receipt, acknowledge the envelope, or apply its payload. Use the existing fenced gap transition, including when failure is discovered by scoped drain. Stop draining under the old access generation and let the existing coordinator refresh and reconnect after the transition. This is a new coverage decision based on failed evidence, not a gap caused by waiting for access. Callback time can establish which interruption accounts for a delivery; it never orders content.

A lost ack after commit is safe within the existing receipt horizon for both verified and terminal no-content dispositions. Retention and ordinary event-age handling after expiry are unchanged. Do not use the terminal receipt rule for malformed or sparse callbacks, unmatched runs, or events outside the covered interval.

#### Reconcile ambiguity without claiming complete repair

Use the existing gap machinery in `live/intake.ts` and `catch-up/recovery.ts`. On a genuine gap, close the source gate. On trusted reopening, complete the fenced membership traversal and commit losses before releasing it. Incomplete, restricted, or rate-limited reads cannot establish absence or justify serving withheld content. Preserve ordinary leave, channel deletion, and credential revocation handling. Existing publication checks must prevent withheld or withdrawn material from leaking through rows, previews, derived values, search, originals, replay, or replacement snapshots.

After checking access, the run rereads permitted place history within the gap and overlap, expands eligible known or discovered threads, and searches for evidence of older replies. An authoritative read can repair the exact affected message if the range or thread read reaches it. Keep existing revision, tombstone, and complete-read absence rules. A partial read cannot prove deletion. Older standalone posts and undiscovered older replies may not be reachable; do not apply the callback, infer deletion, or claim repair in those cases. Preserve the existing reported limits for edits, deletions, older replies, and limited reads. A terminal receipt does not remove these limits. Do not widen a read or add a targeted scheduler.

#### Gap diagnostics

Use one fixed reason per committed gap start: `malformed-envelope` for malformed frame or callback structure; `rejected-known-event` for a recognized family that cannot safely settle and starts a gap; `writer-failure` for a failed intake write that leads to recovery; `queue-overflow` for dropped intake at coordinator or durable staging limits; `transport-loss` for loss of trusted transport, including transport-observed clock discontinuity; `unknown` for all other starts. Keep these codes separate from user-facing coverage reasons. A diagnostic does not decide whether recovery is required.

Emit only `{ code: 'live-gap-opened', reason }` at the writer's durable initiation via `SlackSession.afterCommit` and the existing local Slack debug path. The same hold counts once. Staging, terminal disposition under an existing run, receipt-backed redelivery, healthy handover, obsolete generations, and rolled-back transitions do not count as new starts. A separate break after trusted access resumes can count again. Do not emit raw fields, identifiers, content, exception text, or dynamic labels. No persistent counter, export, dashboard, or alert.

#### Verification in PR CI

| Existing group and fixture | Planned synthetic test |
| --- | --- |
| `static-unit` — connector `packages/source-slack/src/live/event.test.ts` and `socket.test.ts` | **Classifies only proven locale changes before shared parsing.** Accept the complete pair with outer `hidden: true`. Reject nested `hidden: true` in either copy, malformed flags, and deletion evidence on any layer. Vary identity, author, text, thread fields, attachments, reactions, reference inputs, omissions, unknown fields, and edit evidence. Preserve authorization drops, exact timestamp strings, strict history and replies parsing, and ordinary append, edit, reply, reaction, and deletion controls. Distinguish malformed wire input from transport loss. |
| `integration` — service `apps/service/src/sources/source-live-recovery.int.test.ts` | **Receipts a locale change without resetting All.** On a settled All subscription, deliver an append, a complete locale pair with a later wrapper time, same-event redelivery, and a valid edit. Assert one locale receipt, durable-before-wire ack, no locale content or thread write, and no extra access scan, gap, stream rejection, or replacement snapshot. Test failure before commit and lost ack after commit. |
| `integration` — same service file | **Stages a locale candidate without restarting access.** Pause a paged membership traversal after its first page. Deliver a complete candidate and duplicate through the trusted replacement socket. Assert one pending row, no receipt, ack, gate release, or publication, and unchanged scan cursor, access generation, run, job, socket, and gap count. Release the page and check receipt-before-ack on successful drain. Cover authoritative denial and scoped confirmation for an unconfirmed place without a source reset. |
| `integration` — same service file | **Acknowledges a gap-owned rejection without reopening All on retry.** Stage a complete candidate whose callback time falls within the current actual gap but whose proof fails at drain against a newer edit or tombstone. Hold or fail the terminal write and prove no ack before commit and no partial pending removal. Let the transaction commit, then observe one terminal receipt, pending removal, and a wire ack through the existing lookup, with no callback content write or second gap. Drop that ack at the fake peer without closing the socket. After the run completes and All has settled, deliver the same `event_id` with a new envelope ID. Assert a duplicate ack, one unchanged receipt, no additional access check or replacement snapshot, and one gap start total for the original interruption. A separate uncovered failed-proof case must still open recovery without a receipt or ack. |
| `integration` — same service file | **Recovers sparse and ambiguous changes and preserves withdrawal.** Deliver the unaugmented #124 step-2 locale callback without explicit empty `files` and `reactions` or `reply_count: 0` to a healthy authorized place. Assert the `rejected-known-event` gap, access check, and no receipt or ack. Separately prove repair of an in-range unordered text change only by authorized read. Cover an out-of-range target, holdback during access checks, confirmed withdrawal from All, preview and derived material, and a replacement snapshot that cannot restore it. Exercise the six diagnostic reasons and a later independent break. |
| `browser` — Mac `apps/mac/src/settings/browser.int.test.ts` | **Keeps selection and scroll on a healthy All stream and clears withdrawn content.** Use the real client web fixture with synthetic transport. Select a visible row at nonzero scroll. Drive append and edit batches that do not remove the row and a receipt-only case with no row event. Assert the same mounted list, selected ref, preview, fixed-geometry scroll offset, and no replacement request. Separately inject holdback and withdrawal with the preview open; assert immediate removal and no restore on replacement. |

Use an injected Slack socket and Web API, emitted writer faults, and deterministic barriers rather than sleeps. No live Slack, credentials, external calls, real model calls, or installed app are needed. This authoring step did not run verification or begin implementation. After approval, run `pnpm verify` where it can write build and fixture state, and distinguish blocked groups from passes.

#### Alternatives and risks

- **Relax the shared parser or synthesize a revision.** Either could admit unordered content into the ordinary writer. Delivery order is not edit order.
- **Restart recovery on pending access or acknowledge before disposition.** Restarting loses scan progress; early ack can lose the delivery before durable handling. Use existing staging and verify at drain.
- **Leave the gap-owned terminal rejection unacknowledged or ack without durable deduplication.** Either can make a retry after recovery open another gap. The existing receipt records the terminal decision and supports both staged ack and later duplicate ack without a new store or receipt type.
- **Treat sparse callbacks as harmless or keep old rows through a reset.** Either can conceal a real change or lost access. The original sparse #124 reproduction still goes through recovery; the actual trial subtype remains unknown. A broader proof profile or guaranteed recovery of older targets needs a separate decision.

## Task list

*(Added by task decomposition stage. Planning only; implementation requires explicit approval.)*

- [ ] **Story: Accept verified locale updates without changing the message**
  - [ ] **Task: Classify raw live locale candidates**
    - **Description**: Add the bounded, closed live-only profile and revision-free candidate after attribution and before shared parsing.
    - **Acceptance criteria**:
      - [ ] A complete pair with wrapper `hidden: true` retains the exact nested timestamp; nested hidden and deletion evidence and malformed flags do not qualify.
      - [ ] Connector tests cover stored-field evidence and omissions, ordinary event controls, and unchanged strict backfill parsing.
    - **Dependencies**: None
  - [ ] **Task: Settle candidates through durable intake and pending drain**
    - **Description**: Apply the writer proof and existing staging. Distinguish verified, denied, obsolete, gap-owned terminal, and uncovered failed-proof dispositions without publishing the candidate as a message.
    - **Acceptance criteria**:
      - [ ] Waiting on access neither acknowledges nor restarts the scan; an authorized drain rechecks committed evidence before disposition.
      - [ ] Verified and gap-owned terminal dispositions insert one receipt before ack and make no callback content, ordering, or projection change. Terminal pending removal is atomic with the receipt; an uncovered failure opens recovery without either a receipt or an ack.
    - **Dependencies**: Task: Classify raw live locale candidates
- [ ] **Story: Keep recovery safe and count its causes**
  - [ ] **Task: Count gap starts in local diagnostics**
    - **Description**: Carry fixed causes to one post-commit diagnostic at the writer's gap initiation.
    - **Acceptance criteria**:
      - [ ] The six buckets are distinguishable, with one count per incident and no extra count for a terminal disposition or its duplicate retry.
      - [ ] Obsolete and rolled-back transitions do not count, and the payload contains only the fixed code and enum reason.
    - **Dependencies**: Task: Classify raw live locale candidates; Task: Settle candidates through durable intake and pending drain
  - [ ] **Task: Prove intake and access recovery in service CI**
    - **Description**: Extend the synthetic service fixture with an All subscription, wire ack observations, paused access pages, and authoritative recovery reads.
    - **Acceptance criteria**:
      - [ ] Healthy append, edit, and complete locale pair produce no replacement snapshot. A candidate and duplicate during a held traversal leave its cursor, run, generation, job, and socket unchanged.
      - [ ] After the run completes, redelivery of a gap-owned terminal event whose ack was lost produces a duplicate ack, no second receipt, no additional access work or snapshot, and no new gap count.
      - [ ] The sparse #124 fixture still starts recovery. Ambiguous in-range content is repaired only by the authorized read, out-of-range uncertainty retains its limit, and withdrawn content does not reappear.
      - [ ] Malformed input, failed writes, queue overflow, and transport loss still reach recovery with sanitized, deduplicated diagnostics.
    - **Dependencies**: Task: Settle candidates through durable intake and pending drain; Task: Count gap starts in local diagnostics
- [ ] **Story: Keep the reader's place when coverage stays live**
  - [ ] **Task: Prove list continuity and withdrawal in browser CI**
    - **Description**: Drive the existing synthetic All fixture and observe list mount, selection, scroll, preview, and replacement requests.
    - **Acceptance criteria**:
      - [ ] Healthy traffic preserves the mounted list, selection, and fixed-geometry scroll position without a replacement snapshot.
      - [ ] Holdback removes unsafe content and a replacement cannot restore it.
    - **Dependencies**: None
  - [ ] **Task: Record scope and verify the change**
    - **Description**: Record the proof boundary, drain and acknowledgement decisions, and diagnostic path in agent documentation. Run repository verification after implementation.
    - **Acceptance criteria**:
      - [ ] Agent documentation matches the changed modules and distinguishes a settled receipt from proof that content was applied or repaired.
      - [ ] Connector, service, and browser cases run in the named required PR CI groups; report `pnpm verify` results without counting an unrun group as passed.
    - **Dependencies**: Task: Prove intake and access recovery in service CI; Task: Prove list continuity and withdrawal in browser CI
