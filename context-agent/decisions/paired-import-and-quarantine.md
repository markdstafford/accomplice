---
date: 2026-12-15
status: accepted
superseded_by: null
---
# Paired import measurements and isolated failures

**Decision:** Compare the same synthetic import across two builds outside PR CI, balance PR integration by observed cost, and isolate proven unrelated Vitest cases by exact identity until a recorded deadline.

**Rationale:**
- Linux run 49570808331 attempt 1 spent 176–374 seconds in integration files per shard. Replaying those durations with the weighted split gives 262–282 seconds. This is an estimate, excluding provisioning and other overhead.
- Six identical pairs on the local Mac varied from −1.2% to +6.2%. A median increase of 20% in three pairs triggers three new pairs in reverse order. Only two slow medians open an issue. Recalibrate with hosted evidence.
- A separate import-only fixture avoids repeating crash/restart checks for every measurement. A missing measurement or behavior failure fails the workflow without filing a performance issue.
- Nightly compares to the last successful scheduled run on main, initially 9b53e49. A failed report cannot advance it. A manual branch run compares to current main. One open bot issue per ref covers an ongoing slowdown.
- Quarantine reports separately so one case cannot excuse its neighbors. Expiry is checked outside Nx's cached unit tasks.

**Constraints:** Keep all behavior assertions, four integration workers, the product CPU budget and required-check settings. No automatic reruns of failed tests. No real workspace data.

**Rejected:** Fixed PR speed budgets fail on slower workers. Timing an entire suite mixes in unrelated setup. A single green retry can conceal a new race.
