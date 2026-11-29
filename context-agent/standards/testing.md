# Testing

- Use Vitest for TypeScript and React. Place unit tests beside the source as `*.test.ts`
  (or `*.test.tsx` when rendering JSX). Use `*.int.test.ts` for integration tests, including the
  service subprocess test. Vitest uses the workspace config and discovers tests in each
  project's `src/`. Run a focused suite with `pnpm nx run @accomplice/<project>:test`.
- Test emitted service behavior with `process.execPath`, not an import of its TypeScript
  source. Assert the complete stdout, stderr, exit status, and a bounded timeout.
  Do not pass through Nx's `FORCE_COLOR` to children whose stderr must be empty: Node warns
  when both `FORCE_COLOR` and `NO_COLOR` are set.
- The built service integration suite needs IPv4 loopback TCP. If port allocation fails
  with `listen EPERM`, rerun `pnpm nx run @accomplice/service:test --skip-nx-cache` on a runner
  that permits `127.0.0.1` binds. Injected HTTP or worker tests do not replace that run.
- Policy cases use `*.ts.fixture` files under the importing project's
  `src/__boundary_fixtures__/`. Keep fixture-only imports out of normal lint, builds,
  type checks, test discovery, and coverage. Run these cases with
  `pnpm nx run boundary-check:test`. Actual type errors or unreadable fixtures must fail,
  not count as successful policy enforcement.
- To collect coverage without reusing the task cache, run
  `pnpm nx run boundary-check:test --coverage --skip-nx-cache`.
- When trying a cache regression by editing and reverting the same file, make the writes
  land in different timestamp ticks. In the local Nx 21.1.2 trial, two quick writes could
  reuse a file hash from before the revert.
- Run native tests on macOS through `pnpm nx run @accomplice/mac:rust-check`. It builds the
  web assets first. If you run `cargo test --locked` directly from `apps/mac/src-tauri`,
  build the web assets yourself. Smoke-test the native window separately with the unsigned
  bundle. The React test cannot verify the native title.
