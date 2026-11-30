---
created: 2026-11-29
last_updated: 2026-11-30
status: complete
issue: 7
specced_by: autocatalyst
---
# Configure AI providers, profiles, and task routing

## What

Accomplice lets users choose where each AI task runs, which model it uses, and what settings it uses. Settings › AI shows what is ready and what needs attention. Users can enter or replace a provider key but cannot read it back.

Work waits when its task needs setup and resumes when the route is ready. Accomplice records what produced each result and shows usage by task or model configuration, distinguishing reported charges from estimates and unknown costs.

## Why

Users need to choose where conversation data goes and understand what routine AI work costs. They should be able to change those choices without editing code, see why work is waiting, and switch models without rewriting the history of earlier results or losing unfinished work.

## Personas

- **Priya: product manager** — Sets up AI on her Mac and wants to see what is waiting for her and what it costs to run.
- **Enzo: engineering manager** — Uses a company gateway and wants to switch models without altering results his team already relies on.

See the [product personas](../app.md#personas).

## Narratives

### Priya gets a waiting task running

Priya opens Settings › AI on a fresh install. All seven tasks have default profiles. The language tasks need a credential, and the local embedding runtime is not available in this build. A grouping judge job is waiting without spending attempts; the rest of Accomplice does not depend on it succeeding.

Priya enters an Anthropic key and tests the endpoint. With usable model IDs configured, the language routes become ready and the job runs. The key field is blank again. In Usage, Priya sees the call's tokens and a cost labeled Estimate, not a charge.

### Enzo changes where AI work runs

Enzo adds a company gateway, checks the connection, and routes summaries to a profile that uses it. A summary job that already started keeps its original revision while its original destination can still be used. If Enzo instead replaces that destination before a retry, the service preserves the unfinished summary work and resolves it against the current route. Completed summaries do not change.

Enzo also selects an embedding profile that requires a new space. Settings warns about the rebuild and asks him to confirm. Once saved, Settings distinguishes the space being built from any space still serving. #7 records the transition; #12 builds and promotes the space.

## User stories

**Get a waiting task running**

- Priya can see all tasks and their defaults before setting up a provider.
- Priya can distinguish missing credentials, missing model choices, and failed validation.
- Priya can enter or replace a key without retrieving it later.
- Priya can test a connection and fix a failure using a safe, specific reason.
- Priya can let waiting work resume without manually retrying each job.
- Priya can distinguish reported charges, estimates, and unknown costs.

**Change where AI work runs**

- Enzo can use a gateway that speaks either supported protocol.
- Enzo can choose different profiles for routine language tasks and summaries.
- Enzo can inspect previous profile revisions without changing them.
- Enzo can change a route without rewriting earlier results or changing the revision used by work already running against a usable target.
- Enzo can withdraw a destination without losing unfinished work or sending a new request to that destination.
- Enzo can see the effect of an embedding edit before saving and identify which space serves afterward.

## Goals

- Return exactly seven default routes on a fresh database. The six language routes are `needs-setup` / `missing-credential`; `embedding` is `invalid` / `runtime-unavailable` before #12. Replaying the seed preserves user changes.
- Demonstrate a synthetic grouping judge job parking without spending an attempt, resuming after a test key is saved, returning validated output with start-time provenance, and recording tokens and an estimate. The demo configures usable model IDs against a fake Anthropic provider before entering the key; shipped model placeholders are never sent to a provider.
- Verify that no response, stored configuration, worker message, captured log, or retained client state contains the test key.
- Verify that an unfinished job whose pinned destination is withdrawn produces its result after a replacement is ready, without another input trigger or a call to the withdrawn destination.
- Verify that switching from B to C while A serves discards B and keeps A serving, and that stale approval cannot replace C by accident.

## Non-goals

- #12 owns node-llama-cpp execution, the real local validator, checksum finalization, downloads, recipes, vector storage, rebuild execution, and promotion.
- #14–#19 own production prompts, output schemas, and task consumers. #7 proves the shared path with a synthetic schema and job.
- No third provider protocol, provider-account billing reconciliation, or prompt tuning for model changes.
- No plaintext HTTP to LAN or other non-loopback gateways. Use HTTPS to protect credentials and conversation data in transit. Credential-free OpenAI-compatible servers on literal loopback are the only production HTTP exception.
- No change to native service transport (#30), no regeneration of completed language values after configuration edits, and no public job administration API.

## Design spec

### User flows

```mermaid
flowchart TD
    Settings[Open Settings › AI] --> Routing[See each task and readiness reason]
    Routing --> Fix{What needs attention?}
    Fix -->|Credential or connection| Endpoint[Open Endpoints and credentials]
    Fix -->|Model or settings| Profile[Open Profiles and edit the model]
    Endpoint --> Save[Enter or replace key and save]
    Save --> Test[Test endpoint]
    Test -->|Failed| Explain[Show safe reason and next step]
    Explain --> Endpoint
    Test -->|Passed| Refresh[Refresh route readiness]
    Profile --> Refresh
    Refresh -->|Ready| Usage[Open Usage after the job runs]
    Refresh -->|Still waiting| Routing
```

```mermaid
flowchart TD
    Edit[Edit an embedding route, profile, or endpoint] --> Impact{What does the service report?}
    Impact -->|No active space change| Save[Save without a rebuild warning]
    Impact -->|Starts or cancels a build| Confirm[Show impact and ask for confirmation]
    Confirm -->|Cancel| Edit
    Confirm -->|Confirm| Check{Same configuration and impact?}
    Check -->|Yes| Spaces[Save and show serving and building status]
    Check -->|No| Refresh[Reload and review the updated impact]
    Refresh --> Edit
```

### Settings sections

- **Routing** is the initial tab. Each row shows task, profile, readiness, and a reason with a link to the relevant editor when the user can fix it. Filter profile choices by task kind. Count only `needs-setup` routes in the setup banner. The default embedding row says the runtime is unavailable and does not keep the banner visible when the language routes are ready. Invalid and pending-download rows keep their own notices.
- **Profiles** shows target, model, settings, current revision, and read-only history. Label placeholder models “Choose a model.” Show a rebuild warning for route, profile, or endpoint edits that start a build. Reverting to the serving space shows that it cancels the current build instead. Use the service's stated impact; after a conflict, reload affected values and require fresh confirmation. Before #12, explain that Building records the requested space, not running work. Do not show progress or a serving space that does not exist.
- **Endpoints and credentials** shows protocol, address, credential name, and last test result. Distinguish the endpoint connection result from per-profile findings. The masked key field starts blank and clears on submit or dismissal. On a lost reply, refresh status; if the user chooses to replay the same action, ask them to re-enter the same key. Disable duplicate submit while pending. For an HTTP loopback endpoint, disable the credential picker and require acknowledgment that calls to the local server are not encrypted.
- **Usage** has a date range and grouping selector (Task or Profile revision). Show input, output, and cache tokens where known. Show separate Reported charge, Estimate, and Unknown cost columns, with a count for unknown costs, a no-calls state, and a no-per-call-charge label for local inference.

Use the existing Settings entry and dialog patterns, keeping Appearance available. Use Radix tabs and dialogs, labeled fields, keyboard navigation, announced status changes, and focus returned to the initiating control. Use text as well as color. Show loading, unavailable, and retry states; do not present disconnected data as current. No new window or style tokens are needed.

## Tech spec

### Introduction and overview

Implement [ADR-006](../adrs/adr-006-ai-provider-configuration.md) with the space and fallback rules from [ADR-007](../adrs/adr-007-local-embeddings.md) and the [technical overview](../spec.md#ai-work). Reuse [persistence](../adrs/adr-004-persistence.md), [API and live updates](../adrs/adr-005-api-and-live-updates.md), the [worker](../adrs/adr-009-background-work.md), the [client stack](../adrs/adr-010-client-stack.md), and [Keychain activation](../adrs/adr-011-keychain-activation.md). Build on #2's storage and secret references, #3's jobs and change log, #4's SDK and receipts, and #5's Mac shell. Verify the service and SDK before adding Settings. #30 remains the dependency for proving native bundle transport.

A **task** is a fixed purpose and kind. A **profile revision** is an immutable snapshot of a model, target, and settings. An **embedding space** identifies compatible vectors; matching model names alone do not establish compatibility. **Readiness** says whether new work can start, not whether a rebuild has finished or a future call will succeed. A **job pin** records the first ready resolution of a logical job execution. An **obligation** is the unfinished work identified by the durable job key and its reference-only payload.

### System design and architecture

```mermaid
flowchart LR
    Mac[Mac Settings] -->|Typed SDK| Http[Service HTTP process]
    Http -->|Checked actions and reads| Writer[SQLite writer and jobs]
    Writer --> Store[(Configuration, jobs, spaces, usage and receipts)]
    Writer -->|Resolved target and permit| Broker[Service AI call broker]
    Http --> Broker
    Broker -->|Private reference| Keychain[(Keychain)]
    Broker -->|Provider SDK| Provider[Configured provider]
```

`packages/ai` owns the Drizzle definitions, validation, readiness, task resolution, adapters, rate calculation, and space registry. Compose them with the existing writer and `ManagedSecrets`. Keep Keychain reads and credential-bearing requests in the Keychain-owning process. Use a narrow broker for model jobs; no provider key crosses the writer protocol. The writer owns state transitions, validation, receipts, and usage. `packages/contract` has no internal-package imports: mirror the fixed task list at the wire boundary and test parity. The Mac imports only contract and SDK surfaces.

```mermaid
sequenceDiagram
    participant Job as Job worker
    participant DB as SQLite writer
    participant UI as Settings via SDK
    participant AI as Service AI broker
    participant P as Provider
    Job->>DB: Read not-ready route and park without spending an attempt
    UI->>AI: Save credential with action identity
    AI->>P: Check candidate credential and targets
    AI->>DB: Activate binding, update readiness, record receipt and unblock
    Job->>DB: Resolve ready route and pin revision
    Job->>AI: Call through per-endpoint pacing
    AI->>P: Request structured output
    P-->>AI: Output and usage
    AI->>DB: Finalize call usage
    AI-->>Job: Checked result and provenance
    Job->>DB: Publish under job guards
    UI->>DB: Read usage through the service API
```

```mermaid
sequenceDiagram
    participant J as Retrying job on R1
    participant W as SQLite writer
    participant S as Successor
    J->>W: Confirm pinned target was withdrawn before dispatch
    J->>W: Guarded commit carries forward unfinished work
    Note over W: Finish old execution and preserve or enqueue same-key successor atomically
    S->>W: Resolve current route without R1 pin
    alt Ready on R2
        S->>W: Pin R2, run and publish with R2 provenance
    else Not ready
        S->>W: Park by task without spending an attempt
        W-->>S: Make pending when route becomes ready
    end
```

### Detailed design

#### Tasks and defaults

Define `packages/ai/src/tasks.ts` and `defaults.ts`. Seed stable IDs with a conflict-safe store migration that does not overwrite user records or current pointers. Seed one `anthropic-messages` endpoint at `https://api.anthropic.com` with an empty credential slot, two language profiles, one local embedding profile, seven routes, and the first building space. Defaults are ordinary records after migration. Test parity with `defaults.ts`; migrations make no provider requests.

| Task | Kind | Default profile |
| --- | --- | --- |
| `grouping-judge` | language | fast |
| `conversation-properties` (title, state, mover, outcome, progress) | language | fast |
| `conversation-summary` | language | stronger |
| `outcome-evidence` | language | fast |
| `topic-assignment` | language | fast |
| `attention` (asks and unstructured rules) | language | fast |
| `embedding` | embedding | local |

Language model IDs are explicit owner-pending sentinels. They are valid seed values but cannot pass readiness. Until the owner chooses defaults, production setup requires real model IDs as well as a key. The fake-provider demo uses configurable IDs. The local profile targets `node-llama-cpp`, the full-precision `Qwen3-Embedding-0.6B-f16.gguf`, and dimension 1024. Reserve distinct versioned unit and topic recipe IDs for #12 and use an explicit pending checksum sentinel. #12 supplies the recipes and checksum and adopts them via a new revision without overwriting user-selected configuration.

#### Store and invariants

Define Drizzle tables in `packages/ai/src/schema.ts` and expose them through the store migration glob (`src/schema/*.ts`). Use caller-owned scopes or injected ports to keep the Nx graph acyclic. Use text IDs except existing numeric job IDs, integer UTC epoch milliseconds, checked enums, and strict schemas for JSON. Foreign keys restrict deletion of historical records. #7 adds no delete operations.

| Table | Columns and constraints |
| --- | --- |
| `ai_credentials` | `id` PK, `name`, unique managed `secret_ref`, monotonic `version`, nullable `last_validated_at_ms`, status `unchecked`, `valid`, `invalid`, or `missing`. Endpoint checks are authoritative when results differ. |
| `ai_endpoints` | `id` PK, `name`, checked `protocol`, normalized `base_address`, nullable credential FK, `allow_insecure_loopback`, monotonic `version`, nullable check time, status `unchecked`, `valid`, `invalid`, or `missing`, nullable typed reason. Index credential FK. |
| `ai_profiles` | `id` PK, fixed kind, `current_revision_id` FK scoped to the profile. Display name comes from the current revision. |
| `ai_profile_revisions` | `id` PK, profile FK, increasing `revision_number` unique per profile, `name`, `created_at_ms`, `model`, settings JSON, and one target. Remote: endpoint FK, snapshot of protocol, address, credential reference identity and transport mode, optional `pinnedModelVersion` for embeddings. Local: `node-llama-cpp`, file name and checksum. No active secret slot or bytes. Enforce immutability. |
| `ai_target_checks` | Revision FK as PK, checked endpoint and credential versions for remote targets or validator version for local, check time, typed status/reason. Check results can change without a revision edit. |
| `ai_routes` | Fixed task PK, profile FK, monotonic `version`. Service enforces completeness and task-kind match. |
| `ai_job_resolutions` | PK `(job_id, trigger_seq)` using the captured queue `lastTriggerSeq`; task, profile revision FK, first ready attempt ID, and resolution time. Pins the logical execution, not an attempt. Initially blocked claims have no pin. Keep historical pins independently of queue retention; a successor uses a new execution identity. |
| `embedding_spaces` | `id` PK, canonical `identity_key`, immutable defining revision FK, `created_at_ms`, status `serving`, `building`, `discarded`, or `retired`. Partial unique indexes allow at most one serving row and one building row. |
| `ai_embedding_space_members` | Revision FK as PK, indexed space FK. A revision belongs to at most one physical space. |
| `ai_usage` | Call ID PK, job ID, attempt ID, task, profile revision FK, endpoint FK (null for local), start and nullable finish times, outcome, nullable input/output/cache-read/cache-write tokens, cost kind `reported`, `estimate`, `unknown`, or `local-zero`, nullable amount in integer millionths of currency unit, currency code. Index time with task and with revision. |

Language settings include supported effort and thinking and a positive integer output limit when set. Embedding settings require positive integer dimension and both recipe IDs and reject language-only options. Profile edits append revisions and advance pointers. An endpoint execution change (protocol, address, credential association, or transport mode) also appends revisions to current profiles targeting it and rechecks them. A rename does not create revisions. Credential rotation preserves credential identity and does not move a profile or space. Redact internal secret references in public history.

#### Validation and readiness

1. Validate shape, references, task kind, target, and known settings before external I/O. Reject malformed or dangling references, wrong-kind routes, invalid local file references, Anthropic embedding targets, and explicit settings known to be unsupported. Use `models.ts` for capabilities and supplement it with provider model metadata where available. Do not silently omit explicit settings.
2. Test candidates on writes that select or change remote execution and on explicit tests. The endpoint test checks the connection and each current profile using it. Use authenticated provider model discovery where available to verify account access and operation support. Where facts are absent, mark them unverified and enforce known capabilities and inference checks. An unauthenticated health response is not proof of authentication. If needed, use bounded setup probes with synthetic input only; these are excluded from task inference usage. On approved credential-free HTTP loopback, check reachability and model facts; authentication is not applicable.
3. Hard validation failures leave configuration unchanged. Save structurally valid but incomplete configuration as `needs-setup`; a failed provider check can make it `invalid` so the user can fix or retest it. Use closed reasons including `unauthorized`, `unreachable`, `model-unavailable`, `operation-unsupported`, and `invalid-settings`, with fixed messages. Connection success is not profile readiness. A provider rejection is not a failed Accomplice login.
4. Check outside SQLite transactions and recheck the inspected versions at commit. Reject stale results rather than applying them to changed configuration. On rotation, validate the staged candidate against every referencing endpoint, then commit the ADR-011 binding, checks, configuration changes, readiness events, unblocks, and receipt together. Keychain stage failure leaves the old binding intact. Unassigned credentials remain unchecked until used.
5. Register `LocalTargetValidator` by runtime. Before enabling AI reads or job claims at startup, run #7's synchronous `node-llama-cpp` placeholder and establish `invalid` / `runtime-unavailable` for the default target. It reports runtime unavailability before checking the pending checksum. #12 replaces it with runtime, file, checksum, and settings validation. `pending-download` is only for a validator that reports a missing model file. Startup need not wait for a remote probe.

`readiness.ts` derives `needs-setup` for missing required credentials (including missing Keychain bytes), owner-pending model, or unchecked or stale validation; prioritize missing credentials on the seeded HTTPS endpoint. A checked failure is `invalid`; a confirmed missing local file is `pending-download`; a validated target without missing prerequisites is `ready`. Approved credential-free loopback does not require a key. Reconcile missing credentials and refresh remote checks without blocking non-AI work. An explicit inference-time configuration rejection updates readiness only for its inspected generation. A 429, 5xx, or timeout alone does not invalidate configuration.

Record `ai.readiness.changed` with task and closed status/reason codes in the transaction that changes readiness. On transition to `ready`, call `jobs.unblock(tx, 'needs-setup:route:' + task)` there. Settings reads the committed projection via SDK after mutations, on focus and reconnect, and on a five-second poll while open on a healthy connection. Do not expose the internal change log or add AI metadata to unrelated view streams.

#### Resolution, retries, and unfinished work

`resolveTask(task)` returns the current revision and endpoint or local runtime, or a typed not-ready result. The frozen provenance contains `task`, `profileId`, `revisionId`, `revisionNumber`, endpoint ID and protocol or local runtime, model, settings, and configured model version if present. For [property provenance](../concepts/properties.md#provenance), map `provider` to endpoint or runtime identity and `profileRevision` to the numeric revision. Task consumers still own access and input evidence.

On a claim with no pin, resolve the current route. If not ready, return #3's `blocked(reason)` with `needs-setup:route:<task>`. This includes invalid and pending-download routes, adds no public or durable job state, consumes no attempt, and schedules no retry. Surface the detailed reason through readiness. Use the durable unblock sequence to handle setup that commits between resolution and parking. Before the first call, verify the broker can use the resolved target and recheck if configuration changed before establishing the start. If the current binding is absent, record missing readiness for that generation and park without a call or pin.

Persist the first ready resolution before inference. Reuse its revision for every call, repair, and safe retry on the same `(job_id, trigger_seq)`. Changing a route or profile alone does not invalidate this pin, reroute an already-started job, or regenerate completed values. Use the pinned snapshot for publication and usage. An attempt ID identifies a try, not a new choice of model.

Before dispatching against a pin, check that its endpoint still has the same execution target and credential identity. A retry can use the active replacement key for the same binding and destination; it must never retain a retired slot or send a key to a changed address. An admitted request can settle with its captured target and key; the broker releases the key when that work settles. A later call, including a repair not yet dispatched, must pass the check again. Keep network I/O outside write transactions.

If a retry or next call finds the pinned destination withdrawn (execution target or credential association changed, or the bound key is missing), hand off the unfinished obligation instead of treating endpoint withdrawal as domain supersession:

1. Do not call the withdrawn target or publish an AI value for the old execution. Use #3's `commitIfCurrent` with the job's domain guards and a `continueWith` carrying the original reference-only job payload. In the writer transaction, recheck the observed withdrawal or missing-binding generation. Record applicable missing-credential readiness only if it still describes the current binding. If the evidence was stale and the pin is usable again, leave the work intact and resume the normal pinned path rather than handing off on stale evidence.
2. Commit completion of the old claim and creation of a fresh same-key successor together. If a newer pending same-key obligation already exists, #3 preserves it instead of overwriting it. The old pin stays as history, and no old payload replaces a newer trigger. A lost lease cannot complete or transfer the obligation; recovery rechecks it. Access withdrawal or actual domain supersession still follows the domain guards and does not require replay of unauthorized or obsolete work.
3. The successor starts with no inherited pin and resolves the current route. If ready, it calls and publishes with its own revision; otherwise it parks with the ordinary task reason and resumes on the readiness transition. No input edit, config-driven regeneration sweep, or manual retry is necessary. Only confirmed withdrawal takes this path; transient provider failures retain the original pin and the normal bounded retry policy.

A retry of the same execution inherits its pin. A refresh created by a `stale: true` publication, a normal `continueWith` continuation, and a withdrawal handoff all create or preserve a successor under #3; each successor has its own queue identity and resolves again. A checkpointed continuation resumes its saved progress rather than redoing completed batches. Consumers with space-bound checkpoints (#12) must validate that the checkpoint belongs to the resolved space before continuing; resuming a checkpoint never bypasses `acceptsResultFrom`. Publication still checks job ownership, access, domain supersession, and input freshness.

#### Embedding spaces and edit confirmation

`embedding-space.ts` compares canonical tuples of target kind, model, version or checksum, dimension, and both recipe IDs. Include file identity for provisional local pins. Equivalent remote tuples with the same explicit `pinnedModelVersion` can share a space across addresses. An unpinned remote tuple includes normalized address and protocol; changing address without the same explicit pin does not prove compatibility. Rotating or reassigning credentials alone keeps the space.

- Begin with one `building` space and no `serving` space. Record selection even for an unready profile; readiness does not promote a space.
- A revision equivalent to the building space joins it without restarting the build. Selecting an equivalent serving space keeps it serving and discards a superseded build if present. Any other identity preserves serving, discards the former build, and starts a new physical space.
- Never reassign a revision from a discarded or retired space. When reselecting it, append an activation revision with identical settings and a fresh ID and number. In one transaction advance the profile's `current_revision_id`, set the route and increment its version for the route write, and attach the new revision to the active space. Carry a check forward only for the identical target and matching check versions. The route response includes the actual activation revision ID, and profile and history reads agree. An editor holding the former `expectedRevisionId` gets `409 ai_edit_conflict`; if the editor wins first, reevaluate rather than activating a stale revision. Matching receipt replay creates no extra revision.
- `acceptsResultFrom(revisionId)` is true only for membership in a serving or building space. After A serving → B building → C building → B selected again, old B results remain rejected. #12 checks membership in its conditional commit, targets the correct space, writes to both active spaces when needed, and promotes only after coverage checks.
- Emit `embedding-space.changed` with safe IDs and statuses in the same transaction when the active registry selection or statuses change. #12 consumes it and reconciles from the registry on startup. Equivalent edits that leave the active spaces unchanged do not request a build.

For route, profile, or endpoint edits that start or cancel an embedding build, return `409 ai_embedding_confirmation_required` on a valid but unconfirmed request, with safe impact (`start-build` or `cancel-build`, affected space IDs, proposed profile/model) and an opaque `embeddingConfirmation`. Do not mutate records, call a provider, or write a receipt for this preview. After approval, submit the same edit with the token and a new action key. No-impact edits need no token.

Bind the token to the normalized candidate request excluding the token, the embedding route version, selected and proposed profiles' current revision IDs, relevant endpoint IDs and versions, serving and building IDs and statuses, and the computed identity and transition. Preview from one committed snapshot; validate the token and dependencies again in the final writer transaction after any required provider check. A stale token yields `409 ai_edit_conflict`, even if the route version matches or the new impact would no longer need confirmation. No part of that edit, revision, registry change, event, or receipt commits. Reload before seeking approval again.

#### Provider clients and accounting

Use `@anthropic-ai/sdk` in `clients/anthropic.ts` with the configured base address. Send supported effort via `output_config.effort`, adaptive thinking where supported, and Zod-derived JSON Schema via `output_config.format`. Use `openai` in `clients/openai-compatible.ts` with the configured base URL for Chat Completions and embeddings. Use `response_format` with JSON Schema when supported, otherwise use instructions plus Zod validation. Do not fall back on auth or network failures. Check embeddings for expected count, indices, finite components, and configured dimension.

`generateStructured(task, input, schema)` uses a caller-provided schema in process, never from REST. Validate with Zod before returning. Refusal, truncation, bad JSON, and schema failures cannot publish. Allow a bounded number of invalid-output repair calls (default one additional call), then fail the attempt. Disable implicit SDK retries. Use #3's `ctx.call` and `ProviderRetryAfter` for per-endpoint concurrency and backoff. Honor bounded `Retry-After` on 429; pacing waits release the slot and hold no transaction. A 429 does not trigger a schema repair. Treat 5xx and timeouts as transient; cross-attempt retries require an explicit safe-retry policy. Apply deadlines and cancellation.

Record one `ai_usage` row per inference request, including repairs and failed calls. Reserve the call ID after admission, immediately before dispatch; finalize observed usage and outcome separately from publication. Recover unfinished reservations as indeterminate with unknown cost. Do not infer zero or replay calls from the ledger. Pacing waits and setup checks are not task inference. #12 uses the same recorder for local inference at zero per-call charge.

Prefer a reported charge; otherwise use `rates.ts` when the model, counters, and endpoint pricing basis are known. Record estimates at call time. Normalize cache counters without double counting, keep currencies separate, and do not infer gateway prices from model names. Missing rates or required counters yield unknown cost. Record the rate source and as-of date in `context-agent/decisions/ai-rates.md`.

#### API and SDK

Publish strict Zod schemas under `packages/contract/src/ai/`, register them in the catalog and OpenAPI projection, and expose typed methods in `packages/sdk`. Paths below are relative to `/v1/ai`. List responses return `{ items: [...] }` unless specified. Order routes by task catalog, revision history newest first, and other records by ID. The relevant PUT operations accept optional `embeddingConfirmation` governed by the rules above.

| Method and path | Request | Success |
| --- | --- | --- |
| `GET /credentials` | None | `200` ID, name, version, key presence and check summary only |
| `POST /credentials` | `{ name, secret }` | `201` safe credential |
| `PUT /credentials/:id` | `{ name, expectedVersion, secret? }`; omission preserves the key | `200` safe credential |
| `GET /endpoints` | None | `200` ID, name, protocol, address, nullable credential ID, acknowledged transport mode, version and test summary |
| `POST /endpoints`, `PUT /endpoints/:id` | `{ name, protocol, baseAddress, credentialId, allowInsecureLoopback? }`; require `expectedVersion` on update | `201`/`200` endpoint and validation result |
| `POST /endpoints/:id/test` | No body | `200` `{ endpointId, checkedAt, connection, profiles }`, with typed outcomes, auth status, and profile revision IDs |
| `GET /profiles` | None | `200` ID, kind, current safe revision and effective check |
| `GET /profiles/:id/revisions` | Optional bounded `beforeRevision`, `limit` | `200` `{ items, nextBeforeRevision }`, null cursor at end |
| `POST /profiles`, `PUT /profiles/:id` | `{ name, kind, target, model, settings }`; require `expectedRevisionId` and same kind on update | `201`/`200` profile and current immutable revision |
| `GET /routes`, `GET /readiness` | None | `200` seven routes with profile/revision IDs, version, status and reason, or the task/status/reason projection |
| `PUT /routes/:task` | `{ profileId, expectedVersion }` | `200` route, readiness, and actual revision ID, including any activation revision |
| `GET /embedding-spaces` | None | `200` ID, defining revision ID, creation time and status |
| `GET /usage?from&to&groupBy=task\|profileRevision` | UTC instants with `from < to`, inclusive `from` and exclusive `to`, based on call start | `200` grouped call counts, token sums and missing-counter counts, reported and estimated totals separately by currency, local-zero and unknown-cost counts |

All POST and PUT actions, including the check-persisting test, require #4's idempotency key. Matching receipts replay the original response without rerunning probes or appending revisions. A new test uses a new action key. Return catalog-shaped `400 invalid_request` or `400 invalid_config` for invalid input or configuration, `404` for unknown IDs, and catalog `401`, `403`, `413`, `500`, and `503` as applicable. Use `409` for key reuse or in-progress requests, stale edits, and required confirmation. Only the confirmation-required response adds safe impact and token details. Keep provider errors out of replies and preserve action identity on retries without caching secret mutation bodies.

### Security, privacy, and compliance

Apply existing peer, Host, Origin, and bearer guards before handling AI requests. Store keys in the ADR-011 private namespace, persist references only, and prevent generic secret routes from mutating AI-managed names. Use the keyed receipt digest. Never reuse the local bearer as a provider key. Keep bytes out of SQLite, responses, worker messages, telemetry, and retained client state. The Mac reads the masked field only for the active request; do not put its value in React state, query or mutation caches, persistent storage, or diagnostics.

Send user content only to the explicitly configured target under applicable access checks. Require HTTPS with normal certificate validation for network gateways. Allow production HTTP only for `openai-compatible` at literal `127.0.0.1` or `[::1]`, no credential, and explicit `allowInsecureLoopback: true`. Require fresh acknowledgment for an HTTP address change; reject hostnames and other plaintext addresses. In loopback mode send no auth headers, cookies, service bearer, or provider key, even if the SDK needs a constructor placeholder. Bypass proxies for loopback. Enforce policy at write and dispatch; tests may inject isolated fake transports without a production bypass.

Reject URL userinfo, query strings, fragments, and redirects. On an HTTPS origin change require deliberate credential selection or leave the slot empty; never silently forward a key. Disable SDK debug logging. Use fixed safe errors and reject output echoing the active key before forwarding or storing it. Keep prompts, raw completions, and provider error bodies out of usage and logs.

### Observability

Use safe IDs and closed codes for validation, readiness, park and resume, pinned-target handoff, pacing waits, latency, and call outcomes. Distinguish a withdrawal handoff from a published AI value. The change log carries readiness and space transitions, not addresses, secret references, or raw output. Setup is a user-visible status, not an alert. Reuse service reporting for persistent storage or broker failures.

### Testing plan

- **Unit:** Cover task mappings, capabilities, readiness classifications, usage and rate normalization, and ADR-006's space matrix: model, version/checksum, dimension, each recipe, target kind, pinned and unpinned endpoint moves, and credential rotation.
- **Service integration:** Check startup and seed replay, revision history, rotation fan-out, stale checks, Keychain absence, lost replies, and zero-attempt setup parking with the unblock race. Fail attempt one on R1, change only the route, and verify a safe retry on the same execution publishes R1 while new work uses R2.
- **Withdrawal and follow-up:** Fail the first attempt on R1 with a retry remaining; change the endpoint address so the profile becomes R2 before the retry. With no input trigger, verify the retry does not dispatch to the old destination, the old claim and same-key successor are committed atomically, and the original obligation produces a result attributed to R2. Also exercise a missing-key replacement that parks until setup, a handoff with a newer pending payload that wins, and restart after handoff before successor claim. Verify a `stale: true` refresh and a normal `continueWith` both start without the previous pin and resolve the current route.
- **Space races:** Commit one of two competing profile edits, reject stale confirmation on the other with no write, and repeat when an endpoint or profile edit leaves the route version unchanged. Select B, C, then B while A serves; assert the new B revision is current and returned, the stale editor conflicts, former B results stay rejected, and receipt replay adds no revision.
- **Protocol fixtures:** For each SDK use fake HTTP for valid output, invalid then valid, always invalid, 429 with `Retry-After`, 5xx, and timeouts. Check SDK options, schema fallback, invalid embeddings, and slot release. No default test calls a live provider. The optional synthetic smoke test requires opt-in and `ACCOMPLICE_LIVE_AI_KEY`.
- **Security and UI:** Confirm production-policy loopback succeeds without auth headers and rejects missing acknowledgment, credentials, HTTP LAN addresses, hostnames, and redirects. Scan response schemas, raw replies, writer messages, logs and stored metadata for test key leaks, including provider-supplied echoes. Use the real SDK and injected Mac transport to verify the banner excludes the default invalid embedding row, the key field clears, failures explain why, stale approval requires review, and usage labels stay distinct. Demonstrate the full parked-job setup flow with a fake provider; do not count injected transport as native bundle proof.

### Alternatives considered

Fixed models would reduce setup but prevent per-task choices and gateways. A separate gateway would add a deployment dependency and split provenance and secret ownership. Resolving on every retry would quietly change the model of started work; ending a retry on a withdrawn pin would lose unfinished work. Keep durable pins for usable targets and transfer only the unfinished obligation when the pinned target is withdrawn. Use HTTPS for network gateways, with a narrow credential-free loopback exception for local servers.

### Risks

- **Owner-pending IDs:** Make defaults visibly not ready; use configurable fake models for the demo.
- **Gateway differences:** Do not report unverified model facts as verified, and check outputs even in native schema mode.
- **Races and recovery:** Fence validation and confirmation against current state. Use the queue transaction to preserve unfinished obligations and never replace a newer payload with the old one.
- **Usage accuracy:** Keep estimates and unknown amounts separate and do not infer zero for interrupted calls.
- **Release boundaries:** #12 adds actual rebuilds and #30 proves native transport. Do not claim either from fixtures.

## Task list

Complete and verify the service and SDK before Mac Settings. This list is planning output for review, not authorization to implement.

- [ ] **Story: Persist configuration and history**
  - [ ] **Task: Add task catalog, schema and defaults**
    - **Description**: Add the seven tasks, Drizzle tables and indexes, and additive seed migration.
    - **Acceptance criteria**:
      - [ ] Seven mappings, owner-pending language models, F16 local pin, pending checksum, and first building space match `defaults.ts`.
      - [ ] Seed replay preserves edited routes and current revisions.
    - **Dependencies**: #2 storage and secret references
  - [ ] **Task: Add immutable profiles and guarded writes**
    - **Description**: Add record operations, immutable snapshots, history, and optimistic edit checks.
    - **Acceptance criteria**:
      - [ ] Two edits produce three intact revisions; a changed endpoint execution target appends affected revisions without altering history.
      - [ ] Invalid references, wrong-kind routes, unsupported operations, and hard validation failures leave records unchanged.
    - **Dependencies**: Task: Add task catalog, schema and defaults
  - [ ] **Task: Integrate write-only credential activation**
    - **Description**: Stage keys through ADR-011 and compose activation with checks and receipts in the writer.
    - **Acceptance criteria**:
      - [ ] Rotation keeps credential identity, rechecks every referencing endpoint, and preserves the old binding on Keychain stage failure.
      - [ ] Lost-reply replay does not reapply activation. No key appears in SQLite, worker messages, response schemas, or logs.
    - **Dependencies**: Task: Add immutable profiles and guarded writes; #4 action receipts

- [ ] **Story: Resume waiting work and preserve provenance**
  - [ ] **Task: Check remote and local targets**
    - **Description**: Add capabilities, target checks, local validator placeholder, and transport policy.
    - **Acceptance criteria**:
      - [ ] Connection and model outcomes are separate; unavailable metadata is not called verified, and stale checks cannot overwrite newer configuration.
      - [ ] Production rules accept acknowledged credential-free literal HTTP loopback without auth headers and reject credentials, missing acknowledgment, plaintext LAN, and redirects.
    - **Dependencies**: Task: Integrate write-only credential activation
  - [ ] **Task: Resolve routes and wire job parking**
    - **Description**: Derive readiness, check the startup placeholder, and commit events and unblocks with readiness.
    - **Acceptance criteria**:
      - [ ] First route response has six `needs-setup` / `missing-credential` rows and one `invalid` / `runtime-unavailable` row.
      - [ ] All not-ready states park new work by task without consuming attempts or scheduling retries. A readiness commit during parking does not lose the wakeup.
    - **Dependencies**: Task: Check remote and local targets; #3 jobs and change log
  - [ ] **Task: Pin provenance and define follow-up resolution**
    - **Description**: Record the first ready resolution for each logical job, reuse it on retries, and resolve newly scheduled work independently.
    - **Acceptance criteria**:
      - [ ] A route edit leaves an active job and its safe retry on R1; new work uses R2. A `stale: true` refresh and a normal `continueWith` successor also resolve independently of the previous pin.
      - [ ] Published provenance and usage use the real revision, and ordinary configuration edits do not regenerate completed values.
    - **Dependencies**: Task: Resolve routes and wire job parking
  - [ ] **Task: Transfer unfinished work off withdrawn destinations**
    - **Description**: Check the pin before dispatch and, on confirmed withdrawal, finish the old claim and carry forward its obligation in one guarded writer transaction.
    - **Acceptance criteria**:
      - [ ] Attempt one fails on R1, an endpoint address edit creates R2, and the retry sends nothing to the old address. Without another input trigger, the successor produces the result on R2, including across restart after the handoff commit.
      - [ ] When the current route is not ready, the successor parks and later resumes. A newer pending same-key payload wins; stale binding evidence does not invalidate a repaired binding or strand work.
    - **Dependencies**: Task: Pin provenance and define follow-up resolution; #3 conditional commit and continuation

- [ ] **Story: Track embedding space transitions**
  - [ ] **Task: Classify and register embedding spaces**
    - **Description**: Calculate compatibility, maintain statuses and immutable membership, and emit `embedding-space.changed`.
    - **Acceptance criteria**:
      - [ ] Tests cover credential rotation, equivalent pinned moves, incompatible changes, staying in the building space, and reverting to serving.
      - [ ] In A serving → B building → C building → B selected again, B's activation revision becomes current and is returned. The stale editor conflicts, the old revision stays rejected, and replay adds no revision.
    - **Dependencies**: Task: Add immutable profiles and guarded writes; #3 change log
  - [ ] **Task: Fence rebuild confirmation**
    - **Description**: Preview the impact and bind confirmation to the exact edit, configuration, and active registry state; recheck at commit.
    - **Acceptance criteria**:
      - [ ] A required confirmation returns the impact without a write, provider call, or receipt. No-impact edits need no warning.
      - [ ] Tests reject stale confirmation after competing profile edits and after a profile or endpoint edit that leaves the route version unchanged. No stale edit, event, revision, or receipt commits.
    - **Dependencies**: Task: Classify and register embedding spaces; Task: Check remote and local targets

- [ ] **Story: Run and account for model calls**
  - [ ] **Task: Add provider adapters and structured generation**
    - **Description**: Use official SDKs, Zod checks and #3 endpoint admission and backoff.
    - **Acceptance criteria**:
      - [ ] Fake-server tests for both protocols cover valid output, repair success and exhaustion, 429, 5xx, and timeout. Invalid output never publishes.
      - [ ] Verify Anthropic options, both OpenAI-compatible schema modes, embedding validation, and slot release without an open transaction. No default test contacts a real provider.
    - **Dependencies**: Task: Transfer unfinished work off withdrawn destinations
  - [ ] **Task: Record and aggregate inference usage**
    - **Description**: Record each inference call, implement rate estimates, and aggregate by period and group.
    - **Acceptance criteria**:
      - [ ] Repairs and failed requests are recorded independently of publication; local calls have zero charge and indeterminate calls are unknown.
      - [ ] Reported charges, estimates, unknowns, and currencies stay separate. Test missing counters and `[from, to)` boundaries.
    - **Dependencies**: Task: Add provider adapters and structured generation

- [ ] **Story: Expose and verify AI through the SDK**
  - [ ] **Task: Publish typed AI operations**
    - **Description**: Register strict contracts and operations, update OpenAPI, and expose typed SDK methods.
    - **Acceptance criteria**:
      - [ ] SDK tests cover configuration, history, readiness, tests, confirmations, usage, and read-only spaces with documented replies and errors.
      - [ ] Successful mutations are receipt-backed; a fresh endpoint-test action key reruns checks and replay does not. Response schemas carry no secret field.
    - **Dependencies**: Task: Resolve routes and wire job parking; Task: Fence rebuild confirmation; Task: Record and aggregate inference usage
  - [ ] **Task: Prove the setup-to-usage flow**
    - **Description**: Exercise the built service using a fresh database, synthetic grouping judge job, fake IDs, and fake provider.
    - **Acceptance criteria**:
      - [ ] Saving a test key makes configured language routes ready. The zero-attempt blocked fixture resumes, returns checked output and full provenance, and records tokens and an estimate.
      - [ ] Scans including failure and replay find no test key in replies, stored metadata, worker messages, or logs.
    - **Dependencies**: Task: Publish typed AI operations

- [ ] **Story: Manage AI in Mac Settings**
  - [ ] **Task: Add Routing and Profiles to Settings**
    - **Description**: Add Radix sections, TanStack Query through the SDK, revision history, and service-backed confirmations.
    - **Acceptance criteria**:
      - [ ] Tests show seven rows and the setup banner for language routes. The default invalid embedding row has a separate reason and does not keep the banner visible.
      - [ ] Settings distinguishes serving and building, warns on starting or canceling a build, and obtains fresh approval after a conflict. Keyboard interaction and Appearance still work.
    - **Dependencies**: Task: Prove the setup-to-usage flow; #5 Mac shell
  - [ ] **Task: Add endpoint and credential forms**
    - **Description**: Add endpoint edits, testing, transient key entry, and loopback warning via the SDK.
    - **Acceptance criteria**:
      - [ ] Tests show failed connection reasons and verify clearing the key and excluding it from retained state, including uncertain replies.
      - [ ] Tests verify explicit loopback acknowledgment, disabled credential selection, and no silent reuse of a key after an origin change.
    - **Dependencies**: Task: Add Routing and Profiles to Settings
  - [ ] **Task: Add Usage and verify Settings**
    - **Description**: Add dated and grouped usage and demonstrate setup through injected SDK transport.
    - **Acceptance criteria**:
      - [ ] Changing period and grouping shows distinct reported, estimated, unknown, and local-zero labels, including no data and missing counter states.
      - [ ] The injected setup-to-usage demo passes; native bundle verification remains gated on #30.
    - **Dependencies**: Task: Add endpoint and credential forms

- [ ] **Story: Preserve implementation knowledge**
  - [ ] **Task: Document AI boundaries and rate sources**
    - **Description**: Update the agent code map, downstream integration notes, and decisions about rates and defaults.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` covers AI records, readiness, job pins and handoffs, broker and clients, usage, spaces, and Mac Settings.
      - [ ] `context-agent/decisions/ai-rates.md` records sources and dates. Defaults document owner-pending model IDs and #12's checksum and recipe ownership.
    - **Dependencies**: Task: Add Usage and verify Settings
