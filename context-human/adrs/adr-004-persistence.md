---
created: 2026-11-28
last_updated: 2026-11-29
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 004: SQLite per user, with Drizzle, sqlite-vec, and full-text search

## Status

Accepted

## Context

Each user's service (ADR-003) stores everything for that user: the common records from sources, the
items built from them and their properties with provenance, the user's policy, choices, corrections,
views, and action record, embeddings for grouping and topic assignment, and a text index for search
(`spec.md`). We need a store, a way to query it from TypeScript, and a way to do vector and text search.

What matters most:

- **Runs inside a background process on a Mac**, with no separate server to install, and later in a
  hosted per-user instance.
- **Durable, transactional writes**, so a change and the work it triggers are stored together
  (ADR-009).
- **Vectors and text search alongside the data**, so one query can combine them with ordinary filters,
  and permissions apply to all of them in one place.
- **Typed queries and migrations** that agents can write and check.
- **Visibility**: every value must be traceable to the material that supports it, so lost access can
  withdraw it (`properties`, `spec.md`).

## Decision

Each user's service keeps **one SQLite database** file.

- **SQLite** in write-ahead logging mode, with one writer (the service) and concurrent readers.
- **Drizzle** defines the schema in TypeScript, generates typed queries, and manages migrations. Hand
  written SQL is allowed where Drizzle can't express a query, through the same connection.
- **sqlite-vec** stores embeddings in the same database, one vector table per embedding profile, so
  vectors from different profiles are never compared (ADR-007).
- **SQLite full-text search (FTS5)** indexes text properties for search and type-ahead.

How the data is organized:

- **Shared and personal data in separate tables.** Source records, conversations, and shared
  properties are stored apart from personal judgments (attention, importance, asks, choices,
  corrections, the action record), as preparation for a shared server.
- **Provenance on every derived value**: its origin, the inputs it read (precise enough to detect
  edits and deletions), and when it was computed.
- **Supporting material is recorded**, so each value, embedding, and index entry can be traced to the
  source records behind it. When access to a record is lost, everything that depends on it can be
  found and withdrawn at once.
- **Search and vector results are filtered by current access at query time**, not only when indexed.
- **Change log.** Every commit that changes what a view would show writes an entry to a change log in
  the same transaction, with an increasing position. Live updates and resume read from it (ADR-005).
- **Moving the database** means taking a consistent snapshot: SQLite's backup mechanism, or a clean
  shutdown with the write-ahead log checkpointed into the main file. Copying the main file of a running
  database can lose committed data still in the log. A move to a host follows this order:
  1. Stop the Mac's service from accepting changes and from starting new dispatches.
  2. Let outstanding sends reach a durable state (confirmed, rejected, or unknown, reconcilable under
     the send rules).
  3. Take a final snapshot covering every accepted write, and transfer it. An earlier online backup can
     serve as the starting copy if the final changes are carried across.
  4. Disable the Mac's supervisor so the old service can't restart.
  5. Start the hosted service.

  Exactly one service owns the database at any time. The new host also needs its own secrets and the
  native extensions built for it.

Service-managed credential bytes stay in Keychain. SQLite commits the active
slot pointer and action receipt together ([ADR-011](adr-011-keychain-activation.md)).

## Consequences

**Positive:**

- Nothing extra to install or run; the database is a file the service owns.
- Data, vectors, and text search live together, in one transaction and one permission check.
- Drizzle gives agents typed queries and migrations in the repository's language.
- A user's whole state is one database, so moving it to a host is moving one consistent snapshot.
- Size is expected to be modest for one user. As an estimate, not a measurement: with about 100
  messages a day visible per person across 40–50 people, full messages, provenance, text index, and
  one set of vectors stay in the low gigabytes per user over years. Peak size is higher during an
  embedding rebuild (old and new vectors both kept) or a migration. Real numbers come from
  measurement.

**Negative:**

- One writer: heavy write bursts (a large backfill) queue behind each other; the job design must keep
  writes short.
- sqlite-vec searches exactly rather than with an approximate index; fine at one user's scale, slower if
  volumes grow far beyond it.
- Recording supporting material for every value adds storage and write work.
- A future shared server needs a different store or a careful split; this database doesn't serve many
  users at once.
- Native extensions (sqlite-vec) must be built for each platform the service runs on.

## Alternatives considered

### Option 1: Postgres with pgvector

A database server, local or hosted, with a vector extension.

**Pros:**

- Concurrent writers and mature tooling.
- Fits a future shared server directly.
- Approximate vector indexes for large volumes.

**Cons:**

- A database server to install and run on every user's Mac.
- More operational work for one user's data.

**Why not chosen:** One user's data doesn't need a server, and running one on every Mac is a burden; a
shared server can revisit this.

### Option 2: A separate vector store

SQLite for data, plus a dedicated vector database (such as LanceDB).

**Pros:**

- Approximate indexes and vector-specific features.

**Cons:**

- Two stores to keep consistent; a change and its vectors can't be written in one transaction.
- Permission checks must be applied in two places.

**Why not chosen:** Vector volumes are small per user, and one store keeps transactions and visibility
simple.

### Option 3: Kysely as the query layer

A typed SQL query builder instead of Drizzle.

**Pros:**

- Very close to SQL, with strong types.

**Cons:**

- Migrations are written by hand, separately from the types that describe the schema.

**Why not chosen:** Kysely has migrations, but they are written by hand; Drizzle defines the schema
once in TypeScript and generates both typed queries and migration files from it, so the schema agents
edit is the one the database follows.
