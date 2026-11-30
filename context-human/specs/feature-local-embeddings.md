---
created: 2026-11-30
last_updated: 2026-11-30
status: complete
issue: 12
specced_by: autocatalyst
---
# Local embeddings with safe rebuilds

## What

Accomplice prepares text for similarity comparisons on your Mac by default. Settings › AI shows when the local model is downloading, when it can run, and when its results are ready to use.

When you change the embedding profile, Accomplice prepares the replacement in the background. It keeps using the previous results while that profile is available, then switches when the replacement covers all current inputs you can read. Losing access to supporting material removes results based on it immediately, without waiting for a rebuild.

## Why

Grouping, topic assignment, and related-item search need a reliable way to find similar text. The default keeps conversation text on your machine for this task. Preparing a replacement in the background lets you change models without stopping other work or getting results from a half-built index.

## Personas

- **Priya: product manager** — Wants to see when local setup will finish and keep working while Accomplice prepares its index.
- **Enzo: engineering manager** — Changes the embedding profile deliberately and wants to know which profile actually serves results.

## Narratives

### Priya starts with the local model

Priya opens Settings › AI on first start. The Embeddings row shows download progress while Accomplice keeps accepting source changes. Once the file is verified and the model can run, the row says that the model is ready and separately shows whether the index is still being prepared.

Later, Priya loses access to a private channel. Similarity results stop using vectors based on that channel immediately. An item still visible through another source can return once Accomplice recomputes its vector from material she can still read.

### Enzo changes profiles without stopping work

Enzo selects a second embedding profile and confirms the change. Settings identifies the replacement being built and the old profile still serving. He can leave Settings while the rebuild continues.

A conversation changes during the rebuild. Accomplice queues it for both spaces and waits for the replacement to cover the current version before switching. If the old profile becomes unavailable first, vector operations report pending; ingestion and work that does not need vectors continue.

## User stories

**Priya starts with the local model**

- Priya can see progress on the first-start model download.
- Priya can distinguish a model that can run from an index that can serve results.
- Priya can see when verification fails without Accomplice silently substituting a different model.
- Priya can use Accomplice while vector work is pending.
- Priya can lose access to supporting material and have results based on it disappear immediately.

**Enzo changes profiles without stopping work**

- Enzo can confirm a profile switch through the existing AI settings flow.
- Enzo can see which space serves and how far the replacement has progressed.
- Enzo can keep using the old space while the replacement catches up with edits and removals.
- Enzo can choose another profile during a rebuild without the abandoned space taking over.
- Enzo can see when vector operations are pending because the old profile is no longer available.

## Goals

- On a fresh Mac installation, download and verify the pinned model, show progress in Settings › AI, and make the local route ready without blocking service startup.
- Fill a space from 500 synthetic inputs using bounded jobs. Return neighbors only from the serving space and exclude withdrawn material from the first query after withdrawal commits.
- Switch from local to an OpenAI-compatible fake. Keep querying the old space, embed edits in both active spaces, and promote only when the replacement covers the current input set. Demonstrate bounded promotion attempts under the continuous-load fixture below.
- Pass the experiment 9 comparison on the owner's machine. Require per-unit median cosine ≥ 0.995, minimum ≥ 0.98, and the candidate-band and owner-decision checks below. Ordinary CI requires neither the model nor the lab data.

## Non-goals

- Production grouping (#14), topic similarity (#17), related items, or search fallback in views (#21). This feature supplies vector results and pending states for those callers.
- The real conversation-unit and topic providers (#13, #14, #17).
- Shipping native bindings and model download support in the signed app and installer (#24).
- MLX, other inference runtimes, or approximate vector indexes.

## Design spec

### User flow

```mermaid
flowchart TD
  Settings[Open Settings → AI → Routing] --> Row[Find the Embeddings row]
  Row --> Local{Local model needs setup?}
  Local -->|Yes| Download[Show download, verification, or failure]
  Local -->|No| State[Show serving and build status]
  Row --> Select[Choose another profile]
  Select --> Confirm{Confirm space change?}
  Confirm -->|No| Row
  Confirm -->|Yes| Build[Show replacement progress]
  Build --> Old{Old space available?}
  Old -->|Yes| Serving[Show old space as serving]
  Old -->|No| Pending[Show vector operations pending]
  Serving --> Ready[Show new space as serving after promotion]
  Pending --> Ready
```

### Embeddings row

Extend the existing Routing tab in `apps/mac/src/ai/settings.tsx` with a read-only status block under the Embeddings row. Keep the profile selector and confirmation dialog. Label the selected profile and serving space separately: a ready route does not mean its space is serving. No new modal, screen, or manual rebuild control is needed.

| State | Example display |
| --- | --- |
| Downloading or verifying | “Downloading local model · 420 MB of 1.2 GB” or “Verifying local model…”; use indeterminate progress if total bytes are unknown. |
| Interrupted or invalid | “Model download interrupted; retrying” or “Model verification failed. The file was not used.” Show a fixed reason, not a file path or raw transport error. |
| Initial build or replacement | “Building Remote test · 120 covered, 380 remaining · checked through change 842.” Until enumeration and reconciliation finish, show “Counting inputs…” instead of an incomplete denominator. |
| Old space available | “Serving: Local Qwen3,” alongside replacement progress. |
| No usable serving space | “Similarity pending · previous profile unavailable” or “Similarity pending · first index not ready.” |
| Promotion complete | “Serving: Remote test.” Remove replacement progress. |
| Status request fails | “Embedding status unavailable.” Keep the rest of AI settings usable. |

Use labeled progress elements and text, not color alone. Announce phase changes without announcing every poll or byte update. Use the existing five-second polling cadence while Routing is open and connected; refresh after a confirmed edit or reconnect. Keep status errors separate from configuration errors and discard status cached for a different service session.

## Tech spec

### Introduction and overview

Implement [ADR-007](../adrs/adr-007-local-embeddings.md) and [AI work](../spec.md#ai-work) using [ADR-006](../adrs/adr-006-ai-provider-configuration.md) space membership, [ADR-004](../adrs/adr-004-persistence.md) storage, [ADR-009](../adrs/adr-009-background-work.md) jobs and [ADR-005](../adrs/adr-005-api-and-live-updates.md) typed REST. Settings follows [ADR-010](../adrs/adr-010-client-stack.md) and the shipped [AI settings feature](feature-ai-provider-configuration.md). Depend on [#3 durable jobs](feature-change-log-durable-jobs-worker.md), [#6 supporting material and withdrawal](feature-properties-core.md), and #7 AI provider configuration. This feature blocks #14, #17 and #24.

A **space** is an activation with a single vector format, dimension and recipe set, identified by #7's space ID and immutable revision membership. A **recipe** formats authorized source fields as deterministic text. **Coverage** means every current permitted input identity has a valid entry at its current version, even if that entry intentionally has no vector, and removed inputs are absent. A **position** is a committed change-log sequence number, not a timestamp.

### System design and architecture

```mermaid
flowchart LR
  Mac[Mac Settings › AI] -->|SDK status| HTTP[Service HTTP]
  HTTP --> Writer[Service writer and job worker]
  Providers[Input providers] --> Writer
  Writer --> DB[(SQLite: space registry, ledgers, vec0)]
  Writer --> Local[Download and local llama runtime]
  Local --> Disk[(Service model directory)]
  Writer --> Broker[Existing AI broker in HTTP process]
  Broker --> Remote[Configured OpenAI-compatible provider]
  Consumers[Service callers] -->|similar| DB
```

`packages/embeddings` owns `runtime/llama.ts`, `runtime/download.ts`, recipes, the provider registry in `inputs.ts`, entry storage, similarity and rebuild logic. Service composition wires those components into writer startup, jobs, material hooks, the AI broker and HTTP. Keep migrations in the store's migration path and the Mac client behind the SDK and contract. Do not add a second service or expose the jobs interface over HTTP.

```mermaid
sequenceDiagram
  participant A as AI configuration
  participant W as SQLite writer
  participant J as Embedding jobs
  participant Q as Similarity reader
  A->>W: Confirm route to B and record space change
  W->>J: Start B at baseline position P
  Q->>W: Read only serving A
  W->>J: Enqueue each edit separately for A and B
  J->>W: Publish results under their own lease and revision
  W->>W: On final coverage, apply bounded tail and check head
  W->>W: Retire A and promote B atomically
  Q->>W: Read only serving B
```

### Detailed design

#### Model, download, and dispatch

- Pin the publisher's `Qwen3-Embedding-0.6B-f16.gguf` at an immutable repository revision. Verify the official source, F16 artifact, SHA-256 and dimension (1024) before committing a manifest and replacing #7's `owner-pending-checksum` with `sha256:<digest>`. Use an additive migration that creates an immutable default revision and a new space for the untouched shipped default. Do not rewrite historical revisions or memberships, overwrite customized defaults, or reroute a user-selected remote profile. Keep seed and runtime defaults in parity. Never resolve a floating model URL or silently upgrade a pin; different bytes or recipe versions require a different embedding profile identity.
- On first start with the shipped default, deduplicate a background download into the service data directory. Use a checksum-keyed final path and a separate partial file. Resume only when the range response matches the saved artifact identity and offset; otherwise restart the partial download. Verify the whole file's SHA-256 before atomic finalization. Back off on transient errors and reject a mismatch without loading it. The route stays `pending-download` until verified; a rejected file is invalid, not ready. File verification and model loading do not gate general service readiness.
- `runtime/llama.ts` initializes `getLlama` once per process and shares one loaded model and embedding context per resident pin, bounded by the active spaces. Use Metal on Mac and CPU elsewhere. Expose async `embed(texts)` returning one normalized `Float32Array` per input in input order. Reject missing, wrong-dimension, nonfinite or zero-norm output. Keep resources resident while in use, release idle contexts/models after a tunable interval, and dispose on shutdown. Serialize work on a context. Hashing and inference run outside writer transactions.
- Register a node-llama-cpp `LocalTargetValidator` with #7. The synchronous interface returns cached evidence for the exact target and dimension; a background check verifies the artifact and opens the runtime to confirm the model's dimension. Fence evidence by validator version, immutable revision and artifact identity. Invalidate it if the file changes or disappears, and use #7's readiness and unblock path to publish checks. Idle eviction does not make a verified, usable model unavailable.
- Adapt #7's OpenAI-compatible client to the same embedding interface. Extend the embedding dispatch and broker checks to accept an explicit space and revision rather than resolving both jobs through the selected route. Pin a usable member of the intended active space per job trigger. Recheck membership, execution destination, credential generation and access before dispatch; preserve admission, retry and usage accounting. Secrets stay in the HTTP process. Use space-scoped wakeups so an unavailable old profile cannot block the replacement.

#### Recipes and input providers

Use the existing profile IDs `unit:v1` and `topic:v1` for the `unit@1` and `topic@1` families. `unit:v1` fixes both full and summarized/partial variants, with `unit-summarized@1` selected by fidelity; changing either requires a new family ID. Reject unsupported IDs before use. Recipes are pure and receive already-filtered fields and name lookups. See [conversations](../concepts/conversations.md), [lifecycle](../concepts/lifecycle.md) and [topics](../concepts/topics.md).

| Recipe | Text |
| --- | --- |
| `unit@1` | `Conversation in <places>: <title>`, then one newline-delimited `<author>: <text>` per message in provider order, at most 40 messages. Convert Slack user, channel and group mentions to authorized names, labeled links to their labels, and entities to plain characters before cutting each message text to 600 characters. Cut the whole input to 6,000 characters. Use the prototype's separators, missing-name handling and slicing; never substitute raw Slack IDs for names. |
| `unit-summarized@1` | Use the same header and limits; put the retained summary before the authorized original messages still available. Use this for summarized or partial fidelity even when no originals remain. |
| `topic@1` | Name, description and authorized people names in deterministic provider order. Omit missing fields. |

Return `null` if no readable source text remains; boilerplate does not count. Record a no-vector entry, remove any previous vector and count the input as covered. Do not treat an access race, provider failure, unsupported recipe or invalid model response as a no-vector result.

Register one `EmbeddingInputProvider` per kind (`unit`, `topic`) before startup. Each provider supplies bounded, cursor-based enumeration of permitted `(kind, id, version)` at a given position, scoped current reads returning recipe fields and support evidence, and registered identifier-only change kinds for upserts and removals. Pages must represent the same position across yields or report that the snapshot is unavailable. Producers record durable obligations in the transaction that changes content, visibility, fidelity, name lookups or the readable support set. Monotonic input versions include these dependencies. Distinguish removed or denied inputs from permitted inputs with no readable text. A topic rename refreshes its vector with a keep-assignments signal for #17; description or people changes may request reconsideration. This feature uses synthetic providers in tests only.

#### Data model and migration

| Storage | Keys, fields and constraints |
| --- | --- |
| `embedding_spaces`, `ai_embedding_space_members` | Reuse #7 IDs, immutable definitions/memberships and the unique active-status indexes. Add nullable `cleanup_after_ms INTEGER` for terminal spaces. Keep terminal registry rows after cleanup; reactivation gets new membership. |
| `embedding_entries` | `entry_id INTEGER PRIMARY KEY`; `space_id TEXT` FK; `input_kind TEXT` checked to `unit` or `topic`; `input_id TEXT`; nonnegative `input_version INTEGER`; `has_vector INTEGER` boolean; `computed_at_ms INTEGER`; `profile_revision_id TEXT` FK. All non-null. Unique `(space_id, input_kind, input_id)`. Require the revision to be a member of the space on write. |
| `embedding_entry_support` | `entry_id INTEGER` FK with cascade delete; #6 material kind and ID as `TEXT`, version and access epoch as nonnegative `INTEGER`, all non-null. Primary key `(entry_id, material_kind, material_id)`; reverse index `(material_kind, material_id, entry_id)`. Record exact support for vector and no-vector entries. |
| `embed_vec_<space-key>` | Per-space `vec0` table with `entry_id INTEGER PRIMARY KEY` and a `FLOAT[dimension]` embedding column using cosine distance. Derive the SQL identifier from a collision-safe encoding of the space ID. Validate the dimension before constructing DDL. |
| `embedding_rebuilds` | `space_id TEXT PRIMARY KEY` FK; nonnegative `baseline_position`, `processed_position`, `epoch` as `INTEGER`; closed `phase` (`enumerating`, `reconciling`, `catching-up`); nullable encoded provider/page, sweep and partial replay cursors. Persist the cursors in the same transaction as their work. |
| `embedding_rebuild_targets` | `(space_id TEXT, input_kind TEXT, input_id TEXT)` primary key, FK to rebuild with cascade; nonnegative `required_version INTEGER`, `epoch INTEGER`, `covered INTEGER` boolean, all non-null. Index `(space_id, epoch, covered)` for uncovered checks. Membership in the current epoch defines the desired set. |

Use additive Drizzle migrations and load a pinned sqlite-vec extension on connections that use vector tables. Create each table on demand under the writer. Upsert or delete entry, support and vector atomically. There are no legacy vectors to copy; reconcile active spaces at startup. Use bounded writer transactions for bulk work and verify real SQLite rollback and sqlite-vec DDL in tests.

#### Similarity and withdrawal

`similar({ input | vector, kinds, k, filter })` is a service-only interface. Require exactly one of a `(kind,id)` reference or a normalized vector tagged with its producing space ID. Validate kinds, typed metadata filters and a positive integer `k` within a service cap. Reject malformed or wrong-space vectors even when dimensions match. Return `{ status: 'ready', spaceId, neighbors }` with IDs, kinds and cosine scores, or `{ status: 'pending', reason }` if no space serves or its profile is unavailable. A no-vector, missing, stale or denied reference yields an empty ready result when the space is usable; none may supply a query vector or reveal a denial. Do not embed on the query path.

Resolve the serving space, its usability and all eligibility checks in one current snapshot. Verify input visibility and version, supporting material permissions and epochs, `has_vector`, kinds and the filter before taking the final top `k`. Use deterministic ID tie-breaking and exclude the source for reference queries. If sqlite-vec KNN cannot apply eligibility before its limit, compute exact distance over eligible rows instead. Filtering only the unfiltered top `k` loses valid results. Callers can fall back to structure/references, mappings/judgment or full-text search when pending; wiring those callers is out of scope.

Integrate with [#6 withdrawal](../concepts/properties.md): resolve current access against the authoritative material state, not a cached index flag. A committed withdrawal invalidates affected vectors for query and coverage before physical deletion. Use reverse support lookups and durable affected-input obligations to delete or regenerate affected entries in bounded work. Access regain requires fresh evidence and does not restore a withdrawn vector.

#### Jobs, coverage, and promotion

1. Enqueue `embed:<space>:<kind>:<id>` for both serving and building spaces on an input change. Coalesce edits by key; payloads carry references only. Use #3 background priority, debounce with a maximum wait, aging and tunable batches of up to 16 texts by default. Group only compatible work from one revision; a remote call through #7 may use one claim. Preserve independent leases and evidence; yield between batches. Queue removals for both spaces; query-time withdrawal does not wait for those jobs.
2. Read scoped fields and support before slow work. Publish only through `commitIfCurrent`: the attempt owns the job, `acceptsResultFrom(revision)` holds for the exact destination space, captured access and epochs are intact, and the current version matches the result without overwriting a newer entry. In #3's stale callback write neither an entry nor coverage; let its refresh preserve any newer trigger. Apply the same fences to no-vector results and prevent a delayed removal from deleting a re-added newer input.
3. On `embedding-space.changed` and startup, reconcile from #7's durable registry. Log notifications wake the worker but are not delivery. Record baseline head `P`, page all providers as of `P`, and transactionally write target identities, versions, cursors and missing-work obligations. Dual-space live work starts immediately. Reconcile stored entries with the completed baseline, including removing extras left after rebaseline, then replay changes after `P` in order. Apply upserts, edits, access/fidelity changes and removals to the desired set. Remove deleted entries and vectors before advancing past their position. Subdivide large changes; do not advance the watermark until the whole position is applied. A result ahead of replay may be stored but covers a target only at a matching required version with valid evidence.
4. After baseline reconciliation, give building-space replay and uncovered keys a reserved turn: at least one bounded catch-up unit per four background admission turns when runnable, ahead of ordinary serving-space refresh and new backfill in that turn. Leave #3 live and user-visible admission, lease checks and provider limits intact. A catch-up turn runs one log page if replay is behind, then admits a bounded batch of due building work when available. For a key selected to resolve an uncovered target, shorten its debounce to immediate eligibility, retaining latest-version coalescing, retry floors and the existing same-key lease. Do not queue every intermediate version. Release the reservation when the build becomes terminal. These rules give the replacement capacity under load without pausing ingestion.
5. Update covered flags from exact target/entry comparison on replay, withdrawal and publication. An entry covers only a matching current version with valid support and a present vector or explicit no-vector result. When a result or replay page clears the last uncovered target, check for promotion in that same writer transaction rather than waiting for a poll. Apply any final log tail that fits the remaining bounded replay budget, including unrelated rows; if the tail does not fit, schedule the next catch-up unit. If it introduces an uncovered target, enqueue that target with the catch-up policy and check again on its completion. Readiness recovery and completed baseline reconciliation also trigger a check, so an empty corpus can promote. Do not count checks on every timer or head notification.
6. Promote only after the baseline and reconciliation finish, the current epoch has no uncovered targets or removed entries left over, no change is partially applied, the building profile is usable, and `processed_position` equals the current change-log head in the promotion transaction. Retire A, promote B, and record the changes atomically. Internal progress writes do not advance the log head. A producer either commits before the fence and its change is covered, or commits after the fence and queues against the new serving space. Counts are progress indicators, not proof. Reserved capacity drains a finite backlog when replay and successful current-version publications outpace new work and permit the last dirty keys to settle; there is no safe time bound under overload or if every attempted version is continually superseded. Expose stalled progress and keep serving A (or report pending) instead of weakening the fence.
7. Resume from durable checkpoints, entries and jobs. If retained history or a provider snapshot cannot prove the checkpoint, start a new `P` and epoch, reuse only independently valid entries and sweep nonmembers before promotion. On A→B→C, stop dispatch to B, reject late B results and start C with A unchanged. An equivalent active selection follows #7's reuse or cancel behavior. Retire/discard storage after a tunable grace period with idempotent cleanup that never drops an active table. If A's endpoint, credential or runtime becomes unavailable, keep ingestion and C's work live while `similar()` reports pending; never expose partial C results or silently route back to another profile.

#### REST and SDK contract

`GET /v1/ai/embeddings/status` (`getAiEmbeddingsStatus`) has no parameters or request body. Add the shared Zod contract, versioned route and typed SDK method. A `200` returns one committed status snapshot:

- `download: { state, bytesReceived, totalBytes, reason }` describes the managed local model. `state` is `not-started | downloading | verifying | verified | retrying | failed`. Use nonnegative safe-integer byte counts with nullable total. `reason` is nullable and closed (`transport`, `checksum-mismatch`, `runtime-unavailable`, `dimension-mismatch`, `storage`). Never report partial or rejected bytes as verified.
- `serving: null | { spaceId, profileId, model, available }` identifies the registered serving space and whether it can serve now. `pendingReason: null | 'no-serving-space' | 'serving-profile-unavailable'` is separate from selected-route readiness.
- `rebuild: null | { spaceId, profileId, model, phase, covered, remaining, throughPosition }` reports the persisted phase, nonnegative safe-integer counts and position. `remaining` and `throughPosition` are null until baseline reconciliation establishes a complete desired set at a known position. Report counts against the processed position; edits and rebaseline can move progress backward. This is not a promotion guarantee.

Use the shared host, origin and bearer guards and structured errors. Use the existing `503` for an unavailable service/writer snapshot and `500` for unexpected errors; pending spaces and download failures are normal `200` states. Do not return paths, provider payloads or input identities. No public similarity endpoint is added.

### Security, privacy, and compliance

Default inference stays local; the model download sends no user material. Only an explicitly configured remote profile sends authorized recipe text through #7's broker. Validate target settings, recipes, vectors, payloads and filters on the service side. Keep text and vectors out of logs, jobs, telemetry and status. Keep model and lab files in the configured private data directories. Never commit files under `data/` or fixtures copied from Slack. Withdrawal governs current visibility, not forensic erasure of backups or the SQLite WAL.

### Observability

Use fixed event codes for verification, download failure, rejected inference, blocked profiles, rebaseline, promotion and cleanup. Track covered/remaining counts, replay lag, coalesced or superseded work, catch-up turns, actual fence checks, batch latency, retries and time pending. Surface failed verification, exhausted retries or lack of rebuild progress in local diagnostics. Do not log credentials, vectors, recipe fields, raw endpoint errors or lab pair details.

### Testing plan

- **Unit:** Use fake runtimes and download fixtures for resumability, invalid ranges, retry, checksum refusal, validator evidence and idle disposal. Use synthetic goldens for all recipes, markup, order, missing/denied names, limits and no-readable input. Validate remote cardinality, indexing, dimension and numeric errors.
- **Integration:** Use real SQLite/sqlite-vec, synthetic providers, a fake runtime, fake time and an OpenAI-compatible fake. Cover 500 inputs, filters before top `k`, immediate withdrawal/regain, no-vector coverage, late results, lease and wrong-space rejection, fresh install, edits/removals during rebuild, double switch, old-profile unavailability, expired log history, and crash/restart from committed state. Include a same-count/wrong-version case and an edit racing the promotion transaction. Exercise status through the emitted service, contract and SDK; exercise status states, refresh and independent failures in Mac component tests.
- **Continuous-load promotion:** With a reconciled baseline and 24 uncovered inputs, use fake time to emit two edits to distinct permitted inputs before each catch-up batch, plus unrelated log writes between dispatch and publication. Keep the producer running before, through and after promotion. Reserve capacity for eight successful current-version publications per round and a replay budget that can consume that round's rows; do not arrange for the final edits to cease. Assert promotion by the fourth catch-up round with no more than four fence checks, no ingest pause, no bypass of user-visible work, and exact coverage at the switch. Repeat with A unavailable. Separately, invalidate an in-flight version during catch-up and show that a rejected result cannot trigger promotion or satisfy coverage; under deliberate overload the build stays pending or A continues to serve.
- **Local native model:** Tag tests that use the real model `local-model` and skip without the verified file. Confirm Metal on the Mac. Normal tests require no real provider credentials, network or lab data.

#### Experiment 9 release gate

Add `packages/embeddings/scripts/check-experiment9.ts`, invoked by `pnpm nx run embeddings:check-experiment9` and `packages/embeddings/src/experiment9.local.test.ts`. Use `describe.skipIf` in CI and when the verified model or any of `units.json`, `unit_embeddings.npz`, `grouping_candidates.json` or `grouping_review.json` is absent. A direct invocation with missing prerequisites exits nonzero with safe filenames and does not report a pass. Disable Nx caching and remote artifact capture for invocations that run the local gate.

Read the following only at runtime from `data/lab/`. Join by identifier, not file row order. Treat malformed required inputs, missing comparisons, duplicate IDs and invalid vectors as failures.

| File | Required content |
| --- | --- |
| `units.json` | `people` with `is_bot`; `conversations` with `places`, `title`, `participants`, `started_at`, `last_activity_at` and messages with `user`, `bot_name` and `text`. |
| `unit_embeddings.npz` | ZIP containing `ids.npy` (unicode `<U33`, shape `[1104]`) and `emb.npy` (float32, shape `[1104, 1024]`); read with a small `.npy` reader. |
| `grouping_candidates.json` | Prototype pairs with `cos`, `gap_h` and `embedding`, `ambiguous`, `known` flags. |
| `grouping_review.json` | The 15 reviewed pairs with `cos` and per-approach `decisions`. |
| `judged_pairs.json` | The 185 judged pairs, used to annotate the local report. |
| `experiment9-rules.json` | A versioned rule manifest supplied by the owner from the archived experiment 9 script or its saved configuration. Record source provenance, the exact time-gap calculation and time-window boundary, shared-human and bot eligibility, and the original embedding decision thresholds, boundary operators and rule ordering. The manifest contains rule metadata, not conversation data. |

Validate the rule manifest before inference. The checker implements only the supported manifest version and interprets its declared rule and guard fields; it does not execute code from the manifest, infer values from candidate pairs or use current production grouping defaults. If the four primary fixtures and model are present but the manifest is absent, incomplete, unsupported or inconsistent with the archived baseline, fail the local test and command with an actionable setup message naming `data/lab/experiment9-rules.json` and the missing or invalid rule field. This is an incomplete gate, not a pass. Before comparing new vectors, replay the original rule on the recorded prototype scores and evidence and check that it reproduces `decisions.embedding` for the 15 reviewed cases. For `known` pairs, use the original rule's decision on the archived scores and evidence as the baseline, not the hand-stitched label as a prediction.

Embed all 1,104 units through `unit@1` and the production llama adapter. Report:

| Check | Pass rule |
| --- | --- |
| Per-unit agreement | Median cosine against prototype vectors ≥ 0.995 and minimum ≥ 0.98. |
| Candidate bands | Every recorded candidate keeps its unrounded band (`<0.65`, `[0.65,0.80)`, `≥0.80`), except when the prototype score is within 0.01 inclusive of a boundary. List exceptions in the local report. |
| Owner-labeled regression | With the same original guard and rule, substituting the new cosine preserves the prototype decision for every `known` pair and `decisions.embedding` for all 15 review cases. List all flips. The band exception does not waive an owner-case flip. |
| New candidates | List pairs newly crossing 0.65 that satisfy the archived time and shared-human guards, computed from unit data using `is_bot`. Review only; do not fail on these crossings. |
| Throughput | Print units per second and total wall time against the prototype's 56 seconds for 1,104 units. Report, but do not gate on speed. |

Write the full report only to gitignored `data/lab/experiment9-check.json`. Print aggregate agreement, gate results and throughput; keep individual case details in the local report. Record only content-free summary figures, date, model filename and verified checksum, and result in `context-agent/wiki/embeddings.md`. A synthetic pass, CI skip or incomplete check does not meet the gate. If it fails, record the likely cause (such as pooling or end-of-text handling) for the owner rather than lowering thresholds or marking #12 complete.

### Alternatives considered

- **Clear the old index and rebuild in place.** Uses less disk but either interrupts vector use or exposes an incomplete/mixed space. Build separately and promote atomically.
- **Promote on a matching count or a fixed historical cutoff.** Both can miss current edits or withdrawals. Keep exact membership and a current-head fence; reserve capacity and check on completion rather than weakening correctness for liveness.
- **Use hosted embeddings or MLX by default.** Hosted embeddings avoid local setup but transmit text; MLX may be faster but adds process and packaging work. Follow ADR-007 and keep remote profiles opt-in.

### Risks and delivery order

Verify publisher pin provenance and obtain the archived experiment rules in the first slice. Neither the publisher revision/digest nor the prototype guard constants are established by the current source tree. Pooling, tokenizer defaults and end-of-text handling may differ from the prototype. Do not guess rules or adjust the gate to fit the observed output.

A first download is large and rebuilds temporarily store two sets of vectors. Bound writer and inference work, release idle resources and clean up terminal tables after grace. Exact queries may cost more than approximate search; verify eligibility and ranking first. Rebaseline when an as-of snapshot or change history cannot prove coverage. Under sustained overload, show the available old space or pending state rather than forcing a switch.

**Slice 1:** Runtime, download and validator, recipes, experiment 9 gate, vector storage, similarity and embedding jobs with synthetic providers. Verify search against an explicitly serving test space, not a shortcut that promotes incomplete production data. **Slice 2:** Durable initial activation and rebuilds, dual-space jobs, unavailable-profile behavior, REST status and Settings. The task list is planning output only.

## Task list

- [ ] **Story: Verify the local runtime and recipe outputs**
  - [ ] **Task: Pin the F16 model and migrate the default**
    - **Description**: Verify publisher provenance, exact F16 artifact SHA-256 and dimension, then activate the immutable default revision and space.
    - **Acceptance criteria**:
      - [ ] Fresh and upgraded untouched defaults resolve to the verified 1024-dimensional pin with the correct recipe IDs.
      - [ ] Upgrade preserves user edits, historical revisions and memberships; the pin has no mutable upstream revision.
    - **Dependencies**: #7 AI provider configuration.
  - [ ] **Task: Download and verify model artifacts**
    - **Description**: Add resumable downloads, progress, bounded retry, checksum verification and atomic finalization under the service data directory.
    - **Acceptance criteria**:
      - [ ] Injected interruptions resume, invalid ranges restart, and checksum mismatches never activate a file.
      - [ ] Verification and readiness transitions do not block startup or ingestion.
    - **Dependencies**: Task: Pin the F16 model and migrate the default.
  - [ ] **Task: Load the runtime and publish validator evidence**
    - **Description**: Implement `runtime/llama.ts` and wire target evidence into #7 readiness and unblocking.
    - **Acceptance criteria**:
      - [ ] Runtime returns ordered, normalized 1024-dimensional vectors for the default pin, shares resident resources and evicts after idle.
      - [ ] Validator refuses missing, mismatched, invalid or wrong-dimension models; real-model tests use `local-model` and skip without the file.
      - [ ] Local smoke run confirms Metal; non-Mac configuration selects CPU.
    - **Dependencies**: Task: Download and verify model artifacts.
  - [ ] **Task: Freeze and test the three recipes**
    - **Description**: Implement profile-selected recipe families and fidelity-based variant selection using authorized fields.
    - **Acceptance criteria**:
      - [ ] Synthetic goldens cover all variants, markup, order, missing names, both truncation limits and no-readable results.
      - [ ] Version IDs select fixed recipes; unsupported IDs do not run.
    - **Dependencies**: #7 profile settings.
  - [ ] **Task: Validate archived experiment rules and compare outputs**
    - **Description**: Obtain the owner-supplied archived rule manifest, add the fixture readers and noncached Nx check, and run the local gate against the production runtime.
    - **Acceptance criteria**:
      - [ ] Missing, invalid or unsupported rules cause a clear nonzero failure when the other local prerequisites are present; the checker never guesses guard constants.
      - [ ] Original rule replay matches the archived review decisions; all vector, band and owner-decision gates pass and newly crossing pairs and throughput are reported.
      - [ ] CI skips the local suite. Details stay under `data/lab/`; only the permitted aggregate evidence or failure finding goes into the wiki.
    - **Dependencies**: Task: Load the runtime and publish validator evidence; Task: Freeze and test the three recipes.
- [ ] **Story: Store and query authorized vectors**
  - [ ] **Task: Register providers and persist per-space entries**
    - **Description**: Add provider interfaces and synthetic implementations, sqlite-vec loading, migrations and atomic vector/support persistence.
    - **Acceptance criteria**:
      - [ ] Providers prove stable as-of pagination, permitted reads, and durable change/removal obligations.
      - [ ] SQLite tests prove per-space dimensions, null recipe coverage entries, rollback and exact revision-to-space membership.
    - **Dependencies**: #6 supporting material; #7 space membership; Task: Freeze and test the three recipes.
  - [ ] **Task: Query only eligible serving-space neighbors**
    - **Description**: Implement `similar()` with space-tag validation, support checks, typed filters and exact eligible ranking.
    - **Acceptance criteria**:
      - [ ] Equal-dimensional spaces cannot mix. Withdrawal removes both candidate and query-source eligibility immediately; no-vector inputs are excluded.
      - [ ] Rank eligible results even when all unfiltered nearest rows are denied; report pending if serving is absent or unavailable.
    - **Dependencies**: Task: Register providers and persist per-space entries.
  - [ ] **Task: Run conditional per-input embedding jobs**
    - **Description**: Wire debounced #3 jobs to local inference and #7 space-targeted remote dispatch, with independent publication guards.
    - **Acceptance criteria**:
      - [ ] A 500-input fixture fills a test space in bounded batches while higher-priority work runs.
      - [ ] Lost leases, stale versions, withdrawn evidence and inactive memberships cannot publish a result or count as covered.
      - [ ] A topic rename refreshes its vector without requesting reassignment; deletion or no-readable input leaves no queryable vector.
    - **Dependencies**: #3 durable jobs; Task: Load the runtime and publish validator evidence; Task: Register providers and persist per-space entries; Task: Query only eligible serving-space neighbors.
- [ ] **Story: Rebuild and switch under live load**
  - [ ] **Task: Persist baseline enumeration and replay**
    - **Description**: Seed and resume rebuilds from the registry, recording the desired input set, versions and durable cursors.
    - **Acceptance criteria**:
      - [ ] Edits queue for both spaces; removals reconcile; no-vector entries cover only matching versions.
      - [ ] Crash recovery resumes committed work; log or snapshot gaps rebaseline and sweep extra entries without false coverage.
    - **Dependencies**: Task: Run conditional per-input embedding jobs; Task: Validate archived experiment rules and compare outputs.
  - [ ] **Task: Reserve catch-up work and trigger completion checks**
    - **Description**: Add bounded, fair building-space admission, immediate eligibility for selected uncovered keys, and checks driven by publication and replay completion.
    - **Acceptance criteria**:
      - [ ] One in four runnable background turns is available to catch-up; latest-version coalescing, provider limits, retry floors and user-visible service are preserved.
      - [ ] With 24 initially uncovered inputs, two continuing edits per round, unrelated log writes and eight successful publications per round, promotion occurs by round four with at most four fence checks, both with A available and with A unavailable.
      - [ ] An overloaded or continually superseded build cannot promote by bypassing the fence.
    - **Dependencies**: Task: Persist baseline enumeration and replay; Task: Fence promotion and clean up terminal spaces.
  - [ ] **Task: Fence promotion and clean up terminal spaces**
    - **Description**: Promote with exact current coverage in the same transaction as retirement; cancel superseded builds and clean up their storage after grace.
    - **Acceptance criteria**:
      - [ ] Fresh install and A→B promote only at the current head, including an edit racing the fence and the same-count/wrong-version case.
      - [ ] On A→B→C, late B results cannot publish and B cleanup cannot affect an active table. Cleanup is idempotent across restart.
      - [ ] An unavailable A yields pending without stopping ingestion or C's rebuild.
    - **Dependencies**: Task: Persist baseline enumeration and replay; Task: Query only eligible serving-space neighbors.
- [ ] **Story: Show and document embedding progress**
  - [ ] **Task: Publish embedding status through REST and SDK**
    - **Description**: Expose the typed, authorized status snapshot through existing service and SDK boundaries.
    - **Acceptance criteria**:
      - [ ] Service tests cover normal and pending states, guard rejection, unavailable service and safe output.
      - [ ] The SDK exposes the typed operation. Unknown totals and incomplete enumeration do not appear as zero remaining.
    - **Dependencies**: Task: Fence promotion and clean up terminal spaces; Task: Reserve catch-up work and trigger completion checks; Task: Download and verify model artifacts.
  - [ ] **Task: Show embedding progress in Settings**
    - **Description**: Add the status block with scoped refresh and accessible state changes to the existing Embeddings row.
    - **Acceptance criteria**:
      - [ ] Mac tests cover download, verification failure, simultaneous serving and rebuild, pending, promotion and independent status request failure.
      - [ ] A service smoke run demonstrates initial local setup and a switch to the remote fake without exposing a partially built space.
    - **Dependencies**: Task: Publish embedding status through REST and SDK.
  - [ ] **Task: Update the embedding code map and operating notes**
    - **Description**: Document the runtime, download, recipes, input providers, vector tables, jobs, rebuilds, status and local check in the agent wiki.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` maps the new modules; `context-agent/wiki/embeddings.md` explains local prerequisites, failure handling, coverage and catch-up limits.
      - [ ] Schema and API notes point to the migration and contract. No Slack data, credentials or files under `data/` are committed.
    - **Dependencies**: Task: Validate archived experiment rules and compare outputs; Task: Show embedding progress in Settings.
