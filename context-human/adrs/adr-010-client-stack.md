---
created: 2026-11-28
last_updated: 2026-11-28
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 010: Mac client on Tauri, React, and Radix

## Status

Accepted

## Context

The first client is a Mac app. It shows the user's views (a list with a live preview), takes their
actions, and keeps up with live updates from the service within seconds (see `views` and `spec.md`).
It holds no judgment of its own: the items it displays, their order, and what the user may see come
from the service, while interaction state such as selection is the client's (see Who owns what).
Mobile clients follow later, and the client's interface code should carry over to them where it can.

What matters most:

- **Feels like a good Mac app**: fast to open, light on memory, smooth list movement with five motion
  styles and reduced-motion support, and full keyboard control.
- **Built mostly by AI agents** in the same language as the rest of the repository (ADR-001).
- **Accessible interface parts** (menus, dialogs, lists) without building them from scratch.
- **Live data**: a snapshot plus streamed changes, kept consistent with the service.
- **A prototype already proved the interaction model** with a web interface stack.

## Decision

We will build the Mac client with **Tauri 2**, and its interface with **React**, **Vite**,
**Tailwind CSS**, **Radix** primitives, and **TanStack Query**, at the latest mutually compatible
stable versions at scaffold time, recorded in the repository.

- **Tauri 2** provides the native window and app shell, using the system's web view. Its Rust layer is
  kept thin: windowing, the menu bar, keychain access for the client's connection secret, and asking
  the operating system's supervisor to start the service if it isn't answering (ADR-003). No product
  logic lives in Rust.
- **React** with **Vite** for the interface and its build.
- **Tailwind CSS** for styling, with design tokens for themes.
- **Radix** primitives for accessible controls: menus, dialogs, popovers, and similar parts it
  documents. The live list, its keyboard navigation, focus when the selected row leaves, and triage
  mode are application interactions the client builds and makes accessible itself.
- **TanStack Query** holds server data in the client.
- The client talks to the service only through the contract's SDK (ADR-005).

**Who owns what.** The service owns which items a view holds, their order, permissions, and every
judgment. The contract's SDK carries snapshots and streamed changes; client code applies them to the
query cache under the reconciliation rules in `spec.md` (resume from a marker or take a fresh
snapshot, apply withdrawals first, hold back cached content until access is reconciled). The client
owns interaction state: selection, triage progress, focus, and playing motion. The user's chosen motion
style is a setting stored in the service, like every other setting, so it follows the user across
clients; the client applies it.

## Consequences

**Positive:**

- The client shell is small and light compared with one that bundles its own browser runtime.
- The interface is TypeScript and React, which agents write well and which the prototype already
  exercised.
- Radix supplies keyboard handling and accessibility for the controls it provides.
- TanStack Query keeps server state in one place and fits the snapshot-plus-changes model.
- Interface code and the contract SDK can carry over to later clients.

**Negative:**

- The system web view differs by platform, so a later Windows or Linux client needs testing on each.
- A thin Rust layer is still a second language in the repository.
- A web interface needs care to feel fully native (scrolling, focus, text rendering), and the live
  list's keyboard and accessibility behavior is the client's own work.
- The installed footprint is more than the shell: the separate Node.js service, its native modules,
  and the local embedding model are distributed too (ADR-001, ADR-007).
- Mobile clients may need a different shell even if interface code carries over.

## Alternatives considered

### Option 1: Swift and SwiftUI

A fully native Mac app.

**Pros:**

- The most native look and feel, and the best system integration.

**Cons:**

- A second primary interface language, with the contract's types generated across languages.
- The interaction model already exercised in a React prototype (list with live preview, pinned
  properties, triage, motion styles) would be rebuilt.
- Nothing carries over to non-Apple platforms.

**Why not chosen:** Mobile and other platforms later, and one language across the pieces, matter more
than the last degree of native feel.

### Option 2: Electron

A desktop shell bundling Chromium and Node.js.

**Pros:**

- Very mature, with consistent rendering on every platform.
- Entirely TypeScript.

**Cons:**

- Its shell bundles a browser runtime, adding size and memory on top of everything else Accomplice
  installs.
- Slower to start.

**Why not chosen:** For an app people keep open all day, the extra browser runtime is a cost with no
benefit Accomplice needs; Tauri runs the same interface stack in the system web view. Whole-app size,
memory, and startup comparisons are left to measurement.
