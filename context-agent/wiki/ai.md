# AI configuration and jobs

- The fixed seven-task catalog lives in `packages/ai/src/tasks.ts` and is mirrored
  in the contract. Seed values in migration 0006 match `defaults.ts`. The two
  language model IDs are owner-pending sentinels: set actual model IDs before
  configuring a credential; the placeholders never go to inference. The default
  Qwen3 F16 pin uses separate unit/topic recipe IDs. Migration 0009 adopts
  revision `local:2` only for the untouched default; see [embeddings](embeddings.md).
- Profile rows and immutable revisions cross-reference each other. Inserting a
  profile and its initial revision uses deferred foreign keys within one writer
  transaction. Append revisions for real endpoint execution changes, not
  credential rotation or endpoint rename. Old snapshots contain credential
  identity, not a secret reference or a Keychain slot.
- Writer actions inspect and normalize before probes, then fence the snapshot
  and commit the edit, readiness/unblocks, space changes and receipt together.
  The first background local-model poll can repeat startup recovery's result;
  it does not rewrite the check timestamp. Remote edits use committed local
  readiness at commit, not as a prepare-time fence. Space changes only fence
  edits that select a space. See [AI edit fencing](../decisions/ai-edit-fencing.md).
  An embedding preview binds approval to the candidate and active registry
  dependencies and does not reserve a secret slot, probe, or record a receipt.
  Confirmation tokens are boot-local. Use a new action key after approval.
- AI credential names in the private binding namespace start with `ai:`, which
  public generic secret identifiers cannot address. Credential writes use the
  existing staged Keychain slots and receipt scopes. The staged slot stays
  protected during a probe without locking the secret-operation queue. The
  HTTP process reconciles missing bytes and is the only process that reads keys
  and connects to providers. Literal credential-free HTTP loopback uses direct
  HTTP with no proxy, cookies, auth or redirects.
- Job types call the service's `AiJobs.generateStructured` or `embed` with their
  Zod schema/input, existing publication guards and reference-only payload.
  Return any block/deferral disposition to #3; a finished handoff must not be
  published. A validated value still needs the caller's conditional commit.
  Copy the frozen provenance into the consumer's artifact; in Properties map
  `provider` to endpoint/runtime and `profileRevision` to the numeric revision.
- The first admitted usable resolution is pinned by (job ID, last trigger
  sequence), atomically with the first usage reservation. Repairs and retries
  use the pin, even if the route/profile changes. Recheck endpoint execution and
  credential generation before every dispatch. A confirmed withdrawal
  conditionally carries the original obligation forward; the queue preserves a
  newer pending same-key payload. The successor, stale refresh or ordinary
  continuation resolves independently. A missing binding observation is
  fenced against credential version in both readiness and handoff paths.
- The embedding worker checks exact active membership and uses space-scoped
  resolution and unblock reasons. Discarded and retired memberships stay
  permanent; reselecting a retired identity creates a fresh activation.
  `embedding-space.changed` wakes the worker; persisted checkpoints and registry
  rows are the recovery source.
- The service subprocess fixture runs the emitted writer, HTTP routes and SDK
  using injected HTTP and provider fetch, with a synthetic grouping schema.
  It does not prove native transport (#30); regular tests never send requests
  to a real AI endpoint or managed-model publisher. The seed-replay test closes
  the writer before replaying historical SQL, then waits for a restarted worker's
  ready IPC response to verify persisted choices. The space confirmation test
  seeds its initial serving space before launch. A second SQLite writer after
  readiness previously invalidated the embedding worker's deferred transaction
  (`SQLITE_BUSY_SNAPSHOT`). Immediate writes don't change the single-writer rule.
  See [commands](commands.md).
- The Settings modal and confirmations use Radix Dialog. The AI sections use
  an ARIA tablist with roving keyboard focus; the offline build did not have
  the separate Radix Tabs dependency.
- The AI GET reconciliation path uses the private slot's presence check, not
  its bytes. A locked/failing Keychain marks only that credential and its
  routes (`credential-unavailable`) until presence can be checked again. In
  storage, `invalid` with `keyPresent = false` means unavailable, not a
  confirmed absence or a provider rejection. The temporary state preserves
  endpoint and revision checks; a successful presence probe can restore
  readiness but does not itself authenticate to a provider.
- See [provider evidence](../decisions/ai-provider-evidence.md) for the
  capability precedence, error classification, and strict-schema fallback.

## Runtime inference health and spending

- Migration 0047 adds the writer's `ai_check_retry` and
  `ai_timeout_diagnostics` records. Their clock and batch updates are not
  Properties writes. The API diagnostic is separate from endpoint recovery; a
  matched pending diagnostic may be resolved by a newer usable live result.
  At the deadline, the drain adopts a live successor or calls the recipe owner
  (Asks, Attention, Grouping, Embeddings, Topics, Generated Properties or Lifecycle)
  to enqueue from current records. The new carrier inherits the slot and its
  trigger fence, not the terminal Jobs payload.
  A Team-to-API route change moves the waiting slot to the new endpoint before
  the deadline, so Team permission and availability no longer gate it. At
  release the pinned Team carrier attaches the slot to the guarded continuation
  before finishing. The continuation checks the captured input before using
  the saved phase; a different input starts its own schedule.
- A deferred destination wait never takes capacity. API and Team opt in to
  grant-started guards, with shorter pre-grant waits when the handler has less
  headroom. The reply coordinator releases the AI marker on block or defer,
  but preserves a Slack source hold. Covering generation can retire an exact
  authorized reply version without finishing the old check.
- `ai-incomplete-checks.ts` seeks on the writer's content-free status projection.
  Access filtering happens before lookahead and before computing ownerless dates.
  Its conversation label can use an admitted stored title, never a message
  excerpt. A cursor seals the viewer and read fence, and the HTTP handler submits
  the bounded reply inside the reader's publication turn. Settings opens the
  exact preview through its existing admission route without sending an action.
- Authorized execution captures a content-free basis before dispatch. Terminal
  Jobs evidence makes pre-send exhaustion visible without treating an admitted
  lease loss as exhaustion. Status excludes completed carriers; bounded AI
  retention retires their rows and materializes execution stops. Asks keeps a
  stopped reply's trigger fence for covering publication, supersession or
  withdrawal, not as a reason to check again or hold detection.
- Writer storage gates are read before the HTTP publication turn; status joins
  them to current authorized retry rows. After settlement can save, API uses its
  ordinary probe and Team uses matching inspection plus one real trial.
  Failures in later producer publication transactions still use those producers'
  existing Jobs recovery behavior.
- A positive Team mismatch settles the prior send as indeterminate (or proved
  not sent), then requires a matching inspection and explicit owner resume.
  Permission expiry does not retire a still-current schedule. Waiting status
  shows the current owner, provider or storage blocker even if the saved slot
  originally had a different reason.

- Discovery checks remain configuration evidence. Successful models-list reads never clear
  runtime pauses. Endpoint, route and readiness GETs project only the safe committed
  health fields; diagnostics stay in private usage and worker logs. Catalog GETs can
  start background Keychain presence reconciliation but do not await it.
- `ai_endpoint_runtime` records a binding and generation, the failed operation, a
  persisted due time, a carried delay, and small rejection streaks. The writer rechecks
  health before pacing and at admission. The same destination slot stays occupied through
  usage settlement and pause/probe scheduling. A dispatched sibling cannot clear a
  pause. Only a usable, current inference probe can wake the endpoint dependency.
- `ai_input_budgets` stores opaque basis digests and a two-reservation ceiling. The
  digest combines the canonical logical key, revision, request and recipe fingerprint;
  live and bulk attention use the same logical key. Lease loss preserves possible
  charges. Request stops and stop evidence are independent of the paid count. A
  successful probe may clear the current streak and authorize a limited rerun of its
  triggering ambiguous basis; generic endpoint recovery does not reset other stops.
- Usage records type, status, safe structured code, retry floor, invalid stop reason,
  effective output ceiling and reasoning tokens when known. Reasoning is part of output.
  Probes have their own usage kind. OpenAI-compatible grouping defaults to 4,096 total
  completion tokens and preserves explicit profile caps. Stop evidence takes precedence
  over JSON validation, and truncation and refusal never use the structured repair.
- The versioned dead-work audit classifies existing dead rows in batches of 100. It
  doesn't execute saved payloads. The same-key historical billing gate is intentionally
  conservative: an old charge cannot establish a fresh budget for that key/revision.
  Automatic re-drive of mixed legacy model cases with proven replay-safe inputs still
  needs direct producer integration.

## Claude Team (#104)

- The host's byte-identical recovery bundle verified in the run workspace. SHA-256:
  `2a7a2645a242f0207fd962666e0d821c95cef36d17320015a7d83bda69a72ace`.
  Its only ref was `bd2f4ad79068e1296a3f70291a75404b5ea9fb56`; main
  `8a960e1543b61a6a43d8f201ef6e3ce60b4e5452` and that candidate share prerequisite
  `1e2ff34dbd9714f1db52b7a9c85b7ea0720bafd9`. Recovered the app/package changes onto
  current main without changing the canceled branch, old spec, lifecycle 0036, or CI selection.
- A language revision may target `subscription:claude-team`: an immutable binding revision, not
  an endpoint or a secret. Extended catalog reads expose that target to Settings. Embeddings
  cannot use it. ChatGPT Business has no enabled runtime target.
- `claude-inspect.ts` owns the isolated child. It compares first-party CLI Team sign-in against the
  SDK session's named account and organization, requires the exact selected model to be acknowledged,
  checks MCP status, and yields one prompt on that same session. It also verifies terminal session,
  model and completion evidence. A denied check yields nothing. SDK 0.3.346 is a pinned service
  dependency; the SDK's bundled executable and unused MCP peer are excluded. The separate published
  Code executable is checked at `~/.local/share/claude/versions/2.1.328`. The known pair and
  `claude-haiku-5-5` are the only supported execution path.
- The [Team guard decision](../decisions/claude-team-builtin-guard.md) pins
  `cc-plugin-sec-default` at path `builtin`. Inspect and prepare require its exact
  `cc-plugin-sec-default@builtin` source, no other plugins, no reload errors or held
  result, and empty commands, skills and MCP lists before handing off. Init repeats
  the name/path check and rejects a conflicting source. Keep options invocation-local
  and requalify the fixed plugin IDs on CLI upgrades.
- Sign-in detection (#122) adds only OS-derived `USER` to the shared allowlisted
  environment for the CLI version and status commands and the SDK-spawned Claude process.
  A failed or blank OS lookup stops before starting either. The private worker's launch
  environment is unchanged. The CLI still requires bare `team`; the SDK accepts an absent
  or null label or exactly `team` or `claude team` after case folding, without trimming.
  The label does not replace matching the first-party email and organization, or the no-key
  check. The binding still uses the CLI organization ID. See
  [the launch decision](../decisions/claude-team-launch-username.md).
- Enable needs a matching check and compatible selected routes, nothing else. Accomplice doesn't ask
  about workspace permission, allowance or extra usage; Settings only notes that checks can cost
  money. Route, binding, evidence, source and lease fences apply both before dispatch and at
  publication. `evidence` is a revision that a changed session or binding bumps to void old grants.
  Saved state from before this change can still hold unread `policy`, `authorization` and `recovery`.
- A provider quota stop is Team availability (`reason: 'quota'`), not an owner pause. It recovers
  through inspection and one real trial, with no manual step.
- `ai_subscription_calls` links the reservation to usage and distinguishes confirmed, indeterminate
  and definite no-handoff. Measured tokens and observed continuation do not give a provider
  request count. Estimates require complete disjoint counters and exact list-price support; the
  initial Haiku 5.5 model has no entry in the local rate table. Actual Team debit remains unknown.
- Regular Team split uses 16,384 and one answered submission per stable window
  basis. Cut rechecks and pair judgments keep their prior caps. The Team-only budget key is distinct
  from API budgets and revision pins. An invalid terminal reply parks that exact Team window before
  repair, including a placement rejection in its guarded writer turn. Rejected windows do not move
  the reviewed cursor. Material wakes recompute the same window selection. Explicit remote rerouting
  can admit a known invalid window. Unanswered sends use the saved phase, never auto-fallback.
- Team temporary availability lives beside confirmed security evidence in
  `SubscriptionState`. A missing startup observation preserves the current grant;
  HTTP schedules the next prompt-free inspection and the writer gates one
  real trial after a matching inspection. The Team answer cutoff is 90 seconds.
- Migration 0037 rebuilds the revision table and preserves parent references and immutability
  triggers. SQLite ignores `foreign_keys=OFF` inside a transaction; defer references, rebuild,
  verify `foreign_key_check`, then clear deferrals. The new snapshot extends main's 0036.
- Verification uses synthetic adapter and writer fixtures, never owner sign-in, live requests,
  real Slack data, or rollout. See `claude-inspect.test.ts`, `claude-runtime.test.ts`,
  `ai-process.int.test.ts`, the source walkthroughs, and the existing staged migration tests.

### Sign-in detection verification (#122)

- Focused on macOS with cached dependencies: 43 adapter and runtime unit tests passed.
  The real-child regression failed when the explicit environment was removed from either
  installed launch method independently, then passed with both restored.
- Emitted admission: all 40 tests in `ai-process.int.test.ts` passed after an uncached
  service build, using synthetic inputs and fake providers. Service typecheck and lint passed.
- `pnpm verify`: `static-unit`, `browser`, `integration`, and `native-mac` could not run.
  The frozen install failed to open pnpm's store operation lock in the sandbox
  (`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`). `packaging` was not selected.
- Required PR CI, including the self-hosted Mac checks, was not run in this build round.
  CI and Mac lead coordination require a separate authorized PR step.

### Private runtime rejection diagnostics (#123, #134)

- Only the seven `identity-or-billing` branches in `terminal()` annotate the existing
  private submit reply. The fixed code/stage pairs are `session-changed`/session,
  `invalid-init`/init, `invalid-stream-model` and `invalid-content-block`/stream,
  `assistant-error` and `invalid-assistant-payload`/assistant, and
  `invalid-terminal-model-usage`/result. They name the rejecting branch, not its cause.
- Only `invalid-init` adds `initCheckCodes`. The adapter maps exact single-field issue paths
  from the init parse that selected the rejection, without rechecking the event. The fixed
  order is session ID, version, model, API key source, tools, MCP servers, plugins, skills,
  duplicate init, then the unknown check. The changed-session guard still wins first.
  An unmapped issue adds `unknown-init-check` alongside mapped checks; failed extraction
  falls back to that code and any known duplicate, or drops the diagnostic.
- The worker validates and projects metadata before sending the original completion.
  Missing, malformed, or throwing diagnostic metadata never disconnects the worker or
  changes the completion's marker. The parent requires the exact reason-specific shape
  and copies a bounded, dense, unique list in canonical order; the appender rechecks and
  copies it before writing. An old four-field `invalid-init` keeps its rejection but
  produces no log entry. The allowlist describes checks; it does not prove they ran.
- `handoffObserved` is the local prompt-yield snapshot, not receipt or debit. The separate
  `observedStreamStarts` counter sees recognizable starts after the outer parse and before the
  session/model checks, even if later rejected. It becomes unknown on overflow. Explicit
  nulls stay unknown; accepted starts still own quota, success and continuation.
  Zero observed starts establishes neither zero consumption nor zero cost.
- `ClaudeHandoff` projects a validated record only after computing the outcome. The injected
  and installed runtimes share the same boot-owned appender; it writes only to the existing
  private `service.log` (`~/Library/Logs/Accomplice/service.log` when installed) and drops
  records on missing metadata, invalidation or sink failure without fallback. Boot clears
  the live descriptor before closing it. No runtime event, payload or identifier is logged.
- The writer never receives the record. It settles the unchanged classification and handoff:
  ambiguity and possible consumption keep the hold even on definite no-handoff. Diagnostic
  availability cannot authorize fallback, replay or publication. See
  [the decision](../decisions/claude-runtime-rejection-diagnostics.md).
- The private IPC test waits for child exit and both capture pipes separately. On Node 26.13.1,
  parent-initiated IPC disconnect can omit the child's aggregate `close` event.
- The boot test needs ordinary generated work: the prefix-rebuild trace fixture parks its
  seed and related jobs. Use the separate development-only conversation fixture and advance
  its worker clock only after the pending summary job commits, past its recorded due time.
  This preserves the production debounce and leaves source access checks on wall time.

Verification in the #123 build workspace:

- The emitted service build, service typecheck and lint, 86 focused adapter/runtime unit tests,
  and all 55 `ai-process.int.test.ts` cases passed with cached dependencies and invented inputs.
- The separate emitted boot test could not start: IPv4 port allocation failed with
  `listen EPERM` on `127.0.0.1`. The destination assertion and appender-removal check still
  need a runner that permits loopback.
- `pnpm verify`: `static-unit`, `browser`, `integration`, and `native-mac` could not run.
  Frozen dependency setup failed at the sandboxed pnpm store operation lock
  (`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`). `packaging` was not selected.

Repair verification: The service build, service typecheck and changed-file lint passed. A
disposable Fastify-injection variant of the emitted boot test passed; omitting the boot
appender in that variant failed at the log assertion after the hold committed. The real
loopback test remains unverified here (`listen EPERM` on `127.0.0.1`).
`pnpm verify --only integration` was blocked by the frozen install store lock
(`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`); `static-unit`, `browser`, `native-mac`, and
`packaging` were not run in this repair.

Verification for #134:

- The uncached emitted service build, service typecheck, changed-file lint, 126 focused
  adapter/runtime tests (including real private IPC), and all 63 `ai-process.int.test.ts`
  cases passed with cached dependencies and synthetic fixtures. No live runtime or billing
  call, credentials, populated profile, installed-service operation, or Slack access was used.
- The emitted boot test was blocked at IPv4 bind: `listen EPERM` on `127.0.0.1`.
- `pnpm verify` with Node 26.13.1 and pnpm 12.23.0: `static-unit`, `browser`,
  `integration`, and `native-mac` could not run because the frozen dependency setup
  failed at the sandboxed store operation lock (`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`).
  `packaging` was not selected by default. Selecting it explicitly with
  `pnpm verify --only packaging --all` hit the existing host safety gate; CI covers it.

### Recovery build verification

Focused verification used the candidate source and cached workspace dependencies with a fake SDK
boundary. Service unit, emitted Team/remote split and source tests, Mac unit tests, affected
package unit tests and type/lint checks passed. Fresh and upgraded staged stores passed, and
Drizzle found no migration drift. The Team-only contract rejects ChatGPT Business and subscription
embedding targets.

`pnpm verify --all` stopped in dependency setup: npm DNS was unavailable and the exact published
Agent SDK 0.3.346 tarball was not cached. The frozen offline install independently confirmed
`ERR_PNPM_NO_OFFLINE_TARBALL` for that pin. The full static-unit group, browser, integration,
native Mac, and packaging groups did not run. In particular, packaged SDK resolution and the
required CI and review gates remain unverified. The focused tests do not substitute for those gates.
