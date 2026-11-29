---
created: 2026-11-28
last_updated: 2026-11-28
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 002: Nx monorepo on pnpm

## Status

Accepted

## Context

Accomplice is several projects that change together: the service, the Mac client, the shared
contract, the libraries the service is built from (one per concept area, such as sources,
conversations, and attention), and later mobile clients. A change to the API touches the contract, the
service, and the client at once.

What matters most:

- **One place, one change.** A feature that spans the service and the client lands as one change,
  checked together.
- **Boundaries agents can't blur.** Most code is written by AI agents. The architecture's boundaries
  (the client never makes judgments; concepts own their own logic; the contract is the only shared
  surface) should be enforced by tooling, not just described in documents.
- **Fast checks.** Building and testing only what a change affects keeps feedback quick as the
  repository grows.
- **Dependable installs.** Reproducible, strict dependency resolution.

## Decision

We will keep every piece in **one monorepo**, managed with **Nx** on **pnpm** workspaces, at the latest
mutually compatible stable versions at scaffold time, recorded in the repository.

- Each piece and each library is an Nx project with tags (for example, `scope:service`,
  `scope:client`, `scope:contract`, and one tag per concept area).
- Nx's module boundary lint rule (`@nx/enforce-module-boundaries`), driven by project tags and the
  project graph, enforces which projects may import which: the client may depend only on the contract
  and client libraries, never on service code.
- **Imports are directional, even where concepts talk both ways.** A concept's relationships describe
  information flowing in both directions; source dependencies must not. For example, `conversations`
  supplies membership and summaries to `lifecycle`, and `lifecycle` reports outcome status back. The
  lifecycle library may import conversation types; conversations learns of outcome status through the
  service's event pipeline, wired together in the service's composition code, not by importing
  lifecycle. The declared dependency graph has no cycles, and Nx checks it.
- Import checks catch structural violations, not behavioral ones: a client that reimplements a judgment
  locally without importing service code passes them. Keeping judgments in the service also relies on
  tests and review.
- Nx runs builds, tests, and checks only for projects a change affects, and caches results. That is
  only as good as the declared inputs: the Mac client's project declares its Rust shell, Rust lockfile,
  and Tauri packaging configuration as inputs, so a Rust-only change selects the client's build; and
  native artifacts (SQLite extensions, llama.cpp bindings) are cached per platform, architecture, and
  toolchain, so an artifact is reused only for a compatible target. The detailed configuration comes
  with scaffolding.
- pnpm installs dependencies with a strict, content-addressed store and a single lockfile.

The layout is recorded in `context-agent/wiki/code-map.md` as it is built.

## Consequences

**Positive:**

- Cross-cutting changes (contract, service, client) land and are checked as one.
- Structural boundaries are checked on every change; an agent that imports service code into the
  client gets an error, not a review comment.
- Checks stay fast as the repository grows, because only affected projects run.
- pnpm's strictness catches undeclared dependencies early.
- One set of tooling and conventions for every project.

**Negative:**

- Nx adds configuration and concepts to learn, and its plugins must be kept up to date.
- Boundary rules need maintenance as libraries are added.
- Tooling for the Tauri client's Rust shell sits partly outside Nx's TypeScript tooling, so its inputs
  and targets must be declared by hand for affected-only runs to be trustworthy.
- A single repository grows large over time.

## Alternatives considered

### Option 1: Separate repositories

One repository per piece, with the contract published as a package.

**Pros:**

- Each repository is small and simple.
- Independent release schedules.

**Cons:**

- Cross-cutting changes span several repositories and have to be coordinated.
- The contract must be versioned and published for every change.
- No shared enforcement of boundaries.

**Why not chosen:** The pieces change together too often.

### Option 2: Turborepo on pnpm

A lighter monorepo task runner.

**Pros:**

- Simpler configuration.
- Fast, cached task running.

**Cons:**

- Its boundary enforcement (`turbo boundaries`) is experimental and narrower than Nx's established,
  tag-based lint rule.
- Fewer generators and project-graph tools.

**Why not chosen:** Enforced boundaries are the main reason for the tooling, given that agents write
most of the code, and Nx's enforcement is mature and integrated with its project graph.
