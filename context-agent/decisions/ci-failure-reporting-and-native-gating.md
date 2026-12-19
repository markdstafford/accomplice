---
date: 2026-12-19
status: accepted
superseded_by: null
---
# CI reports every failing check and requires selected native checks

**Decision:** Each verification group runs all of its checks and fails once, naming every failed check; a hosted `Native selection` job decides whether a change needs native checks, the macOS job runs only then, and `Common checks` requires it to pass when selected and to be skipped when not.

**Rationale:**
- On PR #178 a failing UI lab test hid a failing Mac browser fixture through two repairs and a recover. Each hidden failure cost a full repair and CI cycle (#181).
- `Common checks` did not include the native job, so a PR could look green while its native check was queued, missing or failed (PR #174 waited about 50 minutes).
- The native job always queued on the macOS runner and decided inside the job whether to do anything. Requiring it would have made every PR wait for the runner. Moving the same `native-plan` selection to a hosted job keeps unselected changes off the runner entirely.

**How it applies:**
- `everyCheck` in `tools/verify/groups.mjs` wraps the static-unit, browser and native-mac checks. Later failures replay their output under `Also failed:`; the group's error names all of them and keeps the first failure's exit code and output, which the caller replays last. A `Blocked` check is recorded and the group continues; any other error after a failure stops the group without hiding the failures already found.
- The gate in `ci.yml` fails if native selection did not succeed or did not output a definite `true`/`false`, and fails if the native job ran when unselected. `tools/verify/parity.test.mjs` pins the job layout and every gate case.
- The macOS job still recomputes selection with the same function; if it ever disagrees with the hosted plan, it reports `not selected` and passes.
- Branch protection is the owner's setting: `Common checks` should be the required status check on `main`.

**Constraints:** Workflow and verification tooling only; no change to runner wait time (#115), shard balance or test speed (#182).

**Rejected:**
- Adding the native job to `Common checks` as is — every PR would wait for the self-hosted runner.
- `--nx-bail=false` alone — Nx already continues within one command; the hiding came from separate commands run in sequence.
