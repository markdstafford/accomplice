---
created: 2026-12-05
last_updated: 2026-12-05
status: complete
issue: 86
specced_by: autocatalyst
---
# Enhancement: Let model work settle, stop, and recover

## Parent feature

[AI provider configuration](feature-ai-provider-configuration.md) routes background work to configured models, validates results, and accounts for usage. This enhancement builds on [durable jobs](feature-change-log-durable-jobs-worker.md), [Slack live intake and gap recovery](feature-slack-live-intake-and-gap-recovery.md), and the scoped parking shipped in #83 / PR #85.

## What

After Slack import and background processing finish, unchanged inputs stop generating work. When a provider rejects inference across an endpoint, work for that endpoint pauses, Settings › AI explains why, and jobs resume after a successful background check. A rejected request or repeated invalid answer stops work for that input without keeping unrelated work paused. Browse all conversations, Settings, and first run stay usable during import and recovery.

## Why

A fresh developer installation at `14517c8` with 1,504 conversations saw about 380 claims per minute and 1,094 source-hold parks in four minutes. In the failure window, 11,407 model calls failed without useful diagnostics while Settings still said `valid`; the installation had 3,030 dead jobs. The grouping judge returned 3,287 invalid results out of 4,486 completed calls and consumed 4.69M tokens on invalid results alone. Separately, `conversations.refresh:installation` held the writer for 439, 453, and 428 seconds, each ending `rejected-lease`, and recurred after #85. The service stopped logging progress, answering reads, and draining on SIGTERM during those stalls.

## User stories

- An owner can finish an import without the service repeatedly checking unchanged conversations.
- An owner can see why model work is paused, what to check, and when it recovers without editing the database.
- An owner can rely on a fixed spending limit for invalid answers without losing previously accepted results or blocking unrelated conversations.
- An owner can open Browse all conversations, Settings, or first run during import without a false service-unavailable screen.

## Design changes

```mermaid
flowchart TD
  A[Open Settings → AI] --> B{Endpoint runtime state}
  B -->|No active failure| C[Show configuration and readiness]
  B -->|Paused| D[Show why, next check, and what to do]
  D -->|Background inference check succeeds| C
  D -->|Edit configuration| E[Save settings without inference]
  E --> B
```

Reuse the existing endpoint status and inline notice. A failing endpoint's primary status is `Model work paused`, even if its configuration passed validation. Affected Routing rows show the same reason and link to the endpoint. Refresh visible Settings within two seconds of a committed runtime transition, with refetch on focus. Show the next scheduled check or `Checking…`; do not imply that results will be ready then. A single input rejection does not change endpoint status.

| Runtime class | Settings copy |
| --- | --- |
| Unauthorized | The provider rejected these credentials. Check the API key and its access. |
| Quota or spend limit | The provider rejected requests because of quota or billing. Check your provider's spend limit and available quota. |
| Rate limited | The provider is limiting requests. Accomplice will retry automatically. |
| Server error | The provider reported a server error. Accomplice will retry automatically. |
| Network | Accomplice couldn't reach the provider. Check your connection and the endpoint address. |
| Other provider rejection | The provider rejected inference requests. Accomplice will check again automatically. |

A profile whose output limit is below what a routed task needs shows an inline warning on the profile and on that Routing row: `Output limit 1,000 is below the 4,096 this task needs. Answers may be cut off. Reasoning counts against the limit.` Use the task's actual values.

Label the existing non-inference endpoint test `Check configuration`. A successful model-list request never clears a runtime pause. Save, check, navigation, import start, reply, and other user actions make zero model calls on the action path. Durable background work may run later. Unaffected routes and local embeddings retain their own state.

In Browse, keep the previous view only while it remains authorized for the current binding and permissions. Before the first safe snapshot, show `Still catching up…`, not a service error. Settings and first run do not wait for Browse. Use existing components and text as well as color; no new tokens or controls. Test keyboard access, both densities and themes, and reduced motion per `context-agent/standards/ui.md`.

## Technical changes

### Affected files

- `packages/source-slack/src/{live,catch-up,session.ts}`, `packages/sources/src/records/writer.ts`, `apps/service/src/sources/live.ts` — separate freshness from actual gaps and stabilize Slack obligations.
- `packages/jobs/src/{queue.ts,worker.ts,schema}` and store migrations — retire wake rows safely, preserve claim fences, and migrate waiting work.
- `packages/ai/src/{clients,provider.ts,schema.ts,usage.ts}` and `apps/service/src/{ai-jobs.ts,ai-broker.ts,ai-http.ts,ai-writer.ts,database-worker.ts}` — diagnose calls, gate dispatch, schedule probes, and limit paid attempts.
- `packages/conversations/src/{conversations.ts,visibility/replay.ts,grouping,generated}`, `packages/{lifecycle,topics,attention,embeddings,views}/src` — apply dispatch and recovery rules, and bound projection and observer work.
- `apps/service/src/{boot.ts,live}`, `packages/{contract,sdk}/src`, `apps/mac/src/{ai,live,connection}` — expose health and keep reads independent of convergence.
- `apps/service/src/sources` emitted-service fixtures and `context-agent/{wiki,standards,decisions}` — add shared acceptance coverage and update the job inventory, code map, and decisions with the build.

### Changes

#### Boundaries and build order

Keep the SQLite writer, committed reader, job queue, publication permit, and Keychain-owning broker (ADRs 004, 005, 006, 008, 009, and 011). Follow `context-agent/wiki/jobs.md`, the model-work standard, and the parking, admission, and publication-permit decisions. Amend the dispatch-hold language in `context-agent/standards/model-work.md` and `context-agent/decisions/{conversation-generated-fences,topic-proof-admission,attention-judgment-policy,conversation-asks-fences}.md`: the **explicit-gap rule** replaces freshness-based model holds and wakes. Preserve permission, proof, fingerprint, and publication fences.

Verify spending controls first: outcome diagnostics, endpoint pause and probe, then the durable call budget and grouping headroom. Follow with Slack stabilization and bounded replay/read work. Apply legacy re-drive only after the replacement paths exist; finish with the shared import matrix. This is one enhancement and one review scope, not permission to build. Limit replay changes to bounding existing behavior; do not redesign grouping, identity, or action semantics. Shared diagnostics and the budget cover `attention` (1,046 invalid of 2,904 completed calls, about 36%); diagnosing or changing its recipe is out of scope. No prompt or recipe bump, routing default change, or compatibility layer for deployed clients. Migrate durable data. Stopped-service evaluation tools do not schedule service probes; preserve their fake-provider coverage.

#### Slack freshness and durable Slack jobs

**Explicit-gap rule: model jobs do not park on the 20-second freshness window.** They operate on committed, permitted inputs. Keep a durable dispatch hold only for a real coverage break, and release it once when the current gap's recovery access barrier completes. A heartbeat checkpoint, expiration, or subsequent confirmation may affect liveness reporting or Slack RPC admission but must not park, wake, enqueue, withdraw, or invalidate model work. Apply this distinction in recipe capture, dispatch guards, `Conversations.#change`, grouping discovery, and model observers. Do not remove freshness checks from operations that require live Slack, such as fetching originals. Binding changes, revoked access, and place loss still withdraw immediately, even during a gap. On upgrade, preserve verified explicit-gap waits and re-evaluate freshness-only waits once against current access, setup and fingerprints, without replaying accepted results or spending attempts.

**Why the counters grew.** `SlackIntake.execute` can enter `#gap` on stale persisted confirmation or a delayed writer checkpoint before considering the tick's newer coverage point. That can mislabel writer delay as `Mac woke` despite continuous socket evidence. The coordinator discards the binding on a non-`ok` tick; `#gap` increments both generations, retires the access job and resets the scan; the next `#open` increments the connection generation again. That explains the nearly two-to-one growth (625 connection versus 322 access generations). The counters cannot distinguish individual real losses, sleep, or delayed IPC. `#queueAccess` also allocates a random nonce for each step, and `#check` clears the pointer and schedules another key for initialization, pagination, reconciliation, and drain. Slack method pacing, staged work, repeated resets, and tick-driven reseeding of dead pointers explain frequent new keys; 174 claims in 6.9 minutes is an observed cadence, not a 2.4-second timer.

Use continuous coverage evidence from the current trusted socket before classifying a late checkpoint as a gap. Carry source/binding and connection fences, wall and monotonic observations, and a sticky coverage-break marker set at the transport on loss or sleep/observation discontinuity. Require a validated hello and real frames or pongs, not a timer-generated confirmation. A late pong cannot erase a break. Fence stale callbacks before changing gap state. Uninterrupted handover, duplicate callbacks, and delayed IPC advance neither generation. Record each break once, preserve its earliest uncovered time, and open a new connection generation only for a new trusted coverage epoch. Log writer lag, socket loss, sleep/clock discrepancy, and staged-intake overflow separately. Reproduce the delayed-checkpoint path with fake clocks and socket coverage.

Make `slack.live-access` use one key per source. Keep phase, cursor, binding/access generation, and membership fence in the durable scan. Commit each page or local chunk with its successor. On upgrade, fence old nonce jobs and resume only the current scan. Every exit explicitly publishes or settles, parks, defers to a future Slack pacing or transient retry deadline, or loses its lease to the worker. Rejected publication must not fall through as a missing disposition. Test races between load, provider reply, and commit without attributing all historical `missing-or-invalid-disposition` rows to one cause.

`slack.catch-up` depends on Slack, not AI endpoint health. Preserve checkpoints and park on the matching session or staged-run drain signal. Defer on trailing overlap, Slack Retry-After, and transient Slack failures (15 seconds doubling to five minutes, respecting a later provider floor) without spending attempts. Where the Slack contract permits finishing with a coverage limit, record the limit rather than reporting an empty page or killing the job. Settle obsolete or denied work through domain guards. Reconcile dead access/catch-up pointers against the current generation and re-seed only unfinished work.

#### Wake-row retirement

Keep the global wake sequence monotonic. Register recurring reason families and terminal owners such as completed gap runs or retired addresses/spaces. Prune a terminal owner's reason only after the final wake, when no parked row needs it and no live claim or applicable reconciliation can still observe it. Use the indexed minimum active claim watermark as the conservative fence; do not prune by age or reuse retired IDs. Recurring address reasons stay while the address exists. Use bounded `store.retention` batches, including legacy orphan classification. Test 1,000 terminal reasons, restart, and wake-before-park: rows needed by an older claim or parked job survive, and terminal rows return to baseline after dependencies drain.

#### Provider failure classification and accounting

Normalize at the adapter, carry typed metadata through the broker, and persist and log it at settlement. Add nullable `failure_class`, `http_status`, `provider_error_code`, `retry_after_ms`, `invalid_output_reason`, `effective_output_limit`, and `reasoning_output_tokens` to `ai_usage`. Validate enums and nonnegative counters; HTTP status must be an integer 100–599. Old rows remain unknown. Keep reported usage and charges for invalid output; reasoning is part of output, not extra billed tokens. Give each dispatched probe a separate usage kind with endpoint, revision, tokens and cost if reported. No usage row for work that never dispatches.

Extract only the adapter's documented structured `code` field, or documented error `type` where it serves as the code. Preserve recognized and unrecognized values matching `^[a-z0-9_.-]{1,64}$` in private logs and usage. Drop candidates containing the active credential, matching known request content or identifiers, or looking like credentials, URLs, or opaque tokens; store null for absent or rejected codes. Never derive a code from free text or retain messages, headers, bodies, secrets, or prompts. Do not expose diagnostic codes in Settings. A safe unknown code is diagnostic data, not a classification or recovery signal.

Apply the rows in order. Claim cancellation or lease loss is not a provider classification.

| Class | Evidence and disposition |
| --- | --- |
| `quota` | HTTP 402 or recognized quota/billing/spend code such as `insufficient_quota` or `billing_hard_limit_reached`, including such a code on 400/422. Pause the endpoint. |
| `unauthorized` | Remaining 401/403 or known endpoint authentication failure. Pause the endpoint. |
| `rate-limited` | Remaining 429 or recognized rate-limit code. Pause the endpoint. Honor valid Retry-After seconds or HTTP date; otherwise use backoff. |
| `server-error` | Remaining 5xx. Pause the endpoint. |
| `network` | No HTTP response due to connection, DNS, TLS, or transport timeout. Pause the endpoint. |
| `configuration` | Positive evidence of an incompatible selected model or static target setting. Preserve target-specific configuration handling. |
| `request-rejected` | Known input-specific rejection (for example a recognized input-too-large code on 413), **or any remaining 400/422**, including a missing or unknown code. Log status/code and park only the exact input basis. Do not pause or probe the endpoint, invalidate the route, or retry the basis unchanged. |
| `provider-rejected` | Remaining unclassified rejections, including 408, 409, bare 413 and other ambiguous HTTP or protocol failures. Pause and probe on the first such failure, subject to the same-input safeguard below. Do not assume quota. |

**Escalation for repeated request-scoped rejections.** A bare 400 or 422 can also be how a provider reports an account-wide or endpoint-wide problem. Count consecutive `request-rejected` outcomes per endpoint binding and operation across distinct input bases, and reset the count on any usable inference result for that binding. When five distinct bases in a row are rejected with no success between them, open a `provider-rejected` pause for the endpoint and schedule the shared probe. Bases stopped during that streak are marked as stopped by the streak. A successful probe on the same binding clears those streak stops and wakes each once for one more admitted attempt; a basis rejected again after that probe keeps a permanent input stop under the rule above. A failed probe leaves the endpoint paused and the streak stops in place. Persist the count and the streak membership with the runtime row so restart does not reset them. A basis that is rejected alone, with successes around it, never escalates.

A successful HTTP inference response with unusable output follows the output rules below. The incident's fast failures could be quota, but the historical records do not prove it. Fake HTTP tests cover 402 without a code, recognized quota on 400/422, bare 400 and unknown-code 422, 408/409, known and bare 413, unsafe codes, and rate-limit floors. Prove that 402 and a recoverable fallback rejection resume on inference success without a basis change. In a healthy endpoint fixture, one input always returns a bare 400 (repeat with unknown-code 422) and synthetic requests would succeed. Assert one dispatch for the bad basis across restart and unchanged triggers, no endpoint pause or probe, and successful outcomes for the other queued inputs. In a second fixture every request returns a bare 400: assert at most five dispatches before the endpoint pauses, that Settings shows the pause, and that after the fixture starts succeeding one probe clears the pause and all five stopped bases complete with one further call each.

#### One pause and probe per endpoint

Add writer-owned `ai_endpoint_runtime`, keyed by endpoint ID, with endpoint version, nullable credential version, pause generation/state, runtime class, sanitized code/status, first/last failure time, triggering revision/operation, backoff state, and next probe time. Historical outcomes remain in usage. `ai.endpoint.probe:<endpointId>` is one durable obligation with the inspected generation in its payload. Use the existing writer-to-broker credential path; hold no SQLite transaction or publication permit across network I/O.

```mermaid
sequenceDiagram
  participant J as Model job
  participant W as SQLite writer
  participant B as Credential broker
  participant P as Provider
  J->>W: Check basis and admit current target
  W->>B: Grant dispatch
  B->>P: Inference
  P-->>B: Endpoint-wide failure
  B->>W: Commit usage, pause and probe deadline
  W-->>J: Park before freeing destination slot
  W->>B: Admit one due probe
  B->>P: Synthetic inference
  P-->>B: Usable inference result
  B->>W: Clear matching pause and wake once
```

- Use `ai-endpoint-paused:<endpointId>` for all remote inference on that endpoint, including embeddings. Check health before pacing and again at final writer admission. Commit the first endpoint failure's usage, pause and probe schedule together. Park rather than throwing an attempt-consuming failure. Queued keys can claim once to park; new triggers coalesce. Failed probes never scan or re-claim parked work. Keep runtime health separate from configured-route admission so an outage does not trigger setup sweeps or withdraw results.
- Keep the two-call destination cap. Retain a failing call's slot through writer settlement; if storage cannot settle, fail dispatch closed rather than granting new calls under uncommitted health. An already granted sibling can settle and account but cannot clear the pause or move the probe deadline. Fence by binding, pause generation, probe lease and target revision. A genuinely new endpoint or credential binding retires obsolete probes and re-resolves affected work once under existing execution-pin and access rules. Settings reads and unrelated edits do not wake pauses.
- Probe after 15 seconds and double after each failed probe up to five minutes, honoring a later valid Retry-After. Schedule from settlement. Persist deadline and single-flight identity across restart; do not replace an interrupted probe before its deadline and cancellation horizon. Send one request, ten-second deadline, SDK retries off, small fixed synthetic input and bounded output for the affected operation and valid triggering target. Model discovery does not prove inference works, and chat does not prove embeddings work. If a target retires, reselect a valid affected target for the operation or retire the obsolete wait. Probe-specific configuration failure or invalid output is not recovery.
- Only usable, generation-matched inference clears a pause on the same binding, transactionally wakes the shared reason once, and makes eligible legacy replacements runnable. The watermark covers a late park. If endpoint-wide failure recurs within 60 seconds of probe success, double the carried delay (cap at five minutes, then apply any later Retry-After). Persist the backoff while unpaused; reset to 15 seconds after 60 seconds without re-rejection after recovery, or on a genuinely new binding. An uninterrupted failure allows at most six requests in any rolling minute starting at the first failing call: two initially granted calls at most, then at most four probes. This is not a cap on healthy traffic during a flap. Test both modes and require zero outage-related dead jobs.

**Same-input safeguard for remaining ambiguous rejections.** When `provider-rejected` opens a pause, record its one triggering basis (logical key, recipe inputs, prompt and route/model revision; see budget below) and exact endpoint binding and operation. If the probe succeeds on that binding, target and operation, persist a one-time recovery marker for that basis in the same commit as the wake. Only the triggering basis gets this marker; a sibling admitted before the pause cannot create one or use one retroactively. On its next admitted attempt, a repeated `provider-rejected` result on the unchanged basis and binding is settled as effective `request-rejected`, with the original HTTP status/code and a diagnostic reason of `repeat-after-healthy-probe`. Write the input stop marker and park without opening another endpoint pause, even if both requests were definitively unbilled. Fence the retry against the successful probe's commit; do not clear its marker on lease loss, restart, or unrelated enqueue. A new binding invalidates the recovery evidence, not the paid-call count. A probe rejected on the synthetic input leaves the endpoint paused and does not set this marker. Explicit quota, authentication, rate-limit, server or network failures still pause the endpoint even after a successful probe. A fake bare-413 case with a healthy matching probe permits at most two dispatches of the unchanged bad basis and one diagnostic pause, including restart after the probe; unrelated work must drain.

Extend authenticated `GET /v1/ai/endpoints`, `/v1/ai/routes`, and `/v1/ai/readiness` records with `runtime: null | { state: 'paused' | 'checking', failureClass, sinceMs, nextCheckAtMs }`; deadline can be null while checking. `null` means no active pause, not guaranteed inference. Read committed state without awaiting provider or Keychain I/O. Preserve catalog errors, edit receipts and validation; add no write endpoint. The configuration-test response does not update runtime health.

#### Invalid output and spending limits

`openai-compatible.ts` sends configured `maxOutputTokens` as `max_completion_tokens`, which can include both reasoning and visible output. The production judge passes no job-level `outputLimit`; there is no hard-coded 1,000-token grouping limit. The exact 1,000-token maximum, 947-token invalid mean versus 345 valid, and adapter loss of stop details make truncation the leading explanation for the 73% invalid rate on `gpt-6-luna`. The ceiling in the incident was the profile's own setting: every language task routed to one profile with `{"effort":"low","maxOutputTokens":1000}`. The grouping judge passes no job-level limit, so the profile's 1,000 applied. Attention calls pass 8,192 and the broker takes the smaller value, so they were cut at 1,000 too; that explains attention's 36% invalid rate. Split scans, which return a list of segments, failed 86% of the time; pair judgments failed 4%. Historical rows do not establish the reasoning share or whether every invalid result was truncated. Reproduce reasoning plus length truncation with a fake gateway and distinguish a similarly long malformed normal-stop result. Do not replay live calls.

For OpenAI-compatible grouping, send 4,096 total completion tokens when the profile has no explicit ceiling, including headroom for reasoning. Honor an explicit ceiling unchanged. A first length stop is terminal: **one billed call** with the default ceiling, an explicit ceiling, or a gateway that enforces a lower one. Do not resend at the same cap or silently raise an explicit one. Truncation after a schema repair stops at two. Apply the same no-repeat rule to other recipes' length stops. Record the cap and suggest a larger profile limit or supported lower reasoning effort; do not guess gateway support.

**A profile limit must not silently break a task.** Each language task declares the smallest total output ceiling it needs to return a valid answer: 4,096 for grouping, and each other task's existing `outputTokens` value (1,200 for outcome evidence, 4,096 for conversation properties, summary and topic assignment, 8,192 for attention). Settings › AI warns, on the profile and on each affected Routing row, when a profile's `maxOutputTokens` is below the declared need of a task routed to it. The warning names the task, the limit and the needed value, and says that reasoning counts against the limit on OpenAI-compatible endpoints. It does not block saving. When a call is recorded as `truncated` under an explicit profile ceiling, the same warning shows the count of truncated calls since the profile revision was saved. Compute both from committed state with no model call. Raising the limit creates a new profile revision, which is a route change and wakes inputs stopped for truncation under the old revision once. Only schema mismatch or empty output can use the existing single structured-output repair if budget remains. No prompt, schema, or recipe version changes and no re-spend on completed data. New default grouping calls may use up to 4,096 output tokens each.

Classify in order: explicit refusal/policy stop → `refusal`; provider length/max-token stop → `truncated`; missing/blank content → `empty`; malformed JSON, failed schema or domain validation, or invalid vector shape → `schema-mismatch`. Capture provider stop evidence before discarding text. Do not infer truncation from count alone. Refusal gets no repair. Invalid output never becomes a result or clears a pause.

Use a compact durable budget per logical inference key, exact recipe input fingerprint, prompt/recipe revision and selected route/model revision, including embedding space or stable batch identity where needed. This tuple is the input basis. Live and background lanes for the same inference share it; leases, clocks, triggers and runtime health generations are not part of it. Reserve before transmission with usage start. Release only calls proved not to have consumed paid inference; unknown charges and interrupted dispatches keep their reservation. Check accepted results first and never start a third potentially billed call for the same basis across retries, service restarts and recreated jobs. Carry the ambiguous-rejection recovery marker in the same compact basis record, with its binding, target and probe fence; the marker is not a billing reservation.

After two invalid answers or an earlier terminal outcome, including a request-scoped rejection that cost nothing, persist a stop and park on `ai-failed-input:<opaqueLogicalKey>` without spending a job attempt. Only the exact producer of a changed input, prompt or route can wake the wait. Endpoint recovery, general seeds and freshness changes cannot reset it. Returning to a used basis reuses its prior budget/stop. Preserve domain checkpoints and last safe values.

**Retention.** Keep one row per replayable basis with a consumed or uncertain reservation, terminal disposition, or still-applicable ambiguous-rejection recovery evidence. Drop empty provisional rows after a proven free rejection unless they carry that evidence or a stop. Prune in bounded `store.retention` batches when the owner or basis is permanently retired and a durable fence rejects future dispatch, and after waits, live claims and unsettled reservations drain. Remove a stale probe marker on binding retirement without discarding a charge or terminal stop. Temporary deselection and age are not proof of retirement. Exact accounting for a recurring basis is not an LRU. In tests, 1,000 retired bases return storage to the live baseline, a still-replayable exhausted basis survives churn and restart, and repeated ordinary non-billed outages do not accumulate budget rows.

#### Re-drive dead work and account for every historical row

Run a version-marked, restartable `ai.recover-dead` audit in pages of at most 100 dead rows, through the upgrade's job-ID high-water mark. Audit unrelated rows without waiting for AI. Store private dispositions and dependencies with job/type IDs and closed reason codes, not payload text. Keep original jobs and usage as history. Eligible model replacements wait for current endpoint inference readiness via the shared probe or on scoped setup when a route is missing. Atomically checkpoint each batch and queue at most one eligible replacement per current logical key and basis; preserve a newer successor. Report counts that reconcile with the audit population.

| Historical evidence | Upgrade outcome |
| --- | --- |
| Current `handler-failed` job with matching model-call usage | Reconstruct from permitted current material and recipe state. Once ready, queue still-needed work with available budget. Skip results already published for the current basis. |
| Model job with prior spend or interrupted/unknown billing | Check all model-bearing dead reasons, including expired leases. Carry provable charges and conservative reservations for ambiguous dispatches. Missing token counters alone do not prove a free call. Report `budget-held` or `review-needed` if safe replay cannot be established. |
| Current Slack access/catch-up checkpoint pointing to dead work | Resume only the unfinished current checkpoint via the domain producer, not an old nonce or generation. |
| Dead `conversations.refresh`, `views.reconcile`, or other projection key | Bootstrap the new replay cursor from the serving generation and committed ledger lag independent of old job state. Seed missing projection and dirty downstream work through the domain producers, including rejected or expired refresh leases. |
| Other known failure, including missing disposition or lease expiry | Re-seed only if current durable state proves a still-needed, replay-safe obligation. Otherwise report `review-needed` with the reason. Do not replay external effects by type alone. |
| Retired, denied, superseded, accepted or unknown | Retired/denied/superseded/accepted work needs no replacement. Report unknown types or payloads for review; do not execute them. |

Use mixed upgrade fixtures: duplicate dead predecessors, current successor, accepted grouping/generated/attention results, confirmed no-cost rejection, prior spend, uncertain billing, dead refresh and expired projection work. Crash on either side of the audit commit. Assert full disposition counts, eventual completion of eligible work and no repeat call for accepted results. Do not weaken access or assume zero billing to re-drive legacy work.

#### Interactive-read starvation

**Deferred to #87:** The chunked replay rewrite and its interactive-read acceptance checks are out of scope for this run.

`conversations.refresh:installation` calls `#project` within `commitIfCurrent`. `visibility/replay.ts` reads the full suffix, can replay a prefix after access or eligibility changes, and serializes the checkpoint and reconciles observers in the same writer turn. A long synchronous callback blocks reads, lease renewal and shutdown; expiry rolls it back and the next attempt can repeat it. The incident timings and `rejected-lease` fit this path; the logs do not identify the dominant phase. Extending the lease does not fix starvation.

- Stage indexed facts, memberships, and changed addresses outside serving state, using a durable per-viewer generation and cursor. Page history by sequence and fan-out by indexed keys; split even a single large operation, full-prefix rebuild, or observer batch. Start with at most 100 records per chunk and stop starting work at 20 ms of writer CPU; split steps that overshoot the fixture's 50 ms writer-hold budget. Checkpoint and continue atomically. No whole-history serialization or full observer sweep in the final commit.
- Preserve ordered application, row IDs, merge origins, placement and retirement. Promote a coherent generation and marker with a short fenced commit and drain downstream work in bounded pages. Advance a suffix instead of discarding staging for every new history page. Enforce current permission filters and withdrawal immediately, independent of promotion. Remove synchronous whole replay from `prepareProjection`, `prepareActionScope`, generated capture, view reconciliation and read paths. Actions use indexed exact current scope or return a typed retryable conflict without mutation or receipt; never edit a stale owner.
- Bootstrap a safe Browse generation **during** import from a bounded committed prefix. The milestone is the first committed history page containing permitted conversations with seeded topology. Within five wall-clock seconds of it in the harness, make an authorized nonempty snapshot available; do not wait for `history-finished` or the full backlog. Advertise the consistent marker and catch-up state, not a complete import. Keep reader CPU guards and permit fairness; use committed indexed or precomputed view data tied to one generation. If no safe snapshot exists, return `409 view_catching_up` and retry independently of transport health. Preserve real storage/access errors. A catch-up response is not a loaded view.
- Measure replay phase and checkpoint progress, writer/permit wait and hold, and reader CPU separately. On SIGTERM stop admission, cancel provider work, finish or roll back the current bounded chunk, and release the lock. Reproduce a large suffix and permission/eligibility rebuild, send SIGTERM mid-replay, and verify restart resumes the last commit.

#### Job inventory and shared load harness

**Deferred to #87:** The three-mode shared import harness is out of scope for this run. Keep the standalone inventory-parity, 1,000-key outage, and five-rejection escalation tests.

This inventory covers production registrations at `14517c8` plus the two additions. `Model` means current access and exact inputs, setup, any applicable explicit-gap hold, and the endpoint or input waits above. An empty or ineligible obligation does not poll. Time boundaries are real scheduled occurrences. A paged scanner that encounters unready projection keeps a scoped wait or is explicitly re-seeded on promotion.

| Registered type | Waits for; wake or next trigger |
| --- | --- |
| `store.retention` | Maintenance clock; startup or bounded prune continuation. |
| `slack.history-page` | Repaired binding, source read access and method floor; binding/access commit, deadline or committed next page. |
| `slack.history-reconcile` | Staged history checkpoint; backfill queues a bounded sweep and continuation. |
| `slack.participant-directory` | User binding, pacing or refresh deadline; binding repair, deadline or next directory page. |
| `slack.live-access` | Trusted current session and method floor; usable session, staged evidence, real gap or scan continuation. |
| `slack.receipt-expiry` | Maintenance deadline and trustworthy time; clock/startup or prune continuation. |
| `slack.catch-up` | Session, scan-to time, staged-run drain and method floor; readiness, drain commit, clock or checkpoint continuation. |
| `participants.seed` | Missing seed; startup/seed and continuation. |
| `participants.refresh` | Dirty participant evidence; record/projector change and continuation. |
| `participants.importance` | Dirty scoring inputs; participant, behavior or relationship change. |
| `participants.reply-expiry` | Reply deadline; updated reply ledger or clock. |
| `conversations.reflow` | Structural source/config work; seed, topology change or continuation. |
| `conversations.refresh` | Seeded topology and eligible history; first permitted page, committed history, staged replay continuation or import finish for remaining bulk work. |
| `conversations.grouping.seed` | Seeded units; startup/seed or page continuation. |
| `conversations.grouping.scope` | Changed access/scope; indexed invalidation producer. |
| `conversations.grouping.refresh` | Dirty units, explicit-gap barrier; input change, barrier completion or continuation. |
| `conversations.grouping.discover` | Dirty candidates, explicit-gap barrier; unit or serving-vector change, barrier completion or continuation. |
| `conversations.grouping.reference-removed` | Removed-reference bucket; withdrawal producer or continuation. |
| `conversations.grouping.judge` | Model and current operands/proof; changed evidence or matching readiness. Vector arrival triggers discovery, not repeated judges per neighbor. |
| `conversations.generated-seed` | Configured route, import and projection readiness; setup, history/seed readiness or continuation. |
| `conversations.conversation-properties` | Model and property inputs; recipe material change or matching readiness. |
| `conversations.conversation-summary` | Model and summary inputs; recipe material change or matching readiness. |
| `lifecycle.evidence` | Model and outcome inputs; evidence/activity change or matching readiness. |
| `lifecycle.inactivity` | Current row and deadline; activity replaces deadline and clock fires it. |
| `lifecycle.seed` | Current projection and admitted rows; recovery/setup/history/seed or continuation. |
| `lifecycle.original` | Slack read readiness and retry deadline; session readiness, changed missing-original work or clock. |
| `attention.judge` | Formal rules only; live accepted input or reply. |
| `attention.judge.background` | Formal rules only; import/profile/material work from drain. |
| `attention.judge.drain` | Dirty scope or address backlog; producer and bounded continuation. |
| `attention.sweep` | Current route/policy generation and safe projection; config/seed, projection readiness or continuation. Runtime pause is not a route change. |
| `attention.unstructured` | Model, current formal judgment and asks/check state; formal inputs, ask/check result or matching readiness. |
| `attention.unstructured.background` | Same plus import completion; `history-finished` or matching readiness. |
| `attention.asks.generate` | Model and no active check taking precedence; changed recipe, check settlement or matching readiness. |
| `attention.asks.check` | Model and current pending reply; accepted reply, check recovery or matching readiness. |
| `attention.asks.seed` | Import complete and usable projection; history/projection readiness, setup/seed or continuation. |
| `topics.scan` | Active topics and usable projection; roster, mapping, setup, projection readiness or continuation. |
| `topics.assign` | Model and current candidates/evidence; conversation/roster/vector change or matching readiness. |
| `embed` | Storage, space and current material; startup/space readiness or input change. Remote jobs also use endpoint/input waits. |
| `embed.rebuild` | Storage and building space; startup, space selection or bounded continuation. |
| `embed.cleanup` | Storage and retired-space deadline; startup, clock or cleanup continuation. |
| `embed.withdraw` | Storage and changed supporting material; startup, withdrawal producer or continuation. |
| `views.reconcile` | Dirty view inputs and safe projection; view/source/property change or projection promotion. |
| `views.calendar` | Calendar boundary; zone/date-dependent view change and clock. |
| `ai.endpoint.probe` (new) | Current binding and persisted deadline; timer/recovery or binding change. |
| `ai.recover-dead` (new) | Upgrade audit and deferred candidates; startup, continuation or matching setup/probe success; completes once. |

Fixture-only: `fixture.refresh` (synthetic trigger or recovery), `property.fixture.number` (fixture text change enqueues the property computer), and `fixture.grouping-judge` (synthetic trigger and model readiness). No production `registerComputer` callers exist at this revision. Compare exact runtime names, including loop-generated registrations and fixtures, not wildcard families.

Extend the emitted-service history fixture into one shared harness. Use a seeded 12-place import with at least 1,500 conversations and 10,000 messages, including threads, a reply, a real gap, lost membership, topic candidates and a projection rebuild. Run the same fixture with a ready endpoint, no configured model, and a rejecting endpoint that later recovers. Use fake Slack transports, fake local and remote models and credentials, and no external egress or real Slack data. Capture names and worker events through private test composition, not an HTTP debug API.

- Require exact equality of runtime job types, executable scenarios and the machine-parseable inventory in `context-agent/wiki/jobs.md`. Execute every type, including timing, embedding cleanup/rebuild, fixtures and upgrades. In other modes assert expected handling or non-admission. Bound claims by logical key: one per non-paged trigger or per expected checkpoint plus an optional final empty page, and one recheck per genuine dependency transition. Derive page limits from fixture counts and batch size. No repeats at an unchanged checkpoint or readiness epoch absent a declared injected retry. Count timed occurrences separately against their own deadlines.
- Freeze inputs and require runnable reactive work to drain within 120 virtual seconds after the last eligible input or recovery, then zero claims in a 60-second quiet window with no scheduled deadline due. With an endpoint still failing, require zero reactive claims after parking; only its scheduled probes and declared clock work may claim. Advance deadlines separately and verify quiet returns.
- Run two 100-job freshness cases. First, park model jobs on the supported explicit-gap reasons for one source after a real gap; cycle a reconnected socket stale/fresh ten times without breaking coverage or completing the gap's barrier. Assert zero claims, calls, or model wake changes. Complete that barrier with other dependencies ready: one wake per applicable reason and exactly one claim per parked job. Second, park 100 jobs on the endpoint reason with no explicit gap; ten freshness cycles produce no model claims or wakes. Also show freshness alone does not block otherwise runnable permitted inputs.
- Fail one endpoint continuously with 1,000 keys: at most six wire requests per rolling minute during uninterrupted failure and zero outage-related dead jobs. Race late results, competing admission, restart, edit and wake-before-park. Flapping retains backoff; recovery wake does not replay completed work. Run the isolated always-bare-400, unknown-code-422 and repeated ambiguous 413 cases alongside successful jobs. Verify no endpoint transition for the first two and no re-pause by the same bad basis after the successful 413 probe. Assert exactly two billed calls for the always-schema-invalid fixture and one for each always-truncated ceiling case; no extra calls on restart or unchanged enqueue. Check all invalid reasons, retention, historical dispositions and non-publication of invalid results.
- Measure real wall time in busy import and backlog drain. Start cold Browse before the first eligible page: accept catch-up before the milestone, then require an authorized nonempty snapshot within five seconds of **the milestone**. At five or more busy checkpoints per mode after first promotion, load Browse in at most five seconds both from a cold client and with a previous view; a catch-up response does not count. At early and later checkpoints require Settings and first run usable within two seconds of opening. Allow zero `storage_unavailable` responses. Assert refresh writer holds at most 50 ms in the fixture and SIGTERM releases the lock within five seconds without SIGKILL. Use the emitted-service transport and client read path, not virtual time for latency.

#### Observability, alternatives, and release checks

Emit safe structured events for Slack coverage cause and scan age; call class, status, code and call ID; diagnostic pause versus input rejection; invalid reason and budget exhaustion; probe and upgrade outcomes; replay chunk, wait, CPU and hold times. Preserve authentication, transport address/loopback policy and Keychain fences. Do not log model or Slack content or credentials. Report unresolved legacy cases and replay stalls without claiming unknown billing can always be reconciled.

Rejected alternatives: a longer freshness window still turns delayed checkpoints into source-wide churn; per-job outage backoff multiplies failed calls by backlog size; pausing on every bare 400/422 lets a healthy probe release an unchanged bad input indefinitely; models-list success does not prove inference; prompt bumps would cause broad re-spend; longer leases leave read starvation intact. Verify replay equivalence for row identity, withdrawal, merge/split, restart and concurrent permission loss. These are build criteria, not claims that tests ran during authoring.

## Task list

- [ ] **Story: Stop endpoint-wide spend and show why**
  - [ ] **Task: Record safe call outcomes**
    - **Description**: Add ordered classification, sanitized diagnostics, and usage accounting through adapters and broker.
    - **Acceptance criteria**:
      - [ ] Fake HTTP covers quota on 402 and 400/422, bare 400, unknown-code 422, 408/409, known and bare 413, other failure classes, and Retry-After.
      - [ ] Safe unknown codes survive in private diagnostics; unsafe codes, provider messages and secrets do not. All four invalid reasons and probe charges are accounted for.
    - **Dependencies**: None
  - [ ] **Task: Gate dispatch and schedule one probe**
    - **Description**: Persist runtime pause and probe scheduling; enforce current binding admission and input-scoped rejection in the writer.
    - **Acceptance criteria**:
      - [ ] A continuous 1,000-key outage meets six calls per minute and zero outage-related dead jobs; a racing admission cannot use a slot freed before pause commit.
      - [ ] Five distinct bases rejected in a row with a bare 400 pause the endpoint; one successful probe clears the streak stops and each completes with one further call. An isolated rejection never escalates.
      - [ ] A bare 400 or unknown-code 422 parks just its basis without a probe. A repeated fallback after a matching healthy probe stops that basis without another pause, including across restart; unrelated jobs complete.
      - [ ] Flapping carries backoff across restart; only current probe success clears a pause and wakes its unchanged binding.
    - **Dependencies**: Task: Record safe call outcomes
  - [ ] **Task: Present runtime health in Settings**
    - **Description**: Extend committed endpoint/readiness reads and status copy without model calls on the action path.
    - **Acceptance criteria**:
      - [ ] Settings shows the failure class within two seconds, quota copy names the spend limit, and configuration discovery cannot clear an inference pause.
    - **Dependencies**: Task: Gate dispatch and schedule one probe
- [ ] **Story: Limit spending on invalid answers**
  - [ ] **Task: Add grouping completion headroom**
    - **Description**: Send the bounded default total cap, honor explicit caps, and preserve stop evidence.
    - **Acceptance criteria**:
      - [ ] The fake reasoning fixture truncates under 1,000 and completes under 4,096; normal-stop schema failure classifies differently.
      - [ ] Always-truncated fixtures bill once for each of default ceiling, explicit ceiling and lower gateway cap. No prompt or recipe bump or completed-data re-spend.
      - [ ] A profile with `maxOutputTokens` 1,000 routed to grouping and attention shows the warning on the profile and both Routing rows with the right values; saving 8,192 clears it and wakes truncation-stopped inputs once.
    - **Dependencies**: Task: Record safe call outcomes
  - [ ] **Task: Persist and prune per-input budgets**
    - **Description**: Reserve potentially billed calls by exact basis, preserve input stops even when unbilled, and prune permanently retired state in bounded batches.
    - **Acceptance criteria**:
      - [ ] Always-schema-invalid output bills twice across retries and restart; unchanged inputs, lane changes and provider recovery do not buy a third call.
      - [ ] After 1,000 terminal retirements, budget rows return to the live baseline; a recurring exhausted basis survives pruning.
    - **Dependencies**: Task: Gate dispatch and schedule one probe; Task: Add grouping completion headroom
- [ ] **Story: Slack settles without freshness churn**
  - [ ] **Task: Separate freshness and gap admission**
    - **Description**: Fix tick and handover ordering, apply the explicit-gap rule, and migrate parked jobs; update the named standard and decisions.
    - **Acceptance criteria**:
      - [ ] Both 100-job cases tolerate ten cycles with zero model claims or wakes; actual access-barrier completion wakes explicit-gap work once.
      - [ ] Delayed IPC and uninterrupted handover advance neither generation; loss, sleep and stale callbacks preserve coverage and permission fences.
    - **Dependencies**: None
  - [ ] **Task: Stabilize Slack access and catch-up checkpoints**
    - **Description**: Use a stable source access key, return explicit dispositions and preserve current catch-up checkpoints and backoff.
    - **Acceptance criteria**:
      - [ ] Reconnect, pacing and lease races cause no nonce stream, missing disposition or dead catch-up job due to gate/provider conditions; current legacy checkpoints resume once.
    - **Dependencies**: Task: Separate freshness and gap admission
  - [ ] **Task: Retire terminal wake records**
    - **Description**: Add bounded owner-aware pruning behind the active claim watermark.
    - **Acceptance criteria**:
      - [ ] All 1,000 retired reasons disappear after dependencies drain; restart and wake-before-park lose no live wake.
    - **Dependencies**: None
- [ ] **Story: Keep reads responsive during import and refresh**
  - [ ] **Task: Chunk replay and observer publication** — Deferred to #87
    - **Description**: Replace whole replay with indexed stages, short fenced commits, bounded fan-out and coherent promotion; remove inline whole-replay callers.
    - **Acceptance criteria**:
      - [ ] The long refresh regression stays within the writer budget, preserves row and access semantics, and drains on SIGTERM with restartable progress.
    - **Dependencies**: None
  - [ ] **Task: Bound committed reads and first safe Browse promotion** — Deferred to #87
    - **Description**: Publish a bounded authorized prefix during import and keep Settings and first run independent of convergence.
    - **Acceptance criteria**:
      - [ ] First Browse promotion meets the first-eligible-page deadline; post-promotion cold and warm Browse meet five seconds, Settings and first run meet two, and no busy checkpoint returns `storage_unavailable`.
    - **Dependencies**: Task: Chunk replay and observer publication; Task: Present runtime health in Settings
- [ ] **Story: Recover safely and prevent regressions in every job type**
  - [ ] **Task: Audit and re-drive historical dead work**
    - **Description**: Classify every historical dead row and reconstruct replay-safe unfinished work through current domain producers, including projection work through the new cursor.
    - **Acceptance criteria**:
      - [ ] Every fixture row has a disposition; eligible work re-drives once, accepted results cause no duplicate calls, and unknown or ambiguous cases have a review or hold reason.
    - **Dependencies**: Task: Persist and prune per-input budgets; Task: Stabilize Slack access and catch-up checkpoints; Task: Chunk replay and observer publication
  - [ ] **Task: Run the shared import matrix and enforce inventory parity** — Shared matrix deferred to #87; retain the standalone inventory parity test.
    - **Description**: Add registration-driven coverage, update jobs, code map, and storage/API notes in the build commits, and run `pnpm verify` before reporting build completion.
    - **Acceptance criteria**:
      - [ ] All three import modes meet claim, quiet, cost and read bounds; a missing registration, wait, or executable scenario fails coverage.
      - [ ] No real Slack data or paid calls; verification distinguishes ran checks from blocked groups.
    - **Dependencies**: Task: Audit and re-drive historical dead work; Task: Retire terminal wake records; Task: Bound committed reads and first safe Browse promotion
