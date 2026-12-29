# #258 verification evidence

Do not treat a successful focused run as a release pass.

- Local pinned tools: Node 26.13.1 and pnpm 12.23.0, Apple silicon. Read-only
  `origin/main` at `d806b3c` ended at migration 0051; the new migration is 0052.
- Focused service: 103 tests passed across the Browse basis, preparation,
  permit, replay, transport and REST suites. After the group admission change,
  59 focused Browse/permit/replay/transport tests passed. The Jobs suite passed
  40 tests, including a pre-transaction publication contention with no repeated
  external call. Affected build, type checking and lint passed in focused runs.
- The 5,000-ID synthetic group tests validate the emitted frame with the
  released schema, check exact order, and reach `caught-up`. Latest local CPU:
  disjoint 7.092 ms group / 10.850 ms batch; overlapping 4.463 ms group /
  5.847 ms batch. These test buckets are not the operator's real AI move or
  overlapping reference fixture. The disjoint smoke exceeded the 5 ms group
  target; keep the performance gate open rather than relaxing it.
- `pnpm verify --only static-unit` ran. The runner denies IPv4 loopback and
  nested `sandbox-exec` used by the verification parity fixtures. The verification
  run passed its unit phase (764 service tests on that iteration) and found lint
  errors subsequently fixed and rechecked with the affected build/lint/typecheck
  targets. Static-unit is not a green release result. Integration is CI-only.
  Browser, native Mac, and packaging were not run; no installed app or
  workspace Slack data was used.
- Operator evidence still needed: first-attempt open/AI timings at each
  join count, real reference-group replacements, cold and paced full loads,
  restart catch-up through SSE, and a matched 20-save writer CPU/hold/wall
  comparison. The existing import/rebuild cases now assert their 45,000 ms
  and 250 ms limits, but were not run here. The actual open, incoming-message,
  and AI result input traces are wired into the existing synthetic integration
  walkthrough and await CI. The unit padded-store test is not that trace.
