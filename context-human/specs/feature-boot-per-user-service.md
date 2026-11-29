---
created: 2026-11-29
last_updated: 2026-11-29
status: complete
issue: 2
specced_by: autocatalyst
---
# Boot the per-user service

## What

Accomplice gains a background service for each Mac user. It runs independently of the app window, tells authorized callers when it is starting or ready, and saves configuration across restarts. It accepts calls only from the same machine and does not return secret values.

## Why

The app needs somewhere reliable to read and save a user's settings. A caller should be able to distinguish a service that is preparing its data from one that is not running. Starting a second copy must not put saved data at risk, and troubleshooting must not expose credentials.

## Personas

- **Enzo: engineering manager** — An Accomplice user whose saved settings should survive a restart. This feature adds no interaction to his app window; see the [product personas](../app.md#personas).
- **Contributor** — Installs, restarts, and verifies the development service. This is the direct user of the commands and endpoints in this issue.

## Narratives

### Start and check the service

A contributor installs the development launch agent. An authorized health check reports `starting` while the service prepares its database and `ready` when it can accept configuration writes. The same check without authorization reveals neither state.

The contributor starts another copy by hand to verify the guard. The second process logs `service already running` and exits without touching the application database or taking over the port. The supervised copy remains available.

### Keep settings across a restart

A contributor writes a development configuration record and stores a separate test credential. The record contains a reference to the credential, and the secret endpoint confirms only that the credential exists.

The contributor restarts the service through the supervisor. The same local access secret still authorizes the request, and reading the record returns the saved value and revision. Neither secret appears in the responses or logs.

## User stories

**Start and check the service**

- A contributor can register and remove the development launch agent without the signed app.
- A contributor can distinguish startup from readiness with an authorized health check.
- A contributor cannot use health or any other route without valid local authorization.
- A contributor can verify that a duplicate cannot open the application database or listen.
- A contributor can verify that a killed process does not leave a lock that prevents recovery.

**Keep settings across a restart**

- A contributor can write and read a record in a registered namespace.
- A contributor can tell a successful update from an invalid one by its response and revision.
- A contributor can set, check, and remove a named secret without reading its value over HTTP.
- A contributor can restart the service and find the same committed settings and access credential.
- A contributor can inspect startup and error logs without exposing submitted secrets.

## Goals

1. On a logged-in Mac, `pnpm nx run service:install-agent` starts the development service. An authorized `GET /health` reaches `ready`; the same request without credentials returns `401`.
2. A record written through `PUT /v1/config/:namespace/:key` returns with the same value and revision after `launchctl kickstart -k` restarts the agent. The original access secret still works in keychain mode.
3. A duplicate process exits promptly with a distinct non-zero status. After `SIGKILL` in an unsupervised test, a replacement can acquire the lock and become ready.
4. Automated tests observe `starting` over HTTP before migrations finish, verify rollback on migration failure, and find no test secret in any response or captured log.

## Non-goals

- Change log, durable jobs, and the background job worker (#3).
- OpenAPI, SDK, idempotent actions, and the live stream (#4); client supervision, keychain access, and origin allowlisting (#5).
- AI provider records and Slack integration or tokens (#7, #8). This issue provides their storage primitives only.
- Vector and full-text search tables (#6, #12).
- Signed packaging and installation of the service and launch agent (#24).

## High-level requirements

- The per-user launch agent is the only normal starter. No service process listens or opens the application database without first owning the per-user lock.
- Only launch settings come from the environment. The application database stores configuration records; the keychain stores credentials. An in-memory secret store is available for tests and CI.
- The local HTTP boundary checks the peer, host, origin, and access secret even for health. A caller without valid credentials cannot learn boot state.

## Related features

Depends on [the Nx scaffold (#1)](feature-nx-monorepo-scaffold.md). Blocks #3, #4, #8, and #24. Issue #5 consumes the launch label and keychain item identity; this issue does not change the Mac client.

## Design spec

Backend-only: no client screens or visual components change. The contributor installs the agent, checks health, writes configuration, restarts through launchd, verifies the saved record and access credential, and removes the agent. The startup and request behavior for that flow is specified below.

## Tech spec

### Introduction and overview

This issue implements the service envelope from the [central technical overview](../spec.md), [ADR-003: service topology](../adrs/adr-003-service-topology.md), [ADR-004: persistence](../adrs/adr-004-persistence.md), and [ADR-005: API and authorization](../adrs/adr-005-api-and-live-updates.md). [ADR-006](../adrs/adr-006-ai-provider-configuration.md) and [ADR-008](../adrs/adr-008-slack-integration.md) apply here only to keeping credentials out of configuration values. The scaffold supplies the service entry, store and contract packages, pinned tools, and build and test targets. The tables and endpoints below are new. No conversation-domain or client-state changes are required.

### System design and architecture

```mermaid
flowchart LR
    Launch[Per-user launch agent] --> Main[Service boot and lock owner]
    Caller[Authorized loopback caller] --> App[Fastify app]
    Main --> App
    Main --> Lock[OS-held lock file]
    App --> Secrets[SecretStore]
    Main --> Secrets
    App --> DB[Database worker and namespace registry]
    DB --> SQLite[(Application SQLite file)]
    Contract[Shared Zod contract] --> App
```

`apps/service` composes settings, lifecycle, access checks, routes, and the database worker. `packages/contract` owns wire schemas and inferred types and has no internal workspace dependencies. `packages/store` owns the SQLite connection, tables, migrations, configuration validation, and secret-store adapters. The app may depend on both packages; `store` does not import application, contract, or higher-layer schemas. Use the scaffold's workspace exports and Nx build ordering.

```mermaid
sequenceDiagram
    participant L as Launch agent
    participant S as Service
    participant C as Authorized caller
    participant D as Database worker
    L->>S: Start pinned Node and built entry
    S->>S: Validate settings, acquire lock, load or create bearer
    S->>S: Listen on 127.0.0.1 in starting state
    S->>D: Build registry, open database, and migrate
    C->>S: GET /health
    S-->>C: 200 starting, database unavailable
    D-->>S: Registry initialized and migrations committed
    S->>S: Publish ready
    C->>S: GET /health
    S->>D: Probe database
    S-->>C: 200 ready, database ok
```

### Detailed design

#### Settings, lifecycle, and lock

`apps/service/src/settings.ts` validates launch settings with Zod. Keep the default port in one exported constant. Errors name the setting and expected form, not the supplied value.

| Variable | Default | Accepted values |
| --- | --- | --- |
| `ACCOMPLICE_DATA_DIR` | `~/Library/Application Support/Accomplice/` | Nonempty absolute path, or `~/` expanded against the account home. Resolve to a canonical path after creating the directory. |
| `ACCOMPLICE_PORT` | `43127` | Decimal integer from 1 through 65535. |
| `ACCOMPLICE_LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, or `trace`. |
| `ACCOMPLICE_SECRET_STORE` | `keychain` | `keychain` or `memory`. |

`main.ts` reads settings, prepares private directories and logging, acquires the lock, then loads or creates the bearer before binding. The application database opens only after the listener is active in `starting`. Since `better-sqlite3` is synchronous, run the application connection and migrations in a Node worker thread so HTTP can respond while migrations run. The HTTP thread uses an asynchronous facade for probes and record operations. Publish `ready` only after the worker confirms registry initialization and a successful migration commit. `app.ts` exports `buildApp(deps)` with injected settings, secret store, database facade, clock, and lifecycle state. It assembles the app without binding a port or installing an agent.

In `lock.ts`, use a dedicated SQLite lock file, `service.lock.sqlite`, with rollback journaling, a held `BEGIN EXCLUSIVE`, and zero busy timeout. It is not the application database. The normal and development entries both resolve the effective user's account home through `os.userInfo().homedir`, not `$HOME`. The standard Accomplice directory under that home holds the canonical per-user lock even when `ACCOMPLICE_DATA_DIR` is overridden. If the canonical data directory differs, take a second exclusive lock file there after the per-user lock and release in reverse order. This prevents two instances for one user across overrides and two processes writing the same data directory. Skip the second lock if both canonical paths match.

Hold the lock connections until shutdown. Do not unlink the files or delete them as stale. The OS releases their held locks on process death, including `SIGKILL`. Record the choice in `context-agent/decisions/service-lock.md`. A test-only subprocess launcher supplies a temporary account home directly to the shared boot function as a dependency; it is not a setting. Neither shipped entry reads a home override, and the launch agent neither sets `HOME` nor passes a test home.

Lock contention logs `service already running` and exits `2` without loading the bearer, listening, or opening the application database. Other boot failures exit `1` after logging a safe reason and cleaning up resources already acquired. Do not classify I/O or permissions failures as contention. Install `SIGTERM` and `SIGINT` handlers before asynchronous startup work. Both take the same idempotent shutdown path: stop accepting requests, drain in-flight work, settle any database startup work and close the connection, release locks, flush logs, and exit `0` on success. A shutdown signal during startup prevents publication of `ready`. Unexpected loss of the database worker is fatal; an isolated failed health query is not.

#### Application database and migrations

Open `accomplice.sqlite` under the data directory. Use one `better-sqlite3` writer connection with `journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON`, and `busy_timeout=5000` milliseconds, set before migration. Pin a release compatible with the scaffold's Node version on macOS and Linux. Allow its build script using `pnpm-workspace.yaml`'s pnpm 12 `allowBuilds` map, the scaffold's equivalent of the issue's `onlyBuiltDependencies`, without broadening script permissions.

`packages/store` exposes `transaction(fn)` over the Drizzle connection. Its type rejects promise-returning callbacks. At runtime reject an async function and any thenable returned by another callback before commit so synchronous writes roll back. A callback must not schedule database work after it returns. Document the restriction in `context-agent/wiki/`.

Each service package defines its tables in its own `src/schema/*.ts`. `packages/store/drizzle.config.ts` discovers schema files through a repository-relative glob over workspace package sources. This is build-time discovery, not an upward import from `store`. Commit generated SQL and Drizzle journal and snapshot metadata under `packages/store/migrations/`. Resolve runtime migration assets relative to the built module or its build output, not the working directory. Include migrations in Nx build and test inputs.

Run pending migrations and their applied-migration bookkeeping in one transaction. Failure rolls back the entire pending batch and fails boot without advancing the journal. The first migration creates both tables and seeds the singleton `meta` row in the same transaction. A clean install needs no backfill; reopening does not reseed the identity.

| Table | Columns and constraints |
| --- | --- |
| `meta` | `id INTEGER PRIMARY KEY CHECK (id = 1)`; `database_id TEXT NOT NULL UNIQUE`, generated once from 16 random bytes encoded as lowercase hexadecimal. Issue #4 uses it to detect database replacement. |
| `config_records` | `namespace TEXT NOT NULL`, `key TEXT NOT NULL`, `value_json TEXT NOT NULL CHECK (json_valid(value_json))`, `revision INTEGER NOT NULL CHECK (revision >= 1)`, `updated_at_ms INTEGER NOT NULL`; composite primary key `(namespace, key)`. That key also supports listing a namespace by key. |

CI runs `drizzle-kit generate` against the committed schema and migration baseline and fails on added, modified, or untracked migration artifacts. Run the check even when only a higher-layer schema changes; it must not depend on `store` importing that package for affected selection.

#### Configuration registry and worker boundary

The database worker owns the live namespace registry. `packages/store` provides the registry and typed configuration API, but the service's worker entry imports and runs statically selected registration modules. The normal and development entries choose a fixed composition (`standard` or `development`) in code. Pass only that identifier and other cloneable startup data in `workerData`; never send a Zod schema, callback, module path supplied by a caller, or secret to the worker. The development composition registers `dev.test` with a strict `{ enabled: boolean, credential?: SecretRef }` schema; standard composition does not register it. Duplicate registration fails startup before the worker can report ready.

Fastify validates route parameters and the JSON envelope. The worker receives only cloneable operation data such as namespace, key, JSON value, and the timestamp from the injected app clock. The store's configuration API looks up the namespace and validates the value against its local Zod schema before writing. Persist only the parsed JSON value. Within one synchronous transaction, insert at revision `1` or replace the value and increment its current revision, even for an identical value. Return the committed record with `updated_at_ms` set to the supplied timestamp. List by key in ascending order; an unknown namespace is an error, not an implicitly created table or an empty list. Return typed success or stable error codes across the worker boundary, never Zod issues, raw exceptions, or the rejected value. Direct calls to the store API use the same registry and validation without HTTP.

The schema helper declares a secret field as the strict object `{ secretRef: "<name>" }`, including inside objects or arrays. Reject raw values and extra fields at secret slots. Store and return the reference without resolving it. Generic references may be dangling; provider-specific resolution and validation belong in later issues. Namespace authors must mark credential fields and reject undeclared fields on credential-bearing objects; the helper cannot infer that arbitrary ordinary text is sensitive.

#### Secret stores

`SecretStore` exposes `get`, `set`, `delete`, and `has`. Missing items are distinct from backend failures. Use a macOS keychain adapter backed by `@napi-rs/keyring`, subject to compatibility on the pinned toolchain, and record the selected binding in `context-agent/decisions/keychain-binding.md`. Load it only in keychain mode; never silently fall back to memory. The in-memory adapter loses its contents when the process exits.

Use one shared keychain service identifier and one reserved item-name constant for the local access credential; document both for #5. Under the lock, generate 32 random bytes on first boot and store them as unpadded base64url. Later starts reuse the existing item. A malformed existing value or failed read/write aborts boot rather than rotating or accepting an ephemeral credential. Public secret routes cannot read, replace, or delete the reserved item.

#### HTTP contract

Register the Fastify Zod validator and serializer compilers. `packages/contract` owns schemas for health, parameters, bodies, success responses, and `{ error: { code, message } }`; infer TypeScript types from those schemas. Names and keys are case-sensitive ASCII identifiers of 1–64 characters matching `[A-Za-z0-9][A-Za-z0-9._-]*`. Reject malformed parameters or strict body envelopes with `400 invalid_request`, invalid namespace values with `400 invalid_config`, and oversized input with `413 payload_too_large` (1 MiB Fastify body limit). Use fixed error bodies for unexpected failures (`500 internal_error`) and unavailable storage (`503 storage_unavailable`). Do not reflect incoming identifiers or values in errors. Send `Cache-Control: no-store`.

| Method and path | Input and result |
| --- | --- |
| `GET /health` | No body. Returns `{ status: "starting" \| "ready", version, database: "ok" \| "unavailable" }`, with `version` from the service build. `200 starting/unavailable` until migrations commit and startup completes; once ready, run `SELECT 1` and return `200 ready/ok` or `503 ready/unavailable`. A failed probe does not return the service to startup. |
| `GET /v1/config/:namespace` | `200 { namespace, records }`, where `records` is a key-sorted array of `{ namespace, key, value, revision, updatedAtMs }`. An empty registered namespace returns an empty array; an unknown namespace returns `404 unknown_namespace`. |
| `PUT /v1/config/:namespace/:key` | `{ value }` with a JSON value. `200` with the committed record in the shape above; `404 unknown_namespace` if not registered. |
| `PUT /v1/secrets/:name` | `{ value }` with a nonempty string; `200 { name, present: true }`. |
| `GET /v1/secrets/:name` | `200 { name, present }`; `present` is `false` for a missing secret. Never retrieves a secret for serialization. |
| `DELETE /v1/secrets/:name` | `204` with no body, including when the item did not exist. |

Apply the peer, Host, bearer, and origin guards first, including in the not-found handler. For requests that pass those guards, `GET /health` is handled in either state. Every other method or path, including an unknown route, returns `503 starting` while starting, before body parsing, route validation, or storage access. Once ready, unknown methods and paths return a generic `404`, and all three secret routes return `403 reserved_secret` for a valid request targeting the access item. Disable Fastify's automatic HEAD routes. Health is the sole unversioned endpoint.

#### Development launch agent

`apps/service/src/launch-agent/` generates a plist from one label constant, `com.accomplice.service.dev`. Set `RunAtLoad` to boolean `true` and `KeepAlive` to a dictionary containing only `SuccessfulExit: false`. A supervised process that exits `0` after graceful shutdown stays down until explicitly started or registered again. A supervised exit `2` is unsuccessful: launchd retries it subject to its throttling; the lock remains authoritative on every attempt. A hand-started duplicate is not supervised and is not retried. A signal-caused exit such as `SIGKILL` triggers restart while the job is registered.

Use absolute `ProgramArguments` for the resolved pinned Node binary and built development entry, which calls the same boot function as `main.ts` with development composition. Use XML-safe serialization. Populate `EnvironmentVariables` only with validated launch settings, never a bearer, `HOME`, or a test override. Put stdout and stderr logs in the data directory.

`pnpm nx run service:install-agent` builds the service, validates the pinned executable, writes `~/Library/LaunchAgents/<label>.plist`, and runs `launchctl bootstrap gui/<uid> <plist>`. Reinstall replaces only this job. `pnpm nx run service:uninstall-agent` runs `launchctl bootout gui/<uid>/<label>` before removing the plist, leaving the database, logs, and keychain items alone. Uninstall tolerates an absent job or file but reports other failures. Both commands are uncached and macOS-only and fail clearly outside a GUI login session. Preserve `@accomplice/service`; use a forwarding Nx project if the pinned Nx version does not resolve the required `service:*` spelling directly. Use `launchctl kickstart -k gui/<uid>/<label>` to exercise supervised restart. A signal alone is not uninstall.

### Security, privacy, and compliance

Bind only to `127.0.0.1`. Check the socket peer is `127.0.0.1`; ignore proxy and forwarded headers. Accept only `Host: 127.0.0.1:<port>` or `Host: localhost:<port>` for the configured port. Invalid peers or hosts receive a generic `403`. Verify the bearer for every request on the allowed boundary. Parse one bearer token and compare fixed-length bytes in constant time. Missing, malformed, and wrong credentials receive the same `401 unauthorized`. After authorization, refuse any request with an `Origin` header with `403`; no origins are allowlisted yet. Do not grant CORS preflights or emit access-control allow headers. A rejected request cannot infer boot state.

Keep the data directory and logs private to the OS user. Never place credential values in SQLite, the plist, environment settings, HTTP responses, or logs. Use explicit response mapping and response schemas. Use safe fixed messages for validation and storage failures; never expose raw database or keychain exceptions. This design protects the service boundary, not against someone who can already read the OS account's keychain.

### Observability

Write structured Fastify logs to a private file in the data directory. Log startup transitions, shutdown, lock contention, bind failures, and migration or keychain failures with safe stages and error categories. Failures before file logging is available go to stderr. Disable automatic logging of request URLs, headers, and bodies. If logging requests, emit method, static route template, status, and duration only. Redact authorization headers and secret-marked fields as a second guard. Do not log record values, raw exceptions, or interprocess messages containing test credentials. Metrics collection, alerting, and log shipping are out of scope.

### Testing plan

- **Unit and store tests:** Verify settings, all four connection pragmas, stable database identity, rollback of a failed pending migration batch, and type and runtime rejection of asynchronous transactions. Call the store API directly with a valid write, an invalid value, a raw credential in a marked field, and an unknown namespace; verify typed failures and no change to the saved value or revision on failure. Verify the development worker loads `dev.test`, the standard worker does not, and duplicate registration prevents readiness. Check exact plist values, paths containing spaces, and `plutil -lint` on macOS.
- **HTTP integration:** Hold migrations at a controlled barrier and use a bound listener to observe `200 starting/unavailable`. Assert that an authorized registered non-health route and an authorized unknown path both return `503 starting`; after readiness the unknown path returns `404`. Without a valid bearer on an allowed peer and Host, assert the same `401` in both states. Cover the Host and peer guards, refused origins and preflights, failed database probes, invalid input, and reserved secret operations. Create recognizable synthetic secrets, call every route including failure paths, and check that no response or captured log contains either the submitted secret or the bearer.
- **Built process integration in common CI:** Replace the scaffold's exits-immediately smoke test. Spawn a test-only JavaScript launcher with `process.execPath` and a private Node child-process IPC channel. The launcher imports the emitted service boot code. Before calling boot it receives a temporary fixture home and a parent-generated 32-byte bearer over IPC, seeds a fresh in-memory `SecretStore` at the reserved item name, and passes both dependencies directly to boot. The parent already knows the bearer and uses it for HTTP; the child does not send it back. Close the channel after setup. Do not put the bearer in files, arguments, environment, logs, HTTP responses, or assertion output. The launcher is a test fixture only and is not part of the normal or development entry or launch-agent build output.
- **Process scenarios:** Use the same fixture home and database path for replacement processes, but generate and seed a different bearer for each child. Use that child's bearer to verify ready after `SIGKILL` and to read back the previously committed `dev.test` value and revision after restart. Exercise duplicate exit `2` before listen or application database open, including across data-directory overrides, graceful signals, and lock release on bind or migration failure. Use unique temporary homes and ports, bounded readiness polling, and process cleanup. These tests prove lock recovery and SQLite persistence, not bearer persistence.
- **Mac launch and keychain integration:** Run a separate automated suite in a disposable GUI login session with the actual development entry and canonical account lock. Install the agent, read the real keychain item without printing it, then check authorized ready and unauthenticated `401`. Write a configuration record and a separate secret, run `kickstart -k`, and verify the original bearer still works and the record and secret presence survive. After registration, verify a graceful exit stays down and an explicit start works again. Verify a hand-started duplicate logs contention and exits `2`, and a supervised `SIGKILL` triggers restart. Uninstall and verify the job is gone. Bearer persistence across real restarts is verified only by this keychain suite; plist lint and common CI are not substitutes.

### Alternatives considered

- **PID marker file:** Simple but can remain after `SIGKILL`; deleting it introduces stale-owner races. The OS-backed SQLite lock reuses the approved native dependency and needs no marker cleanup.
- **Synchronous migration on the HTTP thread:** Fewer moving parts, but health cannot respond during a long migration. The database thread keeps the listener responsive without adding a writer or the job worker from #3.
- **Validate namespace schemas only on the HTTP thread:** Avoids registration in the database worker, but weakens the direct store API. Static worker-side registration keeps typed validation and persistence together without serializing Zod objects.
- **Boolean `KeepAlive: true`:** Simpler, but launchd would restart after graceful exit too. `SuccessfulExit: false` keeps crash recovery and lets a clean shutdown stay down.

### Risks

- **Native compatibility and keychain prompts:** Prove frozen install and SQLite load on the pinned Node version on both platforms. Verify unattended keychain access in the disposable Mac session; fail closed rather than substituting memory or plaintext in the real launch flow.
- **Launch retry on contention:** A supervised duplicate may retry with throttling until the lock is free. Use bootout to stop the supervised job; never delete the lock file to stop retries.
- **False passes in process tests:** Use explicit readiness and migration barriers, isolated account fixtures, unique ports, and bounded waits. Assert exit status and output separately from HTTP. Separate supervisor restart, lock recovery, configuration persistence, and keychain persistence in test results.
- **Migration drift or missing assets:** Run the drift check in common CI and boot emitted code from outside the repository working directory in an integration test.

## Task list

Planning only. If split, land the first two stories together as the authenticated boot and health slice. Follow with configuration and secret routes, development launch commands, and full endpoint leak verification. Baseline safe logging is required in the first slice.

- [ ] **Story: Own startup and persistence**
  - [ ] **Task: Validate launch settings**
    - **Description**: Add `settings.ts` with shared defaults, Zod validation, account-home resolution, and private directory handling.
    - **Acceptance criteria**:
      - [ ] Defaults and overrides parse as specified. Invalid settings fail before locking without echoing input.
      - [ ] Tests cover invalid ports, unknown store and log levels, paths with spaces, and ordinary startup ignoring a changed `HOME` for the canonical lock.
    - **Dependencies**: Scaffold (#1).
  - [ ] **Task: Open SQLite and hold instance locks**
    - **Description**: Approve the SQLite native build under pinned pnpm, add the store connection and sync transaction helper, and implement `lock.ts` with dedicated lock files.
    - **Acceptance criteria**:
      - [ ] Verify all four pragmas and reject async or promise-returning transactions at type and runtime boundaries, including rollback of synchronous writes before a thenable return.
      - [ ] Same-user contention fails even across data-directory overrides; lock I/O failures are distinct. Record the lock decision and transaction restriction.
    - **Dependencies**: Task: Validate launch settings.
  - [ ] **Task: Ship and check the first migrations**
    - **Description**: Define the two tables, configure schema discovery, ship migrations, and add the CI drift check.
    - **Acceptance criteria**:
      - [ ] A new database gets both tables and one identifier; reopening preserves it. Failure in a pending batch rolls back schema changes and migration bookkeeping.
      - [ ] Emitted code locates migration files outside the repository working directory. CI fails on drift even if only a higher-layer schema changed.
    - **Dependencies**: Task: Open SQLite and hold instance locks.
  - [ ] **Task: Add the secret store and bootstrap credential**
    - **Description**: Implement both adapters and load or create the reserved credential under the lock.
    - **Acceptance criteria**:
      - [ ] First boot stores a 32-byte credential; reusing the same store reuses the item. Invalid values and backend failures fail closed.
      - [ ] Memory mode needs no native keychain module on Linux. Document the binding choice and shared keychain identity.
    - **Dependencies**: Task: Validate launch settings.
- [ ] **Story: Serve authenticated readiness**
  - [ ] **Task: Build the guarded Fastify app**
    - **Description**: Export `buildApp(deps)` and wire shared health and error schemas, safe logging, and guards in the specified order.
    - **Acceptance criteria**:
      - [ ] Requests on the allowed peer and Host without a valid bearer return the same `401` before and after readiness.
      - [ ] An authorized unknown path returns `503 starting` before readiness and `404` afterward. A failed ready-state probe returns `503 ready/unavailable`.
      - [ ] Tests cover peer, Host, origin and preflight refusal, and sensitive request data is absent from captured logs.
    - **Dependencies**: Task: Add the secret store and bootstrap credential.
  - [ ] **Task: Wire process lifecycle and database worker**
    - **Description**: Coordinate listener, worker startup, readiness publication, and cleanup.
    - **Acceptance criteria**:
      - [ ] The bound listener serves authorized starting health while migration is held; it reports ready only after successful worker startup and migration commit.
      - [ ] Both graceful signals stop admission, close the database, release locks, and exit `0`. A signal during startup never publishes ready.
    - **Dependencies**: Task: Build the guarded Fastify app; Task: Ship and check the first migrations.
  - [ ] **Task: Test compiled startup and lock recovery**
    - **Description**: Launch the emitted boot code through the test fixture, injecting account home and a per-child memory bearer over private IPC.
    - **Acceptance criteria**:
      - [ ] The fixture alone accepts the injected home and seed; the seed never appears in files, arguments, environment, logs, HTTP responses, or assertion output.
      - [ ] A duplicate exits `2` before listening or opening the application database, even with a different data directory under the same fixture home. A replacement after `SIGKILL` reaches authorized ready with the replacement's own seed.
      - [ ] Bind and migration failures exit `1` and release the lock; both graceful signals exit `0`.
    - **Dependencies**: Task: Wire process lifecycle and database worker.
- [ ] **Story: Persist configuration and manage secret references**
  - [ ] **Task: Add typed configuration records**
    - **Description**: Implement the typed store API, secret-reference helper, and synchronous record reads and writes. Compose namespace registrations inside the database worker.
    - **Acceptance criteria**:
      - [ ] The worker loads registrations from its static composition. Only cloneable data and stable error codes cross the worker boundary. `dev.test` is development-only, and duplicate registration fails startup.
      - [ ] Direct store tests verify unknown namespaces, sorted reads, revision increments, and unchanged rows and revisions after invalid writes, including raw values at nested credential fields.
    - **Dependencies**: Task: Ship and check the first migrations; Task: Wire process lifecycle and database worker.
  - [ ] **Task: Expose configuration and secret routes**
    - **Description**: Add the five routes, shared Zod schemas, explicit response mapping, and safe error handling.
    - **Acceptance criteria**:
      - [ ] HTTP tests check request and response shapes, namespace errors, absent secrets, and protection of the reserved access item.
      - [ ] Write `dev.test` in one process and read the same value and revision from its replacement using the replacement's distinct IPC-seeded bearer.
      - [ ] Tests create a known secret, call every route including failure paths, and find neither the submitted secret nor the bearer in responses or logs.
    - **Dependencies**: Task: Add typed configuration records; Task: Test compiled startup and lock recovery.
- [ ] **Story: Run and verify the development agent**
  - [ ] **Task: Install and remove the development launch agent**
    - **Description**: Generate the plist and add uncached install and uninstall Nx targets under the required spelling.
    - **Acceptance criteria**:
      - [ ] The plist unit test asserts `RunAtLoad: true`, `KeepAlive: { SuccessfulExit: false }` with no other keys, the label, absolute pinned executable and entry, data-directory log paths, and only the allowed settings, with no `HOME` override. Run `plutil -lint` on macOS.
      - [ ] Install bootstraps the GUI job; uninstall boots it out before removing the plist and does not remove user state.
    - **Dependencies**: Task: Expose configuration and secret routes.
  - [ ] **Task: Verify supervised restart on macOS**
    - **Description**: Add the disposable GUI-session suite using the actual installed service and keychain.
    - **Acceptance criteria**:
      - [ ] The installed service reaches authorized ready and returns `401` without a bearer. A hand-started duplicate exits `2` and logs contention.
      - [ ] `kickstart -k` preserves the original keychain bearer, secret presence, and record value and revision. A clean supervised exit stays down; `SIGKILL` restarts a registered job. Uninstall leaves no registered job.
    - **Dependencies**: Task: Install and remove the development launch agent.
  - [ ] **Task: Document service operations and boundaries**
    - **Description**: Update the agent code map, commands guide, and relevant database and API notes alongside each module change.
    - **Acceptance criteria**:
      - [ ] `context-agent/wiki/code-map.md` covers boot, lock, launch agent, auth, connection, transactions, schema discovery, migrations, configuration registry, and secrets.
      - [ ] `context-agent/wiki/commands.md` explains local execution, launch defaults, install and uninstall, migration generation and drift checks, supervisor exit behavior, and safe health checks and log inspection without printing credentials.
    - **Dependencies**: Task: Install and remove the development launch agent; Task: Ship and check the first migrations.
