---
created: 2026-11-29
last_updated: 2026-11-29
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 011: Activate Keychain values in the action receipt transaction

## Status

Accepted

## Context

[ADR-004](adr-004-persistence.md) gives the service one
SQLite writer. [ADR-005](adr-005-api-and-live-updates.md)
requires retry-safe actions. A secret mutation spans two stores: Keychain holds
credential bytes, while SQLite holds action receipts. If a request writes directly
to Keychain and the service stops before saving its receipt, retrying that request
can replace or delete a newer credential.

[Feature #4](../specs/feature-typed-contract-sdk-live-view-stream.md)
requires retry-safe secret `PUT` and `DELETE` in the first increment. The local
bearer is not a service-managed secret: `com.accomplice.service / local-access`
remains a direct Keychain item so the Mac client can continue to read it.

## Decision

Use a SQLite pointer as the effective credential selection. Keep credential bytes
in Keychain. Commit the pointer change and the validated success receipt together.

1. Authorize and validate the request and its idempotency key. Hash the canonical
   request with an HMAC key derived from the stable installation bearer using a
   dedicated domain label. Reserve the identity before asynchronous work. An
   equal retained receipt replays the original status and body without touching
   Keychain; a different request with that key conflicts, including across routes.
2. For a new `PUT`, reserve a random slot in
   `secret_slots(slot PRIMARY KEY, created_at_ms NOT NULL)`. Then write the bytes
   to that slot in a private Keychain namespace the public routes cannot address.
   Staging does not change the credential selected by its public name.
3. In one writer transaction, recheck the receipt and update
   `secret_bindings(scope, name, slot)`, keyed by `(scope, name)`. Its nullable
   slot references `secret_slots`. A `PUT` points to the staged slot; a `DELETE`
   writes a null pointer (a tombstone). Validate and insert the receipt in the
   same transaction. A delete, including when already absent, records a `204`
   with SQL `NULL` for the response body.
4. Logical reads follow the binding. Only a missing binding may read the legacy
   public Keychain name. A tombstone or a missing active slot never falls back.
   SQLite and worker messages carry identifiers, keyed digests, and reply
   metadata, not credential bytes. No credential bytes or digests go in logs.

Coordinate logical reads, staging, and collection in the Keychain-owning process
under the existing service ownership lock. Never collect a slot while it is
active, in use by a read, or still being staged. A failed or interrupted stage
can leave an unbound slot. Collect unbound slots in bounded batches, retaining
their metadata until Keychain deletion succeeds or confirms absence. Recovery
must account for a helper that may still be completing a write after the service
stops; do not drop the cleanup record while a late write could recreate the item.
Record an obligation to delete any superseded legacy item in the
binding-and-receipt transaction. Retry that cleanup without changing the action
result. Deleting an already absent item clears the obligation.

Durable Keychain actions share the installation identity scope with config and
scratch actions. Memory-mode secret values and receipts are boot-local; keys
still conflict across routes during that boot, but old memory secret receipts
cannot replay against a new empty store. Config and scratch receipts remain
durable in memory mode. Restoring SQLite without its corresponding Keychain
slots does not restore the credentials: do not fall back from a missing bound
slot, and have the user re-enter the value.

## Consequences

**Positive:**

- A crash before activation leaves no effective new secret. After activation,
  an authorized retry can replay the original response without changing the
  current credential.
- Keychain continues to protect credential bytes. The Mac client still reads
  the bearer directly.

**Negative:**

- Secret access depends on both SQLite bindings and Keychain. Updates add a
  staging step, and the service must recover unfinished cleanup after restart.
- A database backup alone cannot restore retired Keychain slots.
- Once the receipt is pruned after the retention window (30 days by default),
  retrying with the same key re-applies the action as a new request.
- Resetting the local access secret changes the key used to hash secret
  requests. Retrying a retained secret receipt with the new bearer returns
  `409 idempotency_key_reused` instead of replaying it.

## Alternatives considered

### Option 1: Write to Keychain before recording the receipt

**Pros:**

- Keeps the existing Keychain names and read path.
- Avoids maintaining pointers and orphan slots.

**Cons:**

- A crash between the two writes leaves no record of the applied effect.
- Retrying that operation can replace or delete a newer credential.

**Why not chosen:**

The receipt cannot prove that the Keychain effect occurred, so a retry can
repeat a successful action.

### Option 2: Exempt secret writes from retry safety or defer them

**Pros:**

- Avoids changing Keychain in the first increment.
- Requires no migration of existing service-managed values in this feature.

**Cons:**

- Leaves two state-changing routes without the action retry guarantee.
- Clients needing safe recovery would have to treat secret edits differently.

**Why not chosen:**

Feature #4 requires the same retry guarantee for every state-changing route.
