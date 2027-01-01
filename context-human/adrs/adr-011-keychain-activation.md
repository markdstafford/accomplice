---
created: 2026-11-29
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 011: Activate Keychain values in the action receipt transaction

## Status

Accepted

## Context

Saving a secret touches two stores. The Keychain holds the secret, and SQLite holds the receipt that makes
a retry safe (ADR-005). One transaction can't cover both.

If the service wrote to the Keychain and stopped before saving the receipt, it would have no record that
the change was made. A retry would apply it again, and could replace or delete a newer secret.

## Decision

The Keychain holds the secret, and **SQLite decides which one is in use**.

1. The service writes a new secret to an unused private slot in the Keychain. Nothing uses it yet.
2. One SQLite transaction points the secret's name at that slot and saves the receipt.

Deleting a secret clears the pointer in the same way. Slots that nothing points to are cleaned up
afterwards. Secrets never appear in SQLite or in logs.

The secret the Mac client uses to reach the service isn't managed this way. It stays an ordinary Keychain
item so the client can read it directly.

## Consequences

**Positive:**

- A crash leaves either the old secret or the new one in use, never an unknown state.
- While the receipt is kept, a retry returns the original result without touching the current secret.
- The Keychain still protects the secret itself.

**Negative:**

- Reading a secret depends on both stores, and the service has to clean up unused slots after a crash.
- A database backup doesn't include the secrets. After restoring one, the user may have to enter them
  again.

## Alternatives considered

- **Write to the Keychain, then save the receipt.** This is simpler and needs no pointers or cleanup. But
  it has exactly the problem above: a crash between the two steps leaves no record of the change.
