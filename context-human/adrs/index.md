---
created: 2026-11-28
last_updated: 2026-11-28
purpose: Index of the architecture decision records — read this to find the right ADR without opening each.
---

# ADR index

The architecture decision records, in order. See each ADR's frontmatter for its current `status`.

| ADR | Decision |
| --- | --- |
| [ADR-001 — Language and runtime](adr-001-language-and-runtime.md) | TypeScript everywhere, on Node.js LTS for the service; a thin Rust shell for the Mac client only. |
| [ADR-002 — Monorepo tooling](adr-002-monorepo-tooling.md) | One Nx monorepo on pnpm, with module boundaries enforced by tooling. |
| [ADR-010 — Client stack](adr-010-client-stack.md) | Mac client on Tauri 2, with React, Vite, Tailwind CSS, Radix, and TanStack Query. |
