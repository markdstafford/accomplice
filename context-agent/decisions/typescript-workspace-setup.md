---
date: 2026-11-28
status: accepted
superseded_by: null
---
# TypeScript workspace setup

**Decision:** Use strict ESM TypeScript, pnpm workspace links, exact package exports, and Nx-ordered TypeScript project references.
**Rationale:**
- Libraries build with `tsc -p tsconfig.build.json`. Their root export points at emitted declarations and ESM in `dist/`.
- SDK declares an exact `workspace:` dependency on contract and references contract's build config.
  Nx runs upstream builds before compilation, no-emit type checking, and the SDK smoke test.
- Type checking uses a separate non-composite config with `--noEmit`. Composite build metadata stays under
  `dist/` so only one target writes those outputs and a cache hit restores them together.
- Vite builds the Mac web target. Rust and Tauri inputs belong to its separate, uncached native targets.
**Constraints:** No TS path aliases, generated SDK, or native builds in the common target set.
**Rejected:** Prepopulated outputs and source aliases — they hide clean-checkout dependency or export errors.
