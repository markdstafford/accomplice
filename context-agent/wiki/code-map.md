# Code map

> How agents navigate the codebase. Keep this current: whenever you add, move, or significantly
> change a module, update the relevant section in the same change.

## Nx projects

| Path | Name | Declared tags | Purpose |
| --- | --- | --- | --- |
| `apps/service` | `@accomplice/service` | `type:app`, `scope:service` | Service entry point and composition root. |
| `apps/mac` | `@accomplice/mac` | `type:app`, `scope:client` | React web shell and native Tauri window. |
| `packages/contract` | `@accomplice/contract` | `scope:contract` | Shared API schemas and types. |
| `packages/sdk` | `@accomplice/sdk` | `scope:contract` | Client access through the contract. |
| `packages/store` | `@accomplice/store` | `scope:service`, `layer:platform` | Persistence. |
| `packages/jobs` | `@accomplice/jobs` | `scope:service`, `layer:platform` | Background work. |
| `packages/ai` | `@accomplice/ai` | `scope:service`, `layer:platform` | AI provider configuration and calls. |
| `packages/embeddings` | `@accomplice/embeddings` | `scope:service`, `layer:platform` | Embedding generation. |
| `packages/properties` | `@accomplice/properties` | `scope:service`, `layer:concept`, `concept:properties` | Property definitions and values. |
| `packages/sources` | `@accomplice/sources` | `scope:service`, `layer:concept`, `concept:sources` | Source connector contracts and ingestion. |
| `packages/source-slack` | `@accomplice/source-slack` | `scope:service`, `layer:concept`, `concept:sources` | Slack connector. |
| `packages/participants` | `@accomplice/participants` | `scope:service`, `layer:concept`, `concept:participants` | Participant identity and relationships. |
| `packages/conversations` | `@accomplice/conversations` | `scope:service`, `layer:concept`, `concept:conversations` | Conversation formation and membership. |
| `packages/lifecycle` | `@accomplice/lifecycle` | `scope:service`, `layer:concept`, `concept:lifecycle` | Conversation outcome, state, and fidelity. |
| `packages/topics` | `@accomplice/topics` | `scope:service`, `layer:concept`, `concept:topics` | Topic ownership and assignment. |
| `packages/attention` | `@accomplice/attention` | `scope:service`, `layer:concept`, `concept:attention` | Attention and importance judgments. |
| `packages/views` | `@accomplice/views` | `scope:service`, `layer:concept`, `concept:views` | View definitions and results. |
| `tools/boundary-check` | `boundary-check` | `type:tool` | Non-shipping lint policy conformance tests. |
| `tools/service` | `service` | `type:tool` | Forwards the development launch-agent Nx targets. |

Nx discovers the two apps as applications. Nx 24.1.0 also adds `npm:private` to nodes backed
by private workspace manifests. This is inferred package metadata, not a configured boundary tag.

## Workspace wiring

- `nx.json` defines the common targets and named inputs. Project files opt into those targets and
  override web/native commands or test prerequisites where necessary.
- `apps/service/src/main.ts` and `development.ts` select fixed compositions and call `boot.ts`.
  `settings.ts` owns launch settings and private paths; `lock.ts` holds the account and data locks.
  `access.ts` bootstraps and checks the bearer; `app.ts` owns guards, readiness and versioned routes.
- `apps/service/src/database-client.ts` implements the async facade over `database-protocol.ts`.
  `database-worker.ts` opens the writer after listen and loads the static namespace composition
  from `namespaces.ts`. `jobs.ts` composes worker recovery and recurring log retention before
  readiness. The writer composes and seals `Properties` before starting jobs. `job-fixture.ts`
  supplies the synthetic crash/restart producers and downstream jobs. `properties-crash.int.test.ts`
  uses the emitted worker in a child process and waits for post-commit readiness before SIGKILL;
  it does not use HTTP or add operations to the writer protocol.
- `apps/service/src/launch-agent/` renders and registers the development job. The separate GUI
  test runs only when enabled in a disposable login account.
- `packages/contract/src/routes.ts` owns catalog metadata, `service.ts` REST wire
  schemas, `live.ts` snapshots/markers/SSE unions, and `scratch.ts` dev schemas.
  `openapi.ts` derives full and released projections; `compatibility.ts` compares
  resolved schemas. `openapi/v1.json` is generated; `openapi/baseline/v1.json`
  records the first released projection. `tools/contract` exposes the generator.
  `apps/service/src/released-contract.test-support.ts` validates raw REST and
  SSE replies using that committed baseline, not the current Zod catalog.
  `scratch-cache.test-support.ts` is the independent consumer used by loopback
  restart and recovery tests to compare full cache state with a snapshot.
- `packages/sdk/src/rest.ts` implements the catalog-backed client and typed retries;
  `stream.ts` owns stream parsing, callback sequencing, watchdog and holdback.
- `apps/service/src/http-contract.ts` registers guarded operations, and
  `actions.ts` manages in-flight identities and composes worker effects.
  `managed-secrets.ts` coordinates logical reads, staging, activation, and cleanup;
  `secret-process.test.ts` tests lost replies and restart against the emitted
  service routes and writer without a GUI or socket.
  `apps/service/src/live/` owns the publication permit, markers, provider registry,
  replay planning and socket lifecycle. `apps/service/src/dev/scratch/` supplies
  fixture-only effects and the projection. `tools/service/scratch/` demonstrates
  the SDK. See [live views](live-stream.md).
  `packages/store/src/database.ts` owns the SQLite connection, synchronous transactions, and
  migration runner, including rollback-only transactions for failed multi-step writers.
  `src/schema/`, `drizzle.config.ts`, and `migrations/` hold the schema, discovery
  glob, and migration history. `src/change-log.ts` validates kinds, reads ordered positions and
  snapshot heads, signals commits, and prunes retained prefixes. `src/configuration.ts` provides the registry and typed record API;
  `src/actions.ts` owns durable receipts and retention, with its tables and the
  scratch table in `src/schema/actions.ts`.
  `src/secret-metadata.ts` owns slot, binding and cleanup queries and receipt
  scopes; `src/schema/secrets.ts` defines their tables. `src/secrets.ts` and
  `src/keychain-helper.m` own the memory and native adapters and private slot fence.
- `packages/jobs/src/schema/jobs.ts` defines durable jobs and attempts discovered by the store
  migration glob. `queue.ts` owns registration, SQLite transitions, compatibility, and publication
  guards and exact payload-derived keys. `worker.ts` owns the local key gate, slot/admission scheduling, and lifecycle;
  `destinations.ts` owns token buckets and permits. `tuning.ts` holds class ranks and defaults.
  See [job authoring](jobs.md).
- `apps/mac/src/index.ts` exports the placeholder React component. Vite builds the web assets.
  The native shell is in `apps/mac/src-tauri`; common commands neither compile nor need it.
  Native Rust checks depend on the Mac web build because Tauri embeds those assets at compile time.
- `eslint.config.mjs` owns the import policy. The Mac imports contract-scope libraries only.
  The service app can compose service and contract libraries. Platform code can import other
  platform code. Concepts can import platform and contract libraries, their own concept, and
  listed upstream concepts; lifecycle and topics cannot import each other. SDK can import
  contract, which has no internal dependencies. No project can import an app or the test tool.
- Boundary fixtures live in each importing project's `src/__boundary_fixtures__/`. The tool at
  `tools/boundary-check` resolves them via the locator used by the Nx ESLint plugin and lints
  them with the actual repository config. The files never become real dependencies. The allowed
  platform fixture uses store → AI because jobs → store makes the reverse edge a cycle.
- `tools/hash-boundary-inputs.mjs` hashes cross-project metadata for lint and additionally
  hashes sources and fixtures for boundary tests. This does not introduce project edges.
- `.github/workflows/ci.yml` runs common and native CI. `tools/project-selected.mjs` validates
  Nx's JSON selection. `tools/build-mac-bundle.mjs` checks the native CLI pin before bundling.

See [commands](commands.md), [service storage and local API](service-storage.md), and
[testing](../standards/testing.md).

## Properties core

- `packages/properties/src/definitions.ts` owns item and property registration, key encoding, kind
  schemas, view capabilities, and grouping. `evidence.ts` owns provenance schemas, material
  clocks, access checks, and read sets.
- `properties.ts` owns guarded effective/computed reads and search in caller-provided snapshots,
  authored and source writes, material reports, one-hop freshness, withdrawal/gain, and atomic
  events and reactions. `storage.ts`
  owns scoped SQLite snapshots, slot replacement, the effective content comparison, indexed
  dependency lookups, cleanup of unregistered snapshots, and cycle detection.
- `computers.ts` binds definitions to durable jobs and supplies the scoped read context and
  three publication guards. `tuning.ts` owns model debounce and maximum wait.
- `schema/properties.ts` defines the tables discovered by the store migration glob.
  `packages/store/migrations/0002_properties_core.sql` adds the tables and FTS5 index.
  `search.ts` maintains current projections, name evidence, and guarded FTS matching.
- See [property authoring](properties.md) and the [production registry list](property-schema.md).

## Local, gitignored working areas

- `data/`: the real Slack sample (`data/slack-sample/`) and lab data scripts and outputs
  (`data/lab/`). Never commit.
- `.venv-embed/`: Python environment for local embeddings (Qwen3-Embedding-0.6B via sentence-transformers).
- `context-human/notes/`: roadmapping working notes.
