---
date: 2026-11-28
status: accepted
superseded_by: null
---
# Boundary tags

**Decision:** Use Nx's actual workspace entry-point resolution and ESLint rule to verify
the scoped, directional dependency policy. Add a separate restriction for contract imports.
**Rationale:**
- Each matching source tag must permit the target. One permitted target tag is enough for
  an individual constraint. The service app composes concepts without creating reverse imports.
- Contract and SDK share a scope, so the contract-scoped restriction prohibits internal imports
  even when Nx would accept the scope. Keep Nx's app and cycle diagnostics enabled.
- Before any build in a clean frozen install, the Nx and `@nx/eslint-plugin` 24.1.0
  locator resolved `@accomplice/store` from
  `apps/mac/src/__boundary_fixtures__/client-to-store.ts` to `packages/store`, with
  neither a Mac-to-store workspace link nor a prebuilt target. All 17 policy tests passed.
- The test-only adapter loads `TargetProjectLocator` from `@nx/js/internal` in the
  ESLint plugin's own dependency context, after generating the
  cached project graph. Each test checks the actual fixture literal and file owner before
  checking ESLint diagnostics. Recheck the adapter and cold proof on Nx upgrades.
- Keep cross-project globs for affected selection, but hash the cross-project files with a
  runtime input. Nx 21.1.2 reused the boundary test cache after a fixture-only edit with the
  globs alone, because fixtures are owned by projects other than the tool.
**Constraints:** Fixtures are not source modules; no extra dependencies, aliases, or graph
edges. Nx 24.1.0 infers `npm:private` from private manifests in addition to the declared
tags; no constraint uses the inferred tag.
**Rejected:** Testing a hand-built graph, custom resolver, or fake lint policy — those can pass
without Nx enforcing anything in the real workspace.
