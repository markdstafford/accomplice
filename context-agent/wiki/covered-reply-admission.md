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

### Round 3 To do

The directory-heavy probe settled the 1,500-person roster and its profile
refresh queue before importing 200 conversations with 200 messages. The
scripted ask generator produced one outstanding ask in each of 150 manager
DMs. A committed SQLite query confirmed all 150 had input judgments before
any covered HTTP request. The first To do request and nine following requests
each returned HTTP 200 with 150 distinct items, all on the first offer.

The emitted worker imported synthetic, file-backed data. Fastify injection
sent the HTTP requests; a separate read-only connection checked committed
fixture readiness without calling a covered route. The runner used macOS
arm64, Node 26.13.1 and better-sqlite3 12.10.0. A logical clock made fixture
jobs due; hold timings used the production monotonic clock. No live Slack
or model service was called. Times are in ms.

The first conversation-heavy setup committed 1,000 conversation rows and 5,000
messages, but at the readiness guard only 64 of 100 participant views had
published. There were 118 distinct outstanding asks and no input-eligible
items. No covered HTTP request ran on that snapshot, so this is a fixture
setup failure, not a measured hold.

The staged conversation-heavy rerun settled the 100-person roster first.
It imported the 150 manager DMs and waited for their input judgments, then
added 4,850 context messages across 850 other conversations. Committed reads
confirmed 1,000 conversations, 5,000 messages and exactly 150 distinct
input items with one outstanding ask each. The first To do request and
nine following requests each returned HTTP 200 with 150 distinct items,
all on the first offer.

| To do phase | Directory first | Directory next nine, median / max | Conversation first | Conversation next nine, median / max |
| --- | ---: | ---: | ---: | ---: |
| Complete hold | 95.85 | 89.83 / 114.70 | 106.45 | 88.59 / 90.40 |
| Preparation and commit hooks | 44.64 | 43.96 / 64.66 | 52.85 | 43.78 / 45.19 |
| Committed seal | 47.94 | 44.80 / 49.29 | 50.07 | 44.26 / 45.64 |
| Worker validation and encoding | 0.79 | 0.28 / 0.40 | 0.80 | 0.29 / 0.41 |
| Dispatch to offer | 93.39 | 89.55 / 114.35 | 103.74 | 88.32 / 90.07 |
| HTTP render | 0.01 | 0.01 / 0.01 | 0.01 | 0.01 / 0.01 |
| Publication FIFO | 0.36 | 0.06 / 0.07 | 0.38 | 0.07 / 0.08 |
| Submission | 1.97 | 0.15 / 0.20 | 2.20 | 0.16 / 0.18 |
| Dispatch to writer release | 93.91 | 89.69 / 114.52 | 104.29 | 88.48 / 90.24 |
| Mailbox wait (not part of hold) | 38.41 | 15.62 / 62.63 | 472.05 | 4.85 / 17.28 |

A separate staged directory rerun used 1,000 messages across the same 200
conversations. It also returned all 150 items on the first offer each time:
107.27 ms on the first read (50.99 ms preparation, 52.99 ms seal), then
89.30 ms median and 90.85 ms max across nine following holds. This is not
nine independently recreated cold samples for either workload.

### Round 3 follow-on route holds

These are candidate-only diagnostics after the To do samples on the two staged
fixtures, not cold-route samples. Each operation submitted on the first offer.
The populated picker and topic detail use a limit of 50. The mapping selects
one place; the topic detail scan includes conversations without matches.
The suggestions sample does not have a completed history window and does not
replace the full-window suggestions observations above.

| Operation | HTTP status | Directory hold (ms) | Conversation hold (ms) |
| --- | ---: | ---: | ---: |
| `getItemAttention` (legacy / extended) | 200 | 2.64 / 2.01 | 2.36 / 2.14 |
| `getAttentionPolicy` | 200 | 0.44 | 0.34 |
| `markItemDone` | 200 | 5.08 | 6.61 |
| `muteItem` | 200 | 5.86 | 5.69 |
| `openItem` | 200 | 4.03 | 6.44 |
| `undoAttentionChoice` (Done / Mute) | 200 | 5.87 / 11.76 | 5.75 / 5.51 |
| `listTopics` | 200 | 0.57 | 0.44 |
| `getTopic` | 200 | 10.70 | 42.89 |
| `createTopic` (two writes) | 201 | 17.21 / 14.83 | 51.58 / 47.35 |
| `updateTopic` | 200 | 11.85 | 43.92 |
| `archiveTopic` | 200 | 11.82 | 42.70 |
| `deleteTopic` | 204 | 20.70 | 6.51 |
| `mergeTopic` | 200 | 13.48 | 45.01 |
| `listTopicMappings` | 200 | 0.84 | 0.85 |
| `listTopicMappingOptions` | 200 | 0.99 | 1.88 |
| `addTopicMapping` | 201 | 3.05 | 3.25 |
| `updateTopicMapping` | 200 | 2.67 | 2.57 |
| `deleteTopicMapping` | 204 | 2.28 | 2.28 |
| `listConversationTopics` | 200 | 2.21 | 2.18 |
| `setConversationTopic` | 200 | 6.40 | 5.75 |
| `getProfile` | 200 | 59.83 | 8.64 |
| `getProfileSuggestions` | 200 | 1.29 | 1.01 |
| Profile picker (populated / no match) | 200 | 23.57 / 16.19 | 13.73 / 2.03 |
| `getAccountParticipant` | 200 | 1.48 | 1.42 |
| `putProfileManager` | 204 | 25.68 | 17.16 |
| `addProfileVip` | 204 | 18.63 | 9.83 |
| `removeProfileVip` | 204 | 19.66 | 9.51 |
| `addImportantPlace` | 204 | 2.11 | 2.40 |
| `removeImportantPlace` | 204 | 1.95 | 1.89 |

For topic writes that return detail, the complete hold includes the commit
and synchronous hooks in preparation, then the committed detail in the seal:

| Write with detail | Directory hold / prepare / seal (ms) | Conversation hold / prepare / seal (ms) |
| --- | ---: | ---: |
| `createTopic` | 17.21 / 6.49 / 10.20; 14.83 / 5.68 / 8.91 | 51.58 / 6.99 / 43.98; 47.35 / 5.64 / 41.45 |
| `updateTopic` | 11.85 / 2.41 / 9.16 | 43.92 / 2.36 / 41.22 |
| `archiveTopic` | 11.82 / 2.05 / 9.51 | 42.70 / 2.12 / 40.30 |
| `mergeTopic` | 13.48 / 4.14 / 9.02 | 45.01 / 4.01 / 40.70 |

### Round 3 crossover attempt

The first sweep setup committed 1,000 outstanding asks on distinct
conversations, but only eight had input judgments at the 225-second
readiness guard. The probe stopped before any To do HTTP request, and it did
not advance to 1,125 or 1,250 items. There is no measured crossover or
observed handoff failure from that run. Fixture readiness is not a hold.

Performance acceptance remains blocked. Round 3 asked the owner explicitly
whether to keep the gate or authorize deferral. No deferral is recorded.
The same-machine baseline, nine independently recreated cold samples and the
full settled route matrix, 1,000/1,125/1,250 To do sweep, and separate
#208-only and mixed #201/#208 save-wait tables are still open.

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

Round 3 reran the same focused groups: all 11 emitted service tests and all
17 unit tests passed, and the service type check passed. `pnpm verify` again
stopped at dependency setup with the same store-lock error.

The round 1 final focused run passed 38 service tests across nine files, and the
emitted database-client suite passed eight additional tests. The Properties,
Participants and Topics suites passed 37 focused cases. The touched packages
and service passed TypeScript checks. An earlier barrier run alongside the
large synthetic probe saw one unexpected internal error; the isolated barrier
run and final service suite passed. That observation is not an elapsed-time
assertion or evidence that the broader verification groups passed.
