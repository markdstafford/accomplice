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

## Reading timeline (issue #160)

### Preview and account publication

Measured back-to-back on macOS with Node 26.13.1 and
`ACCOMPLICE_MEASURE_PREVIEW=1`. The same injected HTTP fixture served 300
projected bodies across three containing places on three civil days. It also
contains a distinct place mention and slots that must be omitted. The baseline
is the pre-implementation code, with only the fixture ported. CPU and fence work
span the request; data statement counts are for the admitted attempt.

| Preview | CPU total / max turn (ms) | Elapsed / permit wait (ms) | Turns | Fence checks / fence SQL | Membership pages / slots / body reads | Reference SQL / added containing SQL | Restarts | Placeholders |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before, ordinary | 94.85 / 12.29 | 95.98 / 0.22 | 10 | 9 / 81 | 10 / 300 / 301 | 4 / 0 | 0 | 0 |
| After, ordinary | 100.98 / 12.60 | 105.82 / 0.22 | 11 | 10 / 90 | 10 / 300 / 301 | 4 / 1 | 0 | 0 |
| Before, same-head edit | 151.05 / 12.11 | 153.03 / 0.17 | 18 | 16 / 144 | 10 / 300 / 301 | 4 / 0 | 1 | 0 |
| After, same-head edit | 157.70 / 12.14 | 159.79 / 0.15 | 18 | 16 / 144 | 10 / 300 / 301 | 4 / 1 | 1 | 0 |

Fence SQL here is nine statements per fence check on the unchanged connected
Browse path (head/revision, publication/coverage, and import state); it does not
include readiness or access-gate reads. The containing-place increment was zero
when the first row and mention lookups supplied all three places, and ten for
300 distinct containing places. A same-head withdrawal discarded staged bytes
and omitted both the denied slots and the denied mention row on retry.

The account route used one injected HTTP request, one worker attempt and one
worker snapshot per success. The singleton used 13 worker SQL statements, and
the joined two-account fixture used 17. Both used six separate publication
statements and passed admission. A same-head account revoke failed admission;
the second snapshot returned the neutral denial instead of publishing stale
identity. An independently moving stamp exhausted exactly three attempts.

### Client and final checks

The actual Mac timeline rendered 300 synthetic nonempty Markdown bodies.
React Profiler and the jsdom harness observed:

| Update | New parses | React render (ms) | Time to commit (ms) | Through commit and effects (ms) |
| --- | ---: | ---: | ---: | ---: |
| Mount | 300 | 187.09 | 188.18 | 195.70 |
| Formatting-only refresh, same read scope | 0 | 19.86 | 20.98 | 32.78 |
| One-body edit, same read scope | 1 | 17.55 | 18.58 | 26.11 |

Mounting was noticeably slower than updates. These are jsdom observations, not
browser layout measurements or limits. The list/triage test also saves a clock
preference in Settings and checks that returning preserves the anchor and does
not request another preview.

- Focused service (7), Mac (102), OpenAPI (6), and token derivation (42) tests
  passed. OpenAPI generation and the compatibility check passed with the released
  baseline unchanged. The changed packages passed lint and typecheck.
- The native web build, Rust formatting, Clippy, and the 23 Mac app tests passed,
  including the place grammar and real mock IPC capability check. Two existing
  native HTTP plugin tests could not bind loopback.
- `pnpm verify` could not run `static-unit`, `browser`, `integration`, or
  `native-mac`: the frozen install failed with
  `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK` (operation not permitted).
  `packaging` is CI-only on this host.
- Direct browser attempts did not run the visual assertions: the timeline
  bundle built, but Chromium's Mach rendezvous registration was denied
  (`bootstrap_check_in`, 1100); the design lab could not bind `127.0.0.1`
  (`listen EPERM`). Width, reveal geometry, fake dispatch and axe are covered
  in those fixtures, but are not reported as passed.

### Browser repair

- The four theme/density lab audits flagged the dark specimen's new author
  button. The lab shows both themes in each run. The button paired dark
  accent text with the browser's native button fill, which is not one of the
  contrast-checked surfaces. It now uses the timeline surface, like an inline
  mention; the lab specimen and axe assertions are unchanged.
- The Mac case `preserves authored selection and checks timeline geometry and
  destinations` passed in 10.8 s at `729b48f` and hit the 30 s test guard at
  `1987cda`. The earlier Markdown-only case also hit the guard at `2f46364`,
  but the feature changes fixture bundling and shared rendering and adds a
  timeline phase. The stalled step is
  the Markdown phase's `tooltip.waitFor()` after `link.focus()`, before the
  timeline phase starts. A `DEBUG=pw:api` run at `dc0a123` shows
  `locator.focus succeeded` at 06:14:50.893, then `locator.waitFor started`
  and nothing more until the 30 s guard. An earlier event trace shows why:
  `focusin` at 1 ms, then a document `scroll` at 22 ms from the preceding
  click, which closes the tooltip. Moving the pointer to the corner before
  the focus gives that scroll time to arrive. At `dc0a123` the case failed
  4 of 4 host runs without that line and passed 6 of 6 with it. Main at
  `53672ef`, which has no timeline phase, timed out in 5 of 6. Keep the line.
- The 58 focused UI token and component tests, stylesheet policy and generated
  theme checks passed. `pnpm verify` was blocked at the pnpm store operation
  lock for static-unit, browser, integration, and native-mac; packaging is
  CI-only. The focused browser runs stopped before the assertions: loopback
  bind denied for the lab and Chromium Mach rendezvous registration denied
  for the Mac fixture.
