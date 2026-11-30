# AI configuration and jobs

- The fixed seven-task catalog lives in `packages/ai/src/tasks.ts` and is mirrored
  in the contract. Seed values in migration 0006 match `defaults.ts`. The two
  language model IDs are owner-pending sentinels: set actual model IDs before
  configuring a credential; the placeholders never go to inference. The default
  Qwen3 F16 target has a pending checksum and separate unit/topic recipe IDs.
  #12 owns the final checksum, recipes, validator, downloads and build/promotion.
- Profile rows and immutable revisions cross-reference each other. Inserting a
  profile and its initial revision uses deferred foreign keys within one writer
  transaction. Append revisions for real endpoint execution changes, not
  credential rotation or endpoint rename. Old snapshots contain credential
  identity, not a secret reference or a Keychain slot.
- Writer actions inspect and normalize before probes, then fence the snapshot
  and commit the edit, readiness/unblocks, space changes and receipt together.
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
- #12 should use `acceptsResultFrom(tx.db, revisionId)` inside its publication
  guard and route writes to the exact active space membership. Discarded and
  retired revision membership is permanent. Reselecting one creates a fresh
  activation revision. Review `embedding-space.changed` events and reconcile
  from the registry on startup; Building today records a request, not progress.
- The service subprocess fixture runs the emitted writer, HTTP routes and SDK
  using injected HTTP and provider fetch, with a synthetic grouping schema.
  It does not prove native transport (#30); regular tests never send requests
  to a real AI endpoint. See [commands](commands.md).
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
