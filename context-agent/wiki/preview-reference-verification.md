# Preview reference resolution verification

Use the existing Service unit suite, or run the preview fixture with
`ACCOMPLICE_MEASURE_PREVIEW=1` to print the content-free admission summary.
The fixture drives the real HTTP preview path using injected requests and a
SQLite reader. There is no Slack or model client. The separate resolver fixture
also rejects network calls and checks lookup counts for repeated and distinct keys.

## Local sample

Measured after removing the preview step-count cap, on macOS with Node 26.13.1.
These timings are observations, not thresholds. Fence checks count
admission fence reads (two SQL statements for log head and revision per check,
plus Browse proof reads). Membership pages, slot reads, bounded body reads and
reference SQL count the preview path only, not incidental metadata SQL. The
retry row counts request-wide CPU and turns, with SQL for the admitted
attempt except for fence checks, which are request-wide.

| Sample | CPU total / max turn (ms) | Elapsed / permit wait (ms) | Turns | Fence checks | Membership pages / slot reads | Body reads | Reference SQL (batches) | Restarts | Deadline placeholders |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| One message | 17.28 / 12.59 | 18.47 / 0.18 | 4 | 3 | 1 / 1 | 2 | 4 (3) | 0 | 0 |
| 240 messages, same keys | 99.70 / 12.25 | 107.27 / 0.30 | 11 | 10 | 8 / 240 | 241 | 4 (3) | 0 | 0 |
| 240 messages, same-head edit before final admission | 144.89 / 12.16 | 150.39 / 0.26 | 17 | 15 | 8 / 240 | 241 | 4 (3) | 1 | 0 |

The extra body read supplies normalized fallback title wording. The ordinary
240-message response resolved all slots, in order. The controlled deadline
fixture checks priority and preserves the missing-pair and empty states.
The distinct-key fixture observes batches of 32, 32, and 19 for 83 unseen
account keys.

## Cold Browse previews

The large fixture reconstructs Browse history before each three-message preview.
The reviewer measured these loopback results on one Mac, with two runs each
of preview-a and preview-b:

| Build | Turns | Response time (ms) |
| --- | ---: | ---: |
| Main `237daa7` | 27–41 | 303–503 |
| Candidate `db41a50`, with step-count cap | 1,850 | 1,343–1,975 |
| Candidate `db41a50`, without cap, on a busier host | 48–75 | 578–1,001 |

The sandbox denies loopback binds. A fresh subprocess and database copy per
probe, using the same emitted route and oracle with Fastify injection instead
of TCP, gave these results for the repaired code. These are not loopback or
hosted CI timings.

| Probe | CPU total / max turn (ms) | Elapsed / permit wait (ms) | Turns | Fence checks | Membership pages / slot reads | Body reads | Reference SQL (batches) | Retries | Placeholders |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| preview-a | 304.35 / 13.00 | 314.16 / 0.71 | 28 | 27 | 0 / 3 | 4 | 0 (0) | 0 | 0 |
| preview-b | 295.07 / 12.87 | 300.81 / 0.62 | 27 | 26 | 0 / 3 | 4 | 0 (0) | 0 | 0 |

Both probes returned the full expected text, display Markdown and title on
the first try. Cold previews share the bounded retry for temporary refusals
with the other reads. The probe separately permits one retry for a partial
response only after a witnessed optional-work cutoff. It never accepts
placeholders as final output.

## Verification status

- Service and Store build, typecheck, lint, and 340 unit tests passed, including cheap
  step packing, cutoff, paired-body admission and notice/fence parity for real
  source gate writes.
- `pnpm verify` could not run `static-unit`, `browser`, `integration` or
  `native-mac`: pnpm 12.23.0 could not open its store operation lock in the
  sandbox. The direct TCP Browse probe also failed to bind IPv4 loopback.
  `packaging` is CI-only on this host. No hosted timings or group passes
  are claimed.

## Read-only Markdown client (issue #154)

The 240-message synthetic Mac unit case observed **240 / 0 / 1** parses for mount,
an unrelated update, and one same-scope edit. One local macOS/jsdom run measured
55.4 / 7.6 / 7.1 ms for each render through commit; React Profiler reported 53.2 /
4.5 / 4.1 ms of render work. These are observations, not CI limits or browser
layout measurements.

Mac and Markdown unit tests passed, as did the production Mac web build and
the 22 native app tests, including the real generated main-window IPC grant
and denial from a second mock window. The lockfile has one resolution apiece
for `remark-gfm@4.0.1` and `mdast-util-gfm-autolink-literal@2.1.0`.

The sandbox blocked the frozen pnpm install at the store operation lock, so
`pnpm verify` could not run its static, browser, service integration, or native
groups. Packaging requires CI. The focused Chromium fixture built, but
Chromium could not register its Mach rendezvous server; the UI lab browser
fixture and two existing native transport cases could not bind loopback.
Those checks are not reported as passes.
