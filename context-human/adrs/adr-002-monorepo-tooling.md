---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 002: Nx monorepo on pnpm

## Status

Accepted

## Context

Accomplice is several projects that change together: the service, the Mac client, the contract, and a
library for each area of the service.

- **One change should land as one change,** even when it touches the service and the client.
- **Boundaries need enforcing.** AI agents write most of the code, and a boundary that exists only in a
  document is easy to cross. The client must not make judgments, and the contract is the only thing it
  shares with the service.
- **Checks have to stay fast** as the repository grows.

## Decision

We keep every piece in **one monorepo**, managed with **Nx** on **pnpm** workspaces.

- **Tooling enforces boundaries.** Each project has tags, and a lint rule says which projects may import
  which. The client can import only the contract and client libraries.
- **Imports go one way, with no cycles.** Two areas can exchange information without importing each other.
  The service connects them through events.
- **Checks run only for what a change affects,** and results are cached. Each project declares everything
  that affects its build, including the client's Rust code.

## Consequences

**Positive:**

- A change to the contract, the service and the client is checked and lands together.
- An agent that crosses a boundary gets an error at once.
- pnpm catches a dependency nobody declared.

**Negative:**

- Import rules catch wrong structure, not wrong behavior. A client that copies a judgment without importing
  it passes, so tests and review still matter.
- Nx adds configuration to learn and maintain, and the Rust code has to be declared by hand.

## Alternatives considered

- **Separate repositories.** Each would be small and could release on its own. But the pieces change
  together too often, and each change to the contract would have to be published before anyone could use it.
- **Turborepo on pnpm.** It is simpler to configure, and its caching is good. But its boundary checks are
  experimental and narrower, and boundaries are the main reason we need the tooling.
