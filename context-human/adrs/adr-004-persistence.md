---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 004: One SQLite database per user

## Status

Accepted

## Context

Each user's service (ADR-003) stores everything for that user: records from sources, conversations and
their properties, the user's choices, embeddings, and a text index (`spec.md`).

- **It runs inside a background process on a Mac,** so there should be no separate server to install.
- **A change and the work it triggers have to be saved together** (ADR-009).
- **When the user loses access to something, everything that drew on it has to be withdrawn**
  (`properties`). That is simpler when data, embeddings and search are in one place.
- **Agents write the queries and migrations,** so mistakes should be easy to catch.

## Decision

Each service keeps **one SQLite database** file.

- **One writer.** Only the service writes, and it can read at the same time.
- **Drizzle** defines the schema in TypeScript and generates typed queries and migrations. SQL written by
  hand is fine where Drizzle can't express a query.
- **sqlite-vec** keeps embeddings in the same database, and **SQLite's full-text search** indexes text.

Three rules shape the data:

- **Shared and personal data are in separate tables,** to prepare for a shared server.
- **Every derived value records what it came from,** so losing access to a source record finds everything
  that depended on it. Search results are also checked against current access when they are read.
- **Every change a view would show is written to a change log** in the same transaction. Live updates read
  from it (ADR-028).

Secrets are in the Keychain, not in the database (ADR-011).

## Consequences

**Positive:**

- There is nothing else to install or run.
- Data, embeddings and search share one transaction and one access check.
- Moving a user to a host means moving one file, from a consistent snapshot.

**Negative:**

- With one writer, a large import can make other writes wait, so transactions have to be short.
- Vector search compares every vector. That is fine for one user and would be slow for many.
- A shared server would need a different store.
- sqlite-vec has to be built for each platform.

## Alternatives considered

- **Postgres with pgvector.** It allows many writers, suits a shared server, and searches large numbers of
  vectors faster. But it is a server to run on every user's Mac, and one user's data doesn't need it.
- **A separate vector database,** such as LanceDB. It would have better vector search. But a change and its
  vectors couldn't be saved together, and access would have to be checked in two places.
- **Kysely for queries.** It is very close to SQL, with strong types. But its migrations are written by
  hand, apart from the types. With Drizzle, the schema agents edit is the one the database follows.
