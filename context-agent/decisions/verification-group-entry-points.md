---
date: 2026-12-03
status: accepted
superseded_by: null
---
# Verification group entry points

**Decision:** Use one group registry with distinct working-tree, candidate, and GitHub CI
comparison adapters; keep disposable package signing CI-only.

**Rationale:**
- A common dispatcher preserves CI coverage and names the failing group without requiring a commit.
- Each detached candidate entry pins its own merge base; phase-local homes can disappear before check.
- A private home is not a Keychain boundary. Catchable cleanup does not prove safety after hard kill.

**Constraints:** Preserve Nx selection, pinned tools, real CI packaging, and the serial integration suite.
Use checkout-local setup state; never upload a self-hosted owner's caches. Browser and integration
tests run uncached. Disable Nx plugin isolation along with the daemon so Nx does not need a Unix
socket in long or sandboxed checkout paths. Use static Nx task output, not paths to hidden logs.
Disable pnpm's automatic pre-script install so a cold `pnpm verify --list` stays install-free.
Keep pnpm's normal reporter and package-manager policy: a workspace-wide silent reporter hides
errors before the verifier starts and in unrelated commands. The direct bootstrap preserves an
exact diagnostic tail; plain pnpm adds its own exit notice after the verifier's output.
Keep local and candidate pnpm stores private. Candidate setup pins comparison and tools;
move cold installs and any dependent selection to check, which has the longer phase cap.
Seed Cargo's private registry from checksum-matching archives and the crates.io index,
never another Cargo home's credentials, locks or unpacked source.
The measurement harness uses a separate dispatcher JSON record so nested check logs cannot
be mistaken for top-level results.

**Rejected:** Duplicated workflow commands; a single opaque candidate check; reusing CI signing on
the host; treating a skipped or blocked check as passing.

**Open proposal for #76 (requires approval to change #79):** Keep each candidate's homes,
node_modules, staging and Cargo target writable only by that checkout. If sharing across runs
is approved, seed from immutable, read-only cached data copied into each checkout. Start with
pnpm tarballs keyed by lockfile integrity and verify bytes on copy; run the frozen install in
the destination. Treat a missing or bad digest as a cache miss. Sharing Cargo or Nx compiled
outputs would additionally need exact platform/architecture/SDK/compiler/flags or Nx task input
keys, output manifests with hashes, verification before use, and atomic publication. Do not
let a candidate populate another candidate's trusted cache directly. Prove a corrupt entry
falls back and two separate checkouts can verify concurrently before enabling this. No shared
host cache is enabled by #76, and there is no change to the approved #79 human spec in this turn.
