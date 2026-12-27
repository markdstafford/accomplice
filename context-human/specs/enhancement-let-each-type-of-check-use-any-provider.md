---
created: 2026-12-26
last_updated: 2026-12-26
status: approved
issue: 234
specced_by: autocatalyst
---
# Enhancement: Let each type of check use any provider

**Patch.** `ClaudeRuntime.prepare` and `ClaudeSeat.submit` in `apps/service/src/claude-runtime.ts` already separate getting ready from sending. Generalize that handoff and bring API keys onto it. Keep the Jobs queue, the retry rules in `ai-check-retry.ts`, the `ai_subscription_calls` ledger, the durable `sending` state, and usage records. Apply one reset migration. Replace the old settings, routes and sending branches outright: each new part and the removal of what it replaces are one piece of work. The finished change has one sender, one source of AI settings and no fallback to the old ones. Keep both health mechanisms behind the provider interface.

## Parent feature

[Configure AI providers, profiles, and task routing](feature-ai-provider-configuration.md). The approved replacement decision for [ADR-006](../adrs/adr-006-ai-provider-configuration.md) and the pinned local embedding decision for [ADR-007](../adrs/adr-007-local-embeddings.md) govern this enhancement and land before implementation. Keep the existing authenticated API, Jobs, secret storage and design-system boundaries.

## What

The owner can connect several providers, including two accounts of one subscription kind. They choose a main model, set exceptions for individual language checks and turn AI on when ready. Turning it off keeps every choice. A failed connection does not stop healthy ones. Local embeddings keep working unchanged.

## Why

The owner can use one subscription for grouping, an API key for summaries and a gateway for topics without sharing one model or one failure state. A common send path gives #108 and #88 a place to build without implementing either here.

## User stories

- The owner can connect two paid accounts without affecting each other or their ordinary sign-in.
- The owner can choose a main model, set exceptions and turn AI off without losing those choices.
- The owner can fix a stopped connection or confirm a changed account without releasing another connection's work.
- The owner can disconnect a provider without losing results, usage or unfinished checks.

**Out of scope:** New Settings pages, first run and warnings (#236); a ChatGPT subscription; choosing the embedding model; automatic failover; daily limits and prices (#108); check ordering (#88).

## Design changes

Keep today's Settings layout, components, dialogs and keyboard behavior. Keep both Endpoints and credentials forms, routes, key picker, copy and save/replay behavior. Profiles picks a provider and a listed model, or accepts a typed model when listing is unsupported. Routing adds the main choice, follow/override and one switch. Keep a single Attention row: one save sets new requests, answered requests and attention rules together. If the API has set different values, show `Different models` until the owner saves a common choice. Grouping is also one row: it sets every grouping step together. First-run setup keeps today's screens and saves the main model and the switch through the configuration API; #236 redesigns them. Embedding is read-only. Use existing loading, error and disabled states; no new styles. Enable requires a validated main choice; Off remains available during a connection failure.

```mermaid
flowchart LR
  A[AI Settings] --> B{Connection type}
  B -->|API| C[Use existing endpoint and credential forms]
  B -->|Subscription| D[Sign in in browser]
  D --> E{Verified and not a duplicate?}
  E -->|No| X[Show failure or duplicate]
  E -->|Yes| F{Different account on re-login?}
  F -->|No| G[Connect account]
  F -->|Yes| H[Confirm replacement or cancel]
  H -->|Confirm| G
  H -->|Cancel| K[Keep connection unchanged]
  C --> I[Choose main and exceptions]
  G --> I
  I --> J[Turn AI on]
```

### Visible wording

Keep unchanged endpoint, credential, generic status, retry and usage copy. The paid-plan hint belongs only to the subscription tab. General error wording is provider-neutral.

| Today | After |
|---|---|
| `Claude Team` tab/heading; `Claude Team connection`; `Connect Claude Team` | `Subscriptions`; `Subscription connection`; `Add subscription` |
| — | `Claude subscription` (kind); `Sign in`; `Sign in again` |
| `Sign in to Claude Code with the intended Team account. Accomplice does not ask for your credentials.` | `Sign in using your browser. Accomplice does not ask for your password.` |
| `Check connection`; `Checking…` | Keep for recheck. Login uses `Waiting for sign-in… You need a paid Claude plan.` |
| — | `Cancel sign-in`; `Sign-in timed out. Try signing in again.`; `Could not sign in. Try signing in again.` |
| — | `Confirm account`; `Use {account} instead? Accomplice will send messages to this account.`; `Cancel`; `This account is already connected.` |
| `Runtime observation · {date} · {account} · Claude Code {version} · Agent SDK {version}` | Remove. |
| `The pinned runtime did not verify a Team account and model list.` | `This program version is not supported.` or `Accomplice could not verify this account.`, according to evidence. |
| `Checked model`; `Exact model`; `Select checked model`; seat `Select model` | Remove. |
| `Selected: Claude Team · {account} · {model}` | `{account}` |
| `Connected — dispatch off`; `Ready to enable`; `Enabled` | `Connected`; show the global switch in Routing. |
| `Accomplice couldn't connect to the Claude Team session.` | `Accomplice couldn't connect to this account.` |
| `Sign in again if needed, and check the same account, model, and runtime before resuming.` | `Check this connection or sign in again.` |
| `No request was sent. Check the same connection, then resume.` | `No request was sent. Check this connection and try again.` |
| `A prior request may have been sent. Accomplice is keeping this check for your review, even if you change its route.` | `A request may have been sent. Accomplice is keeping this check for review.` (connected identity/billing hold only) |
| `Dispatch waits for a new check of the same account, model, and runtime.` | `Accomplice will check the connection before sending again.` |
| `Review the account or billing path independently. Signing in again cannot clear this pause.` | `Review the account and billing settings before continuing. Signing in again does not clear this hold.` |
| `I reviewed the account and billing settings.`; `Resume`; `Resume Claude Team tasks` | Keep checkbox copy; `Acknowledge and resume`; `Review held request`. |
| — | `The request may have been sent. A retry may use your allowance again.`; `The request stays in history. Accomplice could not safely retry the original check.` |
| `This profile does not match the checked seat, model, and runtime.` | Remove. |
| `The runtime does not yet verify isolation and the checked account through submission.` | `This connection cannot safely send this check.` |
| `Required input and completion controls are not verified for this recipe and limit.` | `This model cannot use the selected limits for this check.` |
| `The runtime cannot preserve the explicit effort or thinking settings.` | `This model cannot use the selected effort or thinking settings.` |
| `Partially compatible.`; `Waiting: {recipe labels}.`; `Tasks to enable or resume`; `{task} — {profile}` in grant chooser/confirmation; `No compatible tasks selected in Routing.`; `Enabled tasks: {tasks}.`; `This task is not enabled.` | Remove. |
| `Enable`; `Disable`; `Enable Claude Team tasks` | `Turn AI on`; `Turn AI off`; `Turn AI on`. |
| `Claude Team · {account} · {model}` in enable/review; `Claude Team · {account} · {model}. Dispatch stays off.` in seat selection | Remove. |
| `Background work can begin on these tasks.` | `Send checks to the providers you chose?` |
| — | `AI is on.`; `AI is off. Your model choices are saved.` |
| `Disconnect Claude Team`; `Confirm Claude Team change` | `Disconnect provider`; `Confirm connection change`. |
| `Unfinished work will wait. You will stay signed in to Claude Code.` | `Checks that use this provider will follow the main model. If it supplies the main model, AI will turn off. Your usual sign-in is not affected.` |
| `Review Claude Team`; `Retry Claude Team settings` | `Review connection`; `Retry`. |
| `Loading Claude Team settings…`; `Claude Team settings are unavailable.` | `Loading subscriptions…`; `Subscriptions are unavailable.` |
| `Endpoint`; `Select endpoint`; `Claude Team` in the profile target picker; `Exact model: {model}. Select the checked seat in Claude Team settings.` | `Provider`; `Select provider`; `{provider name}`; remove the exact-model prompt. |
| — | `Enter model name`; `Main model`; `Choose a main model`; `Use main model`; `Different models`. |
| — | `This subscription model's limits are not verified. Long checks may wait for a model that accepts more input.` (Claude fallback only) |
| `Claude Team isn't turned on for this check.` | `AI is off.` when set up but off. For missing setup, use the next row. |
| — | `This check is waiting for AI setup.`; `Connect a provider, choose a model, and turn on AI in AI Settings.` After setup clears but an old setup wait is still scheduled: `This check was waiting for AI setup.` with the existing retry hint. |
| — | `The request may have been sent.` for `send-unknown`, with the current setup or retry hint, not a review prompt. |
| `Claude Team didn't match the session or billing Accomplice expected.`; `Review Claude Team settings to continue this check.` | `The account or billing settings need review.`; `Review the connection in AI Settings to continue this check.` |
| Existing longer-conversation/content and longer-answer/raise-output-limit hints | Keep; choose by size evidence and whether the cap can be raised, not provider kind. |
| `Claude Team submissions` | `Subscription submissions` |
| — | `Provider type`; `API provider`; `Loading models…`; `Models are unavailable`; `Clear main model`; column headings `Check` and `Model`; row names `Grouping`, `Details`, `Summary`, `Outcome`, `Topics`, `Attention`. |

## Technical changes

### Affected files

Line anchors are against `f036cd9`. R removes the active distinction; M moves behavior behind an adapter or writer policy; K keeps the stated function. Legacy encodings are read-only and never authorize sending.

| File | Lines and treatment |
|---|---|
| `apps/mac/src/ai/editors.tsx` | 63–66, 95–111, 174, 177–209, 218, 232 R: unified provider/model picker; 345–349 K: historical target rendering. |
| `apps/mac/src/ai/settings.tsx` | 329, 470, 482, 503, 551, 633–638 R: neutral routes/status; keep endpoint repair links. |
| `apps/mac/src/ai/incomplete-checks.tsx` | 33–53 and `nextStep`: add the new reasons and the setup and off copy; `row.team` branches R: neutral actions and size hints. |
| `apps/service/src/ai-broker.ts` | 64 R: one queued sender; 112 M: protocol output default. |
| `apps/service/src/ai-jobs.ts` | 434, 531, 554, 594, 1040, 1057, 1174, 1184, 1628, 1675 M: shared checks and health policy; 809 K: accounting; 1126, 1130, 1193–1195 R: addressed destination; 1390, 1557 R: neutral gates/reasons. |
| `apps/service/src/ai-runtime.ts` | 36, 204, 244, 273, 276, 285, 290, 434, 436, 689, 740 M: endpoint policy and fences. |
| `apps/service/src/ai-subscription.ts` | 57 R: model-selecting seat; 95–96 R: named permission/review labels; 146, 470, 606 M: addressed health/ledger; 523, 525, 531 R: neutral route fences; 348–360 R: binding allocation. |
| `apps/service/src/ai-check-retry.ts`; `schema/ai-check-retry.ts` | Replace saved reasons at schema 42–63 and update `changeRoute` at 536–541. Retry 19, 525, 578 R: singleton destination; 632 fix eligibility; 661, 705–708 M: addressed recovery. |
| `apps/service/src/ai-incomplete-checks.ts` | 108–142, 187–241 and response parse: update both item and ownerless projections and address their health joins. Keep access and owner proof. |
| `apps/service/src/ai-http.ts`; `ai-writer.ts` | HTTP 129, 218–272, 360; writer 63, 141 R: addressed actions, reads and timers. |
| `apps/service/src/claude-inspect.ts` | 36–75, 332–342, 378–381, 420, 453–462, 564–709 M: plan/guard evidence, full catalog and exact per-call model at launch, selection, init, stream, reply and usage. |
| `apps/service/src/claude-runtime.ts` | 257–296, 339–429, 532 M: addressed handoff, per-call model and separate account/runtime evidence; retain `prepare` and `submit`. |
| `apps/service/src/attention-evaluation.ts`; `grouping-maintenance.ts` | Evaluation 36–41, 86–120 M: manual adapter calls; maintenance 106–107, 131, 156, 186 M: normal handoff under installation lock. Update `packages/attention/src/evaluation-model.ts` scoring callers. |
| `apps/service/src/embeddings-worker.ts` | 82 K: historical remote metadata only. |
| `packages/ai/src/configuration.ts` | 175, 204, 287, 400, 404, 463, 475, 521, 581, 752, 790 R: seat checks/filters; 423, 684 M: credential fences; 576 K: historical endpoint references. |
| `packages/ai/src/embedding-space.ts`; `models.ts`; `readiness.ts` | Space 27 R: pinned local route; models 4 K: remote/local, 65 M: adapter limits; readiness 29 R: seat read, 31 K: local download. |
| `packages/ai/src/provider.ts`; `rates.ts` | Provider 189, 225, 280 M: protocol behavior; rates 54, 57–58 M: existing accounting evidence, no new prices. |
| `packages/ai/src/resolution.ts` | 75, 176–177, 208, 216–218 R: third active target and special provenance; 99–100, 197 K: remote/local via descriptor. |
| `packages/ai/src/subscription.ts`; `config.ts`; `schema.ts` | Subscription 6, 139 R: singleton/model-bound seat; config 71 K: remote, 82–83 K only for legacy decode; schema 151–152 K for history, add active connection-linked target. |
| `packages/attention/src/judgments.ts`; `packages/contract/src/ai/index.ts` | Judgments 181, 207 R: semantic route key; contract 55–84: add the new reasons and the `setup` and `off` conditions, and remove the old active fields; 200 K: remote/local; 221–222 R: active seat target. |
| `apps/service/src/database-worker.ts`; `claude-diagnostics.ts` | Worker 680 R: neutral reason; diagnostics 169 M: private adapter evidence. |

Remove active `claude-team` literals in editors, retry (including `subscription:claude-team`), jobs, subscription state, worker, config, resolution, contract and generated OpenAPI. Keep only migration/history inputs and tests for that history. Replace active singleton fixtures in `claude-team.test-support`, `source-outcome.test-support`, `ai-process`, subscription and diagnostics tests. Scan aliases, multiline branches, all tests and fixtures, SDK/OpenAPI and generated inventories before finishing.

### Changes

#### Records and routes

- `ai_connections` stores opaque ID, adapter kind, label, optional endpoint FK, state/version/generation, active binding, pause, availability/deadline and trial reference. No model. Keep address/protocol in `ai_endpoints` and private secret references in `ai_credentials`. One connection per active endpoint; disconnected IDs remain for history. Billing is `subscription`, `pay-as-you-go` or `unknown`.
- `ai_subscription_bindings` keeps the immutable integer PK and gains a connection FK and positive ordinal unique within that connection. Append confirmed account evidence or approved key generation and login-instance or secret reference on activation or replacement. Final bindings hold no model, program version or limits. `ai_subscription_calls` keeps its binding FK and gains indexed connection ID; enforce agreement. The writer allocates both IDs in the insert transaction: the next unused global surrogate above all retained IDs and the next ordinal within the connection, independently of state version.
- Keep `ai_profiles` and immutable `ai_profile_revisions`. New remote revisions target `{kind: 'remote', connectionId}` and hold exact model ID, type and settings. Preserve historic target encodings and FKs. Pin the actual revision and authorization at admission and keep provenance.
- `ai_language_settings` stores main profile, Enable and version. `ai_check_routes` keys `(check_kind, step_key)` and stores effective profile FK (nullable in setup), follow/override and version. Update followers atomically when main changes; an override equal to main stays explicit. Route grouping (including cut/split), details, summary, outcome, topics and all three attention kinds independently so every recipe can choose its own model. `ai-check-kind.ts` maps `ask-generation` to `new-requests`, `ask-reply` to `answered-requests` and rules to `attention`. Keep usage families. The service does not know the Settings groups. Keep pinned local Search in `ai_routes`.
- Each registered step declares its required model type and output codec. Validate type on edit. Language and embedding are current. A later yes/no-with-confidence type can supply its codec, and a later check can register multiple steps, without a sender branch. Build neither extension now.

#### Prepare, permit, send and recover

```mermaid
sequenceDiagram
  participant J as Jobs producer
  participant B as Broker
  participant W as Writer
  participant A as Adapter
  J->>B: Dispatch resolved step
  B->>W: aiInspect
  B->>A: prepare without inference
  A-->>B: Ready or stop
  B->>W: aiBegin: commit ledger and sending
  W-->>B: Fenced permit
  B->>A: Ready.send once
  A-->>B: Answer or delivery evidence
  B->>W: settleDispatch
  W-->>J: Validated value or wait/retry
```

1. `AiJobs.generateStructured` uses `resolveCheckStep`; the broker calls `AiDispatchWriter.inspect` via `aiInspect`. Keep lease, access and input proof. The writer returns a plain descriptor over IPC; the HTTP side selects an adapter from a registry. Only the adapter handles sign-in, versions, catalog, limits and account observation. Secrets and live handles stay out of IPC.
2. `adapter.prepare` returns a neutral stop or single-use `Ready`: measured size, unit, exactness, limits, account evidence, `send()` and idempotent `close()`. Claude wraps `ClaudeRuntime.prepare` and `ClaudeSeat.submit`. API prepare loads the approved private slot, verifies available account evidence and measures the payload prepared for transport. Where account lookup is unavailable, fence the approved address and key generation instead. Report capabilities for listing, exact measurement and hard answer caps. An uncapped adapter can send with local response byte/time guards, not a pretend answer cap.
3. `AiDispatchWriter.begin` via `aiBegin` rechecks Enable/main, route/revision, binding/generation, account evidence, health, limits, access, input and lease. Commit usage/budget reservations, ledger `possible` and retry `sending` together, then issue a short-lived permit. Serialize actual transport invocation or prompt release with Off, route/key/account edits and disconnect. Revoke unconsumed permits and close unused handles before acknowledging an invalidating edit; check expiry and cancellation at release. A signed-out or changed session before release sends nothing; never reopen or fall back to another session inside `send`. Missing commit acknowledgement is not proof of no send.
4. `settleDispatch` records delivery evidence and usage, validates structured output and keeps conditional publication. A proved pre-send withdrawal does not count as a send. Invoked work can settle usage but cannot publish under revoked authorization. `AiCheckRetries` keeps the prompt retry, then 1, 2, 4, 8, 16 and 24 hour delays. Reconstruct requests from authorized current records and existing recipe-owner proof, not saved prompt bytes. Only an explicit route edit or disconnect may change the successor's destination, after ownership ends and its retry floor is met.

Keep API `ai_endpoint_runtime` with existing probes, and subscription inspection followed by one real trial. Both expose `connectionStatus` and `recoverConnection`; rewriting either is unnecessary. Any background inference probe uses the same switch and permit. Login and listing alone do not clear runtime pauses.

| Singleton today | Replacement |
|---|---|
| Constant `ai_subscription` row, PK from state version, `snapshot().team` | Addressed snapshot, allocator, generation, pause and availability. |
| `teamDestination`, including `ai-jobs.ts:1195` and `ai-subscription.ts:146,470` | Connection ID in retry, ledger, diagnostic and wake keys. |
| `possiblySent`; `heldLogicalInputs`; disconnect and resume | Detect orphans by connection. Index held incidents by connection/binding and exact input. Resume only the incident; disconnect only the connection. |
| `ClaudeHandoff.#closedGeneration`, `#active`, `cancel()` and shared tail | Per-connection ownership, active set, closed generation and serialization; revoke one route/connection or all uninvoked language sends on Off. |
| `#teamTimer`, `#scheduleTeamCheck`, `#recoverSubscription`, `availability.trialCall` | One timer and one trial/probe ticket per connection; restore deadlines, ignore stale generations. |
| Storage holds; `GET` and `POST /v1/ai/subscription` | Hold affected connection when known; unavailable writer blocks all permits. Replace singleton actions with ID-addressed actions. |

**Unknown send scope.** A live `possible` owner excludes duplicate attempts for its exact input, not other checks on that connection; normal capacity and health still apply. An ownerless `possible` row blocks **all new admission on its connection** until recovery proves the owner is gone and settles the row. Once settled unknown, **only its exact input** waits for its retry, even at 24 hours. Keep the separate health policy: for subscriptions, two distinct logical owners failing within the existing five-minute window can pause the connection. Connected identity/billing review is separate. None of these cases holds unrelated connections. No overlapping local owners; a retry can spend allowance again, so do not promise exactly-once remote delivery.

**Off and restart.** Off parks prepares and keeps choices, health and deadlines. Enable wakes eligible producers, retry drains and recovery timers. In `#drain`, test step, route, access, binding and health eligibility before choosing the two due rows; skipped rows take no slot. Read availability independently of Enable and re-arm overdue timers on Enable. Restart before commit is known not sent; after commit reconcile ownerless sends as above unless stronger evidence exists. Do not open admission before required settlement is durable.

**Direct callers.** Grouping maintenance uses the broker/writer under its existing installation lock, preserving admitted inputs, bounded repair and maintenance usage. An unknown without a replayable job stays in history; explicit rerun respects its floor. Keep `attention:evaluate` as an explicitly invoked, read-only lab command, not a background check or ledger entry. Preserve live API-key and injected scoring, pacing, admitted inputs and validation. Use adapter prepare/send/close and recheck captured route and binding before send and before accepting a score. Ask generation uses `new-requests`, unstructured rules use `attention`, topic assignment uses `topics`; the command does not score `answered-requests`. Missing required route/key leaves the case unscored, without fallback. Include applicable route identities in the private cache key. Keep `--formal-only` call-free. The switch applies to service work and maintenance, not invocation of the separate lab command.

#### Account evidence and result reuse

For Claude, match normalized CLI email plus exact CLI organization ID, corroborating SDK email and organization against the current CLI observation. Display organization, optional account IDs, plan, program/SDK versions, catalog and limits are not identity. Missing evidence is `account-unverified`; a different verified tuple is `account-changed`. Supported version or limit changes keep confirmation and results. Unsupported versions stop as `version-unsupported`. Replace whole-observation comparisons in `claude-runtime.ts` and `ai-jobs.ts` with field-specific checks; `currentSubscription` looks up the immutable binding ID rather than comparing two copies as text.

Hash canonical JSON `["route-model-v1", providerKindKey, modelType, exactModelId]` with SHA-256 for reuse. A subscription's key is adapter kind, not account, organization or connection. An API provider's key includes protocol and normalized base address, including the gateway path; reject userinfo/query/fragment. Different gateways differ; same-model subscriptions of one kind or replaced keys at the same address share identity. Binding, revision, limits, Enable and screen grouping are not inputs. This key never authorizes sending.

| Existing comparison | Treatment |
|---|---|
| `judgments.ts:174–218,1038,1361,1804,1999`; `asks/coordinator.ts:297–305,1340,1363` | Use semantic identity for the producing step, including replies; keep input, generation and access evidence. |
| `conversations/src/generated/jobs.ts:481,500,521–522,621`; `lifecycle/src/outcome-job.ts:157,338`; `lifecycle/src/lifecycle.ts:423`; `properties/src/evidence.ts:32–55` | Use semantic identity in recipe fingerprints; retain recipe version, prompt, references and witnesses. |
| `asks/coordinator.ts:1462–1463`; `generated/jobs.ts:574–575`; `outcome-job.ts:273–274` | Keep strict execution/publication fences. |
| `ai-jobs`, `ai-subscription`, `ai-writer`, worker/runtime edit fences, Mac profile comparisons, `ai/configuration`, `ai/resolution`, `ai/usage`, `ai-recover-dead`, embedding adoption | Keep exact lookup, edit conflicts, usage and historical attribution; do not join on the reuse hash. |

No blanket refresh on reset or first selection. Reuse legacy results in ordinary evaluation only if immutable provenance proves equivalent provider/model and unchanged recipe/input, including reconstruction of the old fingerprint where needed. Do not infer a historical address from an edited endpoint. Keep unprovable results where ordinarily displayable and allow one ordinary eligible recheck that records the new identity. Changing the model follows ordinary generation rules, not a sweep.

#### Model discovery and limits

Save `ai_connection_models` by `(connection_id, type, model_id)` with source, capabilities, binding and catalog version. Refresh on activation, request or read after 24 hours, one refresh per connection. Exhaust pages within 100 pages, 10,000 distinct entries, 4 MiB decoded and 30 seconds. Reject cyclic, cross-origin, malformed or over-bound paging. Replace only with a complete current-binding catalog. Failure keeps the prior list stale; do not use a previous account's catalog for validation. No-list adapters accept up to 100 typed names of at most 256 bytes each, with type. A broken listing is not no-list mode. Validate without inference before Enable.

Claude uses `supportedModels()` without sending a prompt and publishes every valid model, not only `claudeCandidate`. Key the saved list on `resolvedModel`, or `value` when it is absent, and keep one row for each model: in a real listing, `default` and `opus` both resolved to `claude-opus-5-5`. Test that duplicate entries save as one row. Use the prepared call's exact model at launch, require it in the session model list, acknowledge it with `setModel`, and compare initialization, stream, reply and usage with that same ID. A wrong model before release stops the step; after release discard the answer and record delivery/usage as evidenced. Use a neutral model/protocol error, not an account or billing review without independent evidence.

Claude's 64 KiB guard is operational, not a verified token window for any model. With unverified limits, compare 65,536 against UTF-8 bytes of prepared prompt including schema/instructions, plus 4,096 framing and the recipe's answer allowance. Apply a smaller verified comparable limit when known. Report inexact measurement and show the notice only for this fallback. Test recipe boundaries for outcome, details/summary, grouping pair/cut/split, new/answered requests, rules and topics. API keys have **no** app input ceiling: stop only on applicable provider limits in comparable units. Verify a 300,000-character no-limit request reaches fake transport and a smaller comparable limit prevents transport. Oversize is `input-too-long` for that step, not a connection failure.

#### Sign-in, stops and disconnect

Use owner-only `0700` directories under service data, separate per connection and candidate attempt. Set the service-generated `CLAUDE_CONFIG_DIR` for login/status/inference/logout, never the usual directory. A private helper can outlive the service long enough to terminate and reap its child. Cancel, parent-pipe closure or a five-minute deadline ends login; five minutes allows browser interaction while bounding silent unpaid-plan waits. Poll safe progress. On restart invalidate candidates; prove helper exit by a control handle or completion record before cleanup, not a recycled PID. Never receive passwords or auth codes.

A successful first verified sign-in activates without a second dialog. Matching re-login promotes the candidate with a version fence. Only changed re-login asks for explicit confirmation. The candidate waits in its own directory; Cancel/refusal leaves the active binding unchanged. Check duplicate identities at inspection and in the activation transaction. Candidates cannot send. API adapters use available account evidence and may detect same-key reuse privately; different keys do not prove distinct accounts.

Widen `cliAccount` and `sdkAccount` to first-party paid auth with no fallback key. Accept Pro, Max, Team, Enterprise and other plans with affirmative paid evidence. Team requires the exact pinned guard; other paid plans may show that guard or affirmative evidence of no plugins. Apply the policy at inspection/reload and initialization. Keep zero unexpected extensions, tools, commands, MCP, skills, hooks, errors and held reloads. Missing/conflicting evidence fails closed. Hand tests with Claude Code 2.1.328, Agent SDK 0.3.346 and a Team plan covered isolated login, status and logout, and getting ready from a separate signed-in directory: every check passed in about two seconds with no prompt sent. An empty directory failed the account check and did not fall back to the usual sign-in. Not yet tested for real: sending from a separate directory, two accounts at once, Pro and Max plans, and selecting any model except Haiku.

| Stop | Scope and wake | Saved reason |
|---|---|---|
| AI setup missing | Affected language steps. Owner connects/validates a provider and chooses a model; configuration commit wakes eligible work once AI is on. Keep any retry floor. | `needs-setup`; do not overwrite underlying `send-unknown` evidence. |
| AI is off | All language steps, when setup is complete. Owner turns AI on; keep any retry floor. | Condition `off`. Keep the saved reason. |
| Signed out | Connection; owner restores matching sign-in and validation. | `sign-in-required` |
| Different or unverified account | Connection; restore confirmed account, confirm replacement or recheck missing evidence. | `account-changed` / `account-unverified` |
| Over allowance | Connection; automatic quota timer and trial/probe. | `allowance-reached` |
| Not answering | Connection when health policy trips; automatic backoff/recovery. | `not-responding` |
| Unsupported version/isolation | Connection; owner updates/rechecks without clearing confirmation. | `version-unsupported` / `isolation-unverified` |
| Rejected key | Connection; restore access or replace key and revalidate. | `key-rejected` |
| Unknown send | Live: duplicate input only. Ownerless: connection until settled. Settled: exact input until automatic retry floor. Connected identity/billing review requires acknowledgement. | `send-unknown` / `review-required` |
| Storage error | Known destination, otherwise all new permits; resume after durable write/reconciliation. | `storage-unavailable` |
| Restart | Affected attempts; retry preparation if not sent, otherwise reconcile and rebuild timers. | `service-stopped` |

Connected `review-hold` requires current version, incident ID/generation, explicit acknowledgement, ended ownership and fresh supported matching evidence newer than the incident. `Check connection` runs `recheck`; it cannot start login, confirm an account, acknowledge review or bypass Enable. Review settles only that incident as indeterminate unless better evidence exists; discard suspect output and preserve usage/floors. Reject stale/live review; replay receipts idempotently. Without a safe carrier, keep history and let ordinary producers schedule from current records.

Disconnect closes admission and changes its overrides to followers. If it supplied main, clear main and turn AI off; keep unrelated choices. Invoked work can settle usage but not publish. After ownership ends, settle unresolved `possible`/`held` rows as unknown unless better evidence exists. Keep retry phase and floor without carrying review forward. Successors follow main or wait for setup, never the disconnected login. Remove only its isolated login, retain saved API keys and show no archived review actions.

#### Migration 0049

`0048_slack_emoji_artwork.sql` is the latest baseline migration. Add **48 only** to `priorBrowseSchemas` in `apps/service/src/browse-preparation.ts`. Use one deterministic transaction with no clocks or random values. Keep immutable IDs and restore immutability constraints if a table rebuild is needed.

| Tables | Treatment |
|---|---|
| New `ai_connections`, `ai_language_settings`, `ai_check_routes`, `ai_connection_models` | Seed Off, null main and unconfigured followers. No active import or suggested model. Give legacy singleton bindings a deterministic disconnected history connection if any exist. |
| `ai_subscription_bindings`, `ai_subscription_calls` | Keep IDs/FKs. Backfill old positive revisions as ordinals and link calls via binding; index/enforce agreement. Settle old unresolved possible/held calls unknown, not reviewable. |
| `ai_subscription`, `ai_routes`, `ai_target_checks` | Clear singleton settings and language assignments/validation. Retain pinned embedding route and validation. Remove the singleton writers. |
| `ai_profiles`, `ai_profile_revisions`, `ai_endpoints`, `ai_credentials` | Rebuild `ai_profile_revisions` so its `ai_revision_target_ref` check also accepts a remote target with a `connectionId` and no `endpointId`; keep accepting the old shapes. New connection-linked revisions leave `endpoint_id` empty, because the connection holds the endpoint. Restore its indexes, FKs and any immutability triggers. Keep historical rows/FKs; retire reset language configuration from active lists and dispatch. Leave Keychain untouched. |
| `ai_endpoint_runtime`, `ai_timeout_diagnostics` | Clear obsolete remote health/diagnostic links, retain local work. |
| `ai_usage`, `ai_input_budgets`, `ai_job_resolutions`, `ai_check_retry`, `jobs` | Keep provenance, usage, budgets, carrier and owner proof. Retire interrupted ownership and obsolete pins; release unsettled reservations once. Preserve known outcomes and deadlines. For unresolved sends missing a deadline, use recorded send evidence and phase or wait for setup then use prompt retry if evidence is unavailable. For outstanding work translate `team-permission` to `needs-setup` and `team-review` to `send-unknown`, with no surviving review gate. Do not re-drive terminal work. Resume authorized inputs without duplicating carriers. |
| `ai_dead_audit`, `ai_dead_dispositions`, `embedding_spaces`, `ai_embedding_space_members`, embedding entries/support/rebuilds/targets, topic embedding versions, vectors and other domain tables | Unchanged, including messages, conversations and generated results. Verify FKs and historical reads. No embedding rebuild. |

**Bindings.** Allocate the binding ID and its ordinal in the writer transaction, and save the ID as the connection's active binding. New work never uses a history connection. A retained revision 2 cannot collide on reconnect.

**Incomplete checks.** Replace `team-permission` and `team-review` with `needs-setup` and `send-unknown` in storage, the contract, the SDK and the Mac maps. In both projections, work out setup from the main model, the check's choice and the switch, not from the saved reason alone:

- `setup` means a provider or model is missing. It wins over `off`. Its reason is `needs-setup`, unless a saved `send-unknown` should be shown.
- `off` means setup is complete and AI is off. The Mac app shows `AI is off.`, after `The request may have been sent.` when the saved reason is `send-unknown`.
- Once setup is valid and AI is on, a waiting row shows its normal due or health condition, even if its saved reason is `needs-setup`.

Keep terminal, storage and active connected-review precedence. Showing setup or off does not change the saved retry floor. In `changeRoute`, preserve unknown evidence, phase and deadline, clear stale diagnostics and batch membership, and re-evaluate setup against the replacement. A ready route is not a reason to label an unknown send `connection`, request review or send before its floor. Keep existing access and carrier-proof checks for both projections.

#### API contract

Use authenticated typed REST under `/v1/ai`, with version fences and mutation receipts. Keep endpoint and credential forms on shared writer operations. A shared-credential edit fences every referencing connection; connection-scoped replacement stages its own private reference. Keep atomic Keychain activation and form replay.

| Route | Contract |
|---|---|
| `GET /connections`, `GET /connections/:id` | ID, kind, name, safe login label/state, neutral status/reason, next action/deadline, version, billing, capabilities, current candidate/review summary. No archived reviews, paths or secrets. |
| `POST /connections` | Create subscription setup or a validated API address/protocol with private key input or credential reference. Creation alone permits no send. |
| `POST /connections/:id/actions` | `start-sign-in`, `sign-in-again`, `confirm-account`, `cancel-sign-in`, `recheck`, `review-hold`, `replace-key`, `edit-connection`, `edit-typed-models`, `refresh-models`, `disconnect`. Use attempt/incident IDs where applicable. Async actions return accepted and pollable state. |
| `GET /models` | One or all active connections; paged IDs/types, source, capabilities and freshness. |
| `GET /configuration`, `PATCH /configuration` | Main, Enable, effective choice and follow/override per registered step. Atomic edits; clear-main forces Off; no embedding writes. |
| `GET`, `POST /credentials`; `PUT /credentials/:id`; `GET`, `POST /endpoints`; `PUT /endpoints/:id`; `POST /endpoints/:id/test` | Keep existing forms and contracts; share writer operations and project endpoint state from its connection. |
| `GET`, `POST /subscription`; `/catalog/profiles` and its revision list; `GET /routes`, `PUT /routes/:task` | Remove. |
| `GET`, `POST /profiles`; `PUT /profiles/:id`; `GET /profiles/:id/revisions` | Unified active language profiles and readable historic revisions, including old subscription targets. Only active language profiles can be written. |
| `GET /readiness`, `/incomplete-checks`, `/embedding-spaces`, `/embeddings/status`, `/usage` | Readiness by step plus local Search; neutral incomplete-check fields for both projections. Keep embedding/history reads and usage by task/revision. |

Limit active/setup connections to 32; return at most one candidate and one current incident per connection. Pages max 100, incomplete checks max 25. Ownerless summaries keep today's one entry for each check, reason and condition, with no maximum. Fixed step lists are bounded by the registry. Paginate history and avoid unbounded nested catalogs. Validate types, references, URLs and secrets server-side; keep loopback and secret guards. Use 400 malformed, 401/403 unauthorized, 404 missing, 409 stale/conflicting receipt or duplicate, 422 unsupported action/input, 503 unavailable storage. Log safe states and opaque IDs, not content, email, keys or raw login output.

#### Follow-on boundaries

| Codex subscription on paper | Evidence |
|---|---|
| Own binding and prepare/send interface | Known design fit; actual auth/isolation unverified. |
| Lists models | Guess from brief. |
| Inexact measure and no hard answer cap | Guess from brief; interface accepts both. |

#108 can use billing mode and measured size in `aiBegin` after prepare and before durable `sending`. #88 can use preparing/ready, `sending`, retry `waiting`/`released`/`stopped` and settled outcomes without selecting held work. A combined `run` loses the pre-send measurement and authorization checkpoint. Build neither follow-on. Propose later concept wording: one switch and connection-specific repair in `ux`; stored-result validity independent of dispatch readiness in `attention`.

### Verification

Test an ownerless check that waits for two different reasons. Use invented data, fake adapters and fake `claude`, injected clocks and explicit barriers. No sleeps, live inference, browser login or Keychain access. Stop each of two same-kind subscriptions and an API connection in turn. Hold orphan recovery at a barrier: a different check on that connection waits while both others send; after settlement it sends while the original waits for retry. Separately verify live-owner admission and the two-owner health rule. Crash before and after `sending`; toggle Off after prepare/before permit; change route/account after permit/before release. No concurrent duplicate, lost eligible obligation or unconfirmed send.

Cover account, supported/unsupported version and limit changes; first and replacement login, duplicate, cancel/refusal, timeout, unpaid and restart; paid-plan/guard fixtures; both pause bugs; catalog failures; review and disconnect. A new-ID adapter with no version, no list, no cap and inexact size runs without sender changes. Test reuse after re-login, key rotation, Off/On, identical revision and grouped saves, plus equivalent and unprovable legacy provenance. Use different models for manual asks, rules and topics; assert adapter selection and cache invalidation.

CI checks emitted writer/SDK IPC, restart and schema-48 upgrade including strict incomplete-check reads, installed transport where covered, and Settings browser behavior. Keep existing CI placement and 600-second shard limits. Prefer focused unit/in-process tests. Fakes cannot qualify real login, isolated live inference, concurrent real accounts, non-Team plan behavior or selecting a real model other than Haiku. No implementation checks ran during authoring. Run `pnpm verify` before reporting implementation done and identify unrun groups.

## Task list

The app and its tests may be broken between stages. No stage keeps an old setting, route or sending branch alive for a later one. Each stage ends with its listed result, checked by tests that set AI up the way the owner does, through the API.

- [ ] **Stage 1: Connections and model settings**
  - Migration 0049, connections, bindings, saved model lists, the main model, a choice for each check, the switch and result identity. Remove the per-task language routes, the per-task grant and the singleton subscription settings, along with the code that reads them.
  - **Result**: A schema-48 database with usage, vectors, waiting checks, bindings and a held call opens with AI off and no language setup, and keeps its history, retry floors and links. Every read of "which model runs this check" goes through one function with no fallback. The `packages/ai` and store tests pass.
- [ ] **Stage 2: One sending path**
  - One prepare, permit, send and settle path for the queue, API keys, Claude subscriptions and grouping maintenance. Address retries, health, timers, holds and recovery by connection. Fix both pause bugs. Move `attention:evaluate` to the adapters, with live scoring kept. The configuration API is live, and first-run setup and the service tests use it.
  - **Result**: The service works again from end to end with fake providers. With two connections of one kind and one API key, stopping any one leaves the other two sending. Nothing is sent while AI is off, including after first-run setup. Turning AI off, or changing the model or connection, stops a check that has a permit but has not been released. Confirming the same account again leaves every choice working. A 300,000-character API request reaches fake transport, and a smaller comparable limit stops it. All service integration tests pass.
- [ ] **Stage 3: Separate Claude sign-ins**
  - An isolated folder for each connection; sign in, cancel, time limit, sign in again, confirm a different account, refuse a duplicate, disconnect and restart; the wider paid plans.
  - **Result**: First sign-in connects without a second question. Only signing in again with a different account asks. Cancel, refusal, timeout and restart keep the old sign-in and stop the helper. Two fake accounts use different folders. An unpaid account, or missing or unexpected plugin evidence, cannot send.
- [ ] **Stage 4: Settings**
  - The connection, model and configuration APIs in full; the existing Settings pages on them; typed model names; the approved wording.
  - **Result**: Every visible string matches the wording table or existing copy. Grouping is one row that sets all its steps, and Attention is one row. A failed refresh keeps the earlier list. Mac and browser tests cover the new controls.
- [ ] **Stage 5: Finish**
  - Remove what is left of the old names and routes, update `context-agent/wiki/ai.md`, `code-map.md` and the `claude-team-*` decision records, and run the full checks.
  - **Result**: A scan finds no active `claude-team` identifiers, singleton state or unused old routes. `pnpm verify` passes for every group that can run, and the full integration set passes.
