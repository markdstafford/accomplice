# Embedding engine

The rules behind ADR-006 and ADR-007, such as what makes a new embedding space, are in
[AI configuration rules](../decisions/ai-configuration-rules.md).

- The writer registers embedding job types before core queue recovery so durable
  jobs are not quarantined. The HTTP process installs the committed reader and
  reports ready before allowing extension loading and reconciliation to start.
  Until then, status is a readable pending snapshot and embedding claims park
  without touching vector tables. The startup reconciliation releases those claims.
  Optional startup can settle actual empty v2 inputs without the profile or
  sqlite-vec. With no targets and an unavailable profile or storage, it does not
  start a fresh ledger: status stays `enumerating` with no replay position.
  Publishing a serving space still requires its profile and sqlite-vec to be
  usable; an unavailable empty index must not advance live replay markers.
  In `database-client.int.test.ts`, rejection of a
  tiny invalid model file proves optional startup ran without making the
  profile usable. See
  [optional embedding startup](../decisions/embedding-startup.md).
  The writer owns the model directory, native runtime, similarity reads and all
  per-space writes. The HTTP process still owns AI credentials and remote calls.
  The SDK derives `GET /v1/ai/embeddings/status` from the route catalog. AI Settings
  requests `detail=progress` on its existing poll. Legacy reads remove the rate and
  translate `insufficient-space` to `storage` from the same worker snapshot.
- Register input providers before calling `start()`. The service registers
  readable conversation units and parts through grouping; there is no topic
  provider yet. Grouping compares only current inputs in the serving space.
  A serving-space change or unit publication wakes discovery without a model
  poll. A vector is announced with its ref only when its space already serves.
  A rebuild job or the last embed job can make a building space serve; route both
  through `Embeddings.#advance`, which calls `published` once with no ref in that
  transaction. Grouping and topics both rescan on it.
  Separately, `#signalWork` calls `servingReady(tx)` the first time in a process
  that sqlite-vec is enabled and the serving space has a selectable revision.
  A reconciliation that observes loss clears the observation; another usable
  edge announces again. It updates in-memory observation only after the unblock
  and notification commit. The service uses it only to resume grouping waits.
  In the input producer's transaction call
  `embeddings.changed` and persist provider history at the returned log position.
  Pages and `versionAt` must prove the requested position or return unavailable.
  Use monotonic versions that include read-set and name changes. A topic rename
  records `keep-assignments`. Store only references in payloads and log records.
- Support evidence is exact, including `version` and `accessEpoch`. Use the
  authoritative #6 material ref split at the first colon. The writer checks
  evidence again at dispatch and publication. Similarity checks evidence and
  eligibility before ranking; a missing or denied input looks like an empty result.
  Properties reports material changes in the producer transaction. The reverse
  ledger drives bounded invalidation; the provider still owns durable upsert
  obligations for inputs newly visible or supported through a different source.
  With a unit or topic provider registered (the service registers units), every
  material change writes an `embedding-material.changed` log entry, even before
  any source is connected. It queues `embed.withdraw` only when some entry is
  supported by that material; otherwise an import left one blocked job per
  message until the embedding system started. Participant setup
  writes four entries on a fresh install. The entry carries `viewHints: []`, so a
  stream can replay across it. Process tests must not assume an empty log or
  absolute positions on a fresh service; read the head first.
- Migration `0008_local_embeddings.sql` adds the ledgers, coverage indexes, cleanup
  clock and membership triggers. Native vec0 tables are writer-created on demand
  with unambiguous UTF-16LE hex space keys. The store resolves the installed
  `sqlite-vec` adapter's loadable path and checks for **v0.1.6**. The package
  and platform loadables are pinned in pnpm's lockfile. The writer enables
  vectors automatically when the load succeeds. Missing or wrong versions
  leave vector work pending; no substitute vector store is used. Normal storage
  tests use the same installed extension and fail if it does not load. Bind
  vec0 row IDs as BigInt; better-sqlite3 binds JS numbers as SQLite REALs and
  vec0 requires integer primary keys. Installed native packaging and its OS gate are in [installed Mac](installed-mac.md).
- The current epoch defines desired coverage. Replay must reach the current head
  without a partial material page; an ahead-of-replay vector only covers a target
  at an exact version. Unrelated changes cost replay budget but no model work.
  Access revocation affects queries immediately. The reserved background turn
  can admit one replay page and up to 16 building keys without overriding due
  visible work, same-key leases, or provider retry floors. It cannot guarantee
  promotion when the producer continuously invalidates every attempted version.
- Native tasks verify final bytes and exact artifact identity before opening an
  embedding context. Place a manually configured profile's file at
  `models/<sha256-without-prefix>.gguf` under the private service directory. A
  file change invalidates evidence; idle model eviction does not. Do not pin an
  alternate conversion or a floating Hugging Face revision.
- The default pin in `packages/ai/src/default-embedding-model.ts` uses the
  operator-verified official Qwen revision `370f27d7550e0def9b39c1f16d3fbaa13aa67728`:
  `Qwen3-Embedding-0.6B-f16.gguf`, 1,197,629,632 bytes, LFS SHA-256
  `421a27e58d165478cc7acb984a688c2aa41404968b0203e7cd743ece44c54340`.
  The model card declares dimension 1024. Migration
  `0009_pin_default_embedding_model.sql` adopts the pin only for an untouched
  shipped default. It creates revision `local:2` and space `space:default-f16`,
  seeds pending download, and preserves the old revision and membership.
  The writer uses the commit-pinned URL and checks size and digest before it
  loads the model. The real service entrypoint opts into publisher fetch. Direct
  boot and writer fixtures omit the transport; they neither request the publisher
  nor create `models/` during probes. The emitted service guard test rejects
  unexpected publisher fetches. Transport tests inject synthetic responses.
  See [model download injection](../decisions/model-download-injection.md).
- The downloader checks filesystem free space before fetching and before writing a
  selected response. Only a validated resume earns credit toward remaining bytes;
  keep 128 MiB free beyond the remaining payload. Transport, low space and rejected
  bytes retry from one second up to five minutes. A checksum-valid model is rehashed
  on each new process start without delaying core readiness; within the process,
  reuse requires matching device, inode, size, modification time and change time.
  Runtime validation failures leave the verified file on disk and don't publish
  vector readiness. The UI shows transfer, route readiness, and serving coverage
  separately. The worker logs phase changes, never the byte-level counters.
- **Owner follow-ups:** the live llama runtime dimension and Metal checks and
  the Experiment 9 gate are pending the owner. None were run here. Once the
  real F16 file is available, the owner can also use
  `node packages/embeddings/scripts/render-default-embedding-adoption.ts <publisher-commit> <local-gguf>`
  to recheck publisher metadata, artifact bytes, F16 and runtime dimension.
- The broker currently uses one authorized job claim per remote call, as the
  spec allows. This preserves exact credential-generation checks, destination
  admission, retry and usage; local llama work batches independently.
- Run normal tests with `pnpm nx run @accomplice/embeddings:test`. Run
  Experiment 9 locally with `NX_NO_CLOUD=true pnpm nx run embeddings:check-experiment9`
  or `@accomplice/embeddings:test-local-model` (uncached). The default local gate
  looks for the pinned file in `data/models/`; set
  `ACCOMPLICE_EXPERIMENT9_MODEL` to the verified service file if needed. The
  checker also needs the owner archive and `data/lab/experiment9-rules.json`.
  The supported manifest version is defined by `rulesSchema` in
  `experiment9.ts`. Transcribe archived rule provenance, operators, ordering,
  exact window, thresholds and bot exclusions; don't infer them from candidates.
  A missing manifest is an incomplete local gate, not a pass. Only
  `data/lab/experiment9-check.json` may contain pair details. Record content-free
  aggregate gate results here only after a real run.

## Normalized recipe cutover

Migration 0046 keeps old revisions as history, advances the selected embedding
route and builds a new space for `unit:v2` and `topic:v2`. It preserves model,
dimension and artifact identity. On fresh databases, the space list still includes
both discarded seed spaces; the v2 revision and space take their creation time from
the revision they replace. Offline restore migrates a backup copy again and compares
every row with the live store, so a migration must never write the clock or a random
value: 0046 once did, and restore failed with `authority_changed` whenever a second
had passed. Grouping and topic-row headers retain
their prior shape with `someone: ` on meaningful lines only. Empty targets settle
without a model or vector table write. Topic definitions use just their authored
text.

The opt-in Experiment 9 checker and local test reproduce the **archived v1** recipe.
They do not measure v2 quality. Normal verification does not read the owner's corpus.
