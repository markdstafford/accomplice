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
