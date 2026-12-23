# Covered reply admission evidence (#208)

This is implementation evidence, **not performance acceptance**. The approved
workload matrix and the 150-item To do condition are not fully verified.

## Baseline

Base: `9cf29d6`. Before replacing head-based admission, a file-backed development
writer prepared a `listTopicMappingOptions` 200 response containing one private
channel. A direct update of `source_place_access` on that same writer revoked the
channel while leaving the head at 31. The old comparison still admitted the
prepared candidate (its JSON contained the label `CSYNTHETIC`, the opaque target
and a null cursor); a fresh worker read returned 200 with
`{"options":[],"nextCursor":null}`. The next ordinary transaction advanced the
head, unlike the raw edit. Three successive preparations were each invalidated
by a separate unrelated topic creation with the old comparison. This sampled
the old comparison and body, not a full per-route HTTP baseline matrix. The
operator's other baseline numbers are in the approved spec, not reproduced here.

## Candidate observations

The offline probe ran the emitted writer with invented SQLite data and Fastify
injection on macOS arm64, Node 26.13.1, better-sqlite3 12.10.0. No Slack or model
service was called. It waited for all fixture participant views to be visible
before its first covered HTTP request. The directory-heavy sample had 1,500
people, 200 conversations, and 1,000 history messages; the topic had one mapped
place and detail page limit 50. The picker used a non-matching term or a
50-person page, respectively. Figures are milliseconds. All listed attempts
submitted normally on their first offer.

| Operation, directory-heavy | First observed hold | Nine following holds median / max | Committed seal median / max |
| --- | ---: | ---: | ---: |
| Profile | 88.77 | 67.17 / 86.47 | 66.77 / 86.16 |
| Suggestions, full 1,000-message window | 32.18 | 29.35 / 33.19 | 28.98 / 32.80 |
| Picker, no match | 29.78 | 21.23 / 24.49 | 20.93 / 24.21 |
| Picker, 50 returned | 37.15 | 15.71 / 23.73 | 14.96 / 21.88 |
| Sparse topic detail | Not sampled before write/detail preparation | 7.68 / 14.21 | 7.07 / 12.60 |

The observed first picker page took 1.58 ms for worker encoding and 4.82 ms for
HTTP rendering and signing. Across the nine later pages HTTP rendering had a
0.26 ms median and a 1.10 ms maximum. A no-match search with 30 versus 90 extra
participants has equal SQLite prepare and execution counts, zero material
lookups and exactly two additional visited rows per added eligible candidate
(account and view). Differential tests compare whole picker, Properties and
sparse topic results with the individual readers.

Early runs captured the cost of waiting for older jobs in the writer mailbox
before dispatch. That wait is not a hold by the incoming attempt. The #208
traces separate `mailboxMs` from `holdMs`, so earlier worker jobs and the other
reservation slot are not counted again as #208 preparation.

The conversation-heavy rerun settled its 100-person directory before the
1,000-conversation, 5,000-message import. The following nine-sample observations
used the same page sizes, full window and sparse mapping. The first observed
topic detail followed topic-write preparation and does not count as a cold read.

| Operation, conversation-heavy | First observed hold | Nine following holds median / max | Committed seal median / max |
| --- | ---: | ---: | ---: |
| Profile | 21.79 | 9.94 / 17.01 | 9.56 / 16.57 |
| Suggestions, full 5,000-message window | 18.09 | 22.03 / 37.48 | 21.58 / 36.83 |
| Picker, no match | 5.13 | 2.57 / 3.77 | 2.34 / 3.43 |
| Picker, 50 returned | 13.62 | 6.92 / 8.44 | 5.73 / 6.43 |
| Sparse topic detail | Not sampled cold | 44.92 / 68.23 | 43.24 / 67.50 |

Profile's first request waited 2,656.58 ms *before* its 21.79 ms hold while
earlier import work finished. Suggestions waited 1,697.85 ms before its
18.09 ms hold. Those are request mailbox delays, not #208 save waits.

An empty-list To do measurement is not an acceptance sample. In round 2, a
diagnostic with 100 people, 200 conversations, and one intended ask in 150 of
them completed 200 synthetic ask-generation jobs. The input judgments had not
settled to 150 within the 180-second fixture guard. The first standalone HTTP
request returned zero items, so its latency was discarded. A second diagnostic
reached 1,500 active participant views and 200 conversation rows. It committed
150 outstanding asks on 150 distinct rows, but only 62 judgments had reached
input at the 300-second readiness guard. The probe stopped before making a
covered HTTP request. Neither diagnostic establishes that a valid hold is under
or over 250 ms, and neither provides a crossover result.

Performance acceptance remains blocked and the gap was brought to the owner.
The next run needs an independently recreated import state that proves 150
distinct eligible items with one outstanding ask each before the first covered
HTTP request, and checks the 150-item response on both fixtures. The same-machine
baseline, nine cold samples per condition, remaining read and write holds,
1,000/1,125/1,250 To do sweep, and separate #208-only and mixed #201/#208 save-wait
tables are still open. Do not accept #208 on the observations above.

## Behavioral verification

- Controlled clocks cover slow valid offers, the final handoff floor and
  remainder, two expired offers, socket submission failure, shutdown,
  disconnect and time-only Slack gate expiry.
- Emitted-writer barriers cover ready saves before the next queued #208 read,
  including with a preceding #201 turn; the atomic turns remain independent.
  The tests check order and bytes, not elapsed-time thresholds.
- Raw fixture grants bypass the change log on the sole writer. A discarded
  mapping page and action result are resolved afresh; a replay cannot attach
  the withdrawn target. A same-key action effect is not repeated. Current
  authorized bodyless Profile writes and existing single-item reads remain.
- The round 2 barriers abandon populated replies and commit a raw, same-head
  or service-mediated withdrawal before allowing the old callback to return.
  The HTTP checks cover both attention detail shapes, standalone To do, topic
  detail and mapping rows, and a populated profile picker page. The picker
  signs no cursor from the discarded page and backfills from the still-visible
  roster. Raw Profile and suggestions coverage checks the submitted body for
  withdrawn names and identifiers.

`pnpm verify` was attempted with pinned Node and pnpm 12.23.0. Dependency
setup fails on `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK` (sandbox denies
`pnpm-store-operation-locks`). Static/unit, browser, integration and native
Mac verification groups did not run through that entry point; packaging
was not selected. Focused TypeScript and Vitest runs used dependencies
restored locally from the existing cache and rebuilt SQLite for Node 26,
not a successful verification bootstrap.

The round 2 focused run passed 11 emitted service tests (onboarding and the
Attention, Topics, and action source suites) and 17 unit tests (covered HTTP,
reservations, and participant membership). The service type check passed.

The round 1 final focused run passed 38 service tests across nine files, and the
emitted database-client suite passed eight additional tests. The Properties,
Participants and Topics suites passed 37 focused cases. The touched packages
and service passed TypeScript checks. An earlier barrier run alongside the
large synthetic probe saw one unexpected internal error; the isolated barrier
run and final service suite passed. That observation is not an elapsed-time
assertion or evidence that the broader verification groups passed.
