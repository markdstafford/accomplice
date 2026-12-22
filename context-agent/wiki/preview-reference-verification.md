# Preview reference resolution verification

Use the existing Service unit suite, or run the preview fixture with
`ACCOMPLICE_MEASURE_PREVIEW=1` to print the content-free admission summary.
The fixture drives the real HTTP preview path using injected requests and a
SQLite reader. There is no Slack or model client. The separate resolver fixture
also rejects network calls and checks lookup counts for repeated and distinct keys.

## Local sample

Measured on macOS with Node 26.13.1. These timings are observations, not
thresholds. The wider test run was active on the host. Fence checks count
admission fence reads (two SQL statements for log head and revision per check,
plus Browse proof reads). Membership pages, slot reads, bounded body reads and
reference SQL count the preview path only, not incidental metadata SQL. The
retry column counts request-wide CPU and turns, with SQL for the admitted
attempt except for fence checks, which are request-wide.

| Sample | CPU total / max turn (ms) | Elapsed / permit wait (ms) | Turns | Fence checks | Membership pages / slot reads | Body reads | Reference SQL (batches) | Restarts | Deadline placeholders |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| One message | 25.37 / 12.48 | 28.22 / 0.10 | 4 | 3 | 1 / 1 | 2 | 4 (3) | 0 | 0 |
| 240 messages, same keys | 250.32 / 12.36 | 277.10 / 1.58 | 68 | 67 | 8 / 240 | 241 | 4 (3) | 0 | 0 |
| 240 messages, same-head edit before final admission | 480.76 / 12.45 | 546.08 / 2.80 | 136 | 134 | 8 / 240 | 241 | 4 (3) | 1 | 0 |

The extra body read supplies normalized fallback title wording. The ordinary
240-message response resolved all slots, in order. The controlled deadline
fixture checks priority and preserves the missing-pair and empty states.
The distinct-key fixture observes batches of 32, 32, and 19 for 83 unseen
account keys.

## Verification status

- Focused Service, Store, Markdown and Mac unit suites passed, including
  withdrawal/refresh, same-head retries, cutoff and paired-body fence behavior.
- The existing exact Browse held-import preview integration case passed
  separately. The fixture now supplies normalized pairs instead of relying on
  legacy message text.
- Build, typecheck and lint passed for the eight changed projects. OpenAPI
  compatibility and the migration baseline comparison passed separately.
- `pnpm verify` could not run the `static-unit`, `browser`, `integration`, or
  `native-mac` groups: pnpm 12.23.0 could not open the store operation lock in
  the sandbox. Direct Chromium startup was also denied at Mach-port
  registration. The `packaging` group is CI-only on this host. No hosted
  timings or group passes are claimed for those blocked runs.
