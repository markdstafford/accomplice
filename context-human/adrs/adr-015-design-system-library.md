---
created: 2026-11-30
last_updated: 2026-11-30
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 015: Keep the design system in its own client library

## Status

Accepted

## Context

The client's markup and styles currently sit inline in feature files in `apps/mac`. The design system
adds tokens, a derivation function (ADR-012), shared components built on Radix primitives (ADR-010), and
a design lab that shows them all. They need a home.

What matters most:

- **One place.** Feature code should have exactly one source for components and tokens.
- **A boundary tooling can enforce.** The repository already enforces module boundaries with Nx tags and
  ESLint (ADR-002), and the rule against one-off styling (ADR-014) needs to know which code is the design
  system and which is not.
- **Later clients.** ADR-010 expects interface code to carry over to other clients where it can.

## Decision

We will keep the design system in **a library of its own**, `packages/ui` (`@accomplice/ui`), tagged as
client-scope.

- **What it holds.** The design tokens and the derivation function; the shared components, built on
  Radix primitives where Radix provides one; the icon set; the shortcut key-cap grammar; and the design
  lab's screens.
- **What it does not hold.** Product logic, data fetching, and anything that imports the SDK. Components
  take their data as properties.
- **Who may import it.** Client applications. The service and its libraries may not.
- **Who may style.** Only this library defines styles. `apps/mac` composes its components and uses
  token-based utilities, which is the boundary the lint rule in ADR-014 enforces.
- **The design lab** is built from this library and is reachable in development builds of the Mac app
  through a keyboard shortcut. It shows every component in every state and uses invented data only.

## Consequences

**Positive:**

- The lint rule has a precise boundary: inside this library, styles are defined; outside it, they are
  not.
- A later client can depend on the same library.
- The design lab can run in a plain browser with no service, because the library imports nothing that
  needs one.

**Negative:**

- One more Nx project to build, test, and keep in the boundary rules.
- A change that needs a new component touches two projects.
- Components must be written to take data as properties, which is more deliberate than reaching for the
  nearest hook.

## Alternatives considered

### Option 1: A folder inside the Mac app

Put the tokens and components under `apps/mac/src/ui`.

**Pros:**

- No new project, no boundary changes, and the shortest path to a first component.
- Everything for the one existing client lives together.

**Cons:**

- The boundary between design system and feature code is a path convention inside one project, which the
  existing tag-based rules do not express.
- A second client would require moving the code first.

**Why not chosen:** The project already expresses boundaries as libraries, and this boundary is one the
build has to enforce.

### Option 2: Two libraries, one for tokens and one for components

Split the tokens and derivation function from the components.

**Pros:**

- A client that draws its own components, such as a native mobile app, could still use the tokens.
- The derivation function could be tested and versioned alone.

**Cons:**

- Two projects to change for most design work.
- No current consumer needs the tokens without the components.

**Why not chosen:** There is no second consumer yet. The library can be split later without changing
what feature code imports from it.
