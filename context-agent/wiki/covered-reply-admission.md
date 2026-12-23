# Covered reply admission evidence (#208)

## Baseline access and retries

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

## Operator hold measurements at `c5bfbdb`

The operator used invented file-backed data, the real worker, Fastify HTTP, and
the build's own `holdMs` on macOS arm64 and Node 26.13.1 (machine load 6–9).
The directory-heavy fixture has 1,500 people, 200 conversations and 1,000
messages; the conversation-heavy fixture has 100 people, 1,000 conversations
and 1,000 messages. Each condition has nine samples. Each first-after-import
sample follows its own new 20-message import. Every request returned HTTP 200
on its first attempt. All times below are in milliseconds, median / max
unless shown otherwise.

| Route | Directory settled | Directory first after import | Conversation settled | Conversation first after import |
| --- | ---: | ---: | ---: | ---: |
| `getProfile` | 80.6 / 88.4 | 81.9 / 135.1 | 9.8 / 11.1 | 13.7 / 21.6 |
| Profile picker, 50 rows | 28.4 / 35.3 | 34.5 / 42.2 | 9 / 10.8 | 10.5 / 19.9 |
| `listTopicMappings` | 1.7 / 2.2 | 2 / 4.9 | 1.3 / 2.7 | 1.4 / 1.9 |
| `getItemAttention` | 4.7 / 6.3 | 4.2 / 7.7 | 2.6 / 3.5 | 3.8 / 6.3 |
| `getAccountParticipant` | 1.9 / 2.4 | 2 / 3.9 | 2.1 / 2.4 | 2.2 / 3.2 |
| `getProfileSuggestions` | 21.1 / 26.9 | 33 / 40.1 | 8.4 / 9.6 | 10.6 / 24.9 |
| `getTopic` | 12.7 / 14.6 | 14.6 / 22.4 | 24.2 / 28 | 31.5 / 39.2 |
| `listTopicMappingOptions` | 0.9 / 1.1 | 1.2 / 2.5 | 1.5 / 1.8 | 1.7 / 2.8 |
| Profile picker, no match | 20.5 / 22.6 | 24 / 35 | 2.1 / 3.3 | 2.5 / 4.6 |
| `listTopics` | 1 / 1.4 | 1.1 / 2.8 | 0.9 / 2.4 | 1.1 / 1.5 |
| `listConversationTopics` | 5.5 / 11.8 | 3.8 / 6.5 | 2.5 / 2.9 | 2.7 / 4.5 |
| `getAttentionPolicy` | 0.3 / 0.4 | 0.4 / 3 | 0.2 / 0.5 | 0.4 / 0.5 |

The operator's To do fixture returned all 150 items from 150 DMs on every
request: 59.1 / 61.9 settled and 61.5 / 87.5 first after import. Main took about
29.6 ms of worker time with 150 items, so the new read takes roughly twice as
long per item. Extrapolating from the candidate samples, the complete hold
crosses 250 ms at roughly **600 items**. This is an estimate, not an observed
crossover. The 1,000 / 1,125 / 1,250-item diagnostic sweep was not run and does
not gate acceptance.

### Same-machine baseline

Main at `9cf29d6`, measured on the same machine and day with the same fixture
counts. The directory messages span 100 places instead of 200. The numbers
are settled worker time, not complete candidate holds.

| Route | Directory | Conversation |
| --- | ---: | ---: |
| `getProfile` | 934.3 / 959.3 | 63.5 / 128.9 |
| `getProfileSuggestions` | 847.9 / 914.8 | 64.1 / 67.2 |
| Profile picker, no match | 809 / 834.5 | 57.2 / 59.4 |
| Profile picker, 50 rows | 33.7 / 33.9 | 30.8 / 31.4 |
| `getTopic` | 123.2 / 124.7 | 531.5 / 544.4 |

### Save completion with reads in flight

Operator measurements at `c5bfbdb`, nine samples per condition. This is time
to complete one posted save, including the save's own work, not a hold or
isolated posting-to-handler wait. The mixed row includes a preceding #201
conversation turn in addition to #208 reads.

| Reads in flight | Directory | Conversation |
| --- | ---: | ---: |
| None | 52.9 / 77.9 | 90.1 / 104.2 |
| Profile, suggestions, topics | 99.3 / 106.4 | 109.9 / 123.7 |
| All thirteen covered reads | 135 / 175.3 | 127.8 / 156 |
| All thirteen plus a #201 conversation read | 209.7 / 291.2 | 164.2 / 182.3 |

On main the same save took about 1,769 ms with three reads and 2,812 ms with
eleven reads on the directory fixture, and 172 ms and 809 ms on the conversation
fixture. In a separate candidate check, 80 saves landed one after another while
every route was read repeatedly; no read failed.

## To do phase timings on the full fixtures

The staged emitted-worker fixtures settled the roster before using synthetic
ask generation in 150 manager DMs. A separate read-only connection confirmed
all 150 input judgments, one ask per distinct item, before any covered request.
The directory fixture used 1,500 people, 200 conversations and 200 messages.
The conversation fixture used 100 people, 1,000 conversations and 5,000
messages, including 4,850 context messages in 850 other conversations.
Each response returned all 150 items on its first offer.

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

A separate directory run with 1,000 messages also returned all 150 items
on the first offer: 107.27 ms on the first read (50.99 ms preparation, 52.99 ms
seal), then 89.30 / 90.85 across nine following holds. None of these full-fixture
series recreates the import for every sample. The build traces separate
`mailboxMs` from `holdMs`: neither prior worker jobs nor the independent #201
turn count toward the #208 hold.

## Action and write holds

The staged fixtures also recorded the following successful first-offer
samples, after the To do samples. These are observed holds, not independently
recreated first-after-import runs. Topic detail has a 50-row limit with sparse
matches.

| Operation | HTTP status | Directory hold (ms) | Conversation hold (ms) |
| --- | ---: | ---: | ---: |
| `getItemAttention` (legacy / extended) | 200 | 2.64 / 2.01 | 2.36 / 2.14 |
| `markItemDone` | 200 | 5.08 | 6.61 |
| `muteItem` | 200 | 5.86 | 5.69 |
| `openItem` | 200 | 4.03 | 6.44 |
| `undoAttentionChoice` (Done / Mute) | 200 | 5.87 / 11.76 | 5.75 / 5.51 |
| `createTopic` (two writes) | 201 | 17.21 / 14.83 | 51.58 / 47.35 |
| `updateTopic` | 200 | 11.85 | 43.92 |
| `archiveTopic` | 200 | 11.82 | 42.70 |
| `deleteTopic` | 204 | 20.70 | 6.51 |
| `mergeTopic` | 200 | 13.48 | 45.01 |
| `addTopicMapping` | 201 | 3.05 | 3.25 |
| `updateTopicMapping` | 200 | 2.67 | 2.57 |
| `deleteTopicMapping` | 204 | 2.28 | 2.28 |
| `setConversationTopic` | 200 | 6.40 | 5.75 |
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

## Regression coverage

- Controlled clocks cover slow valid offers, the final handoff floor and
  remainder, two expired offers, sender failure, shutdown, disconnect, and
  time-only Slack gate expiry.
- Emitted-writer barriers check that ready saves enter before the next queued
  #208 read, even with a preceding #201 turn. A separate-reader check keeps
  HTTP from claiming a live offer and verifies that its queued withdrawal
  cannot commit until the reply is submitted. Without the writer hold, the
  test observed the withdrawal commit while the offer was still claimable.
- Same-head raw withdrawals bypass the change log on the sole writer. Tests
  abandon prepared replies and check the bytes admitted after withdrawal,
  including off-row manager evidence for attention detail and To do.
  With the final raw-support checks removed, both routes sent the withdrawn
  manager-based judgment even though the conversation's own place stayed visible.
  Mapping receipts and action replays resolve against current access without
  repeating saved effects. The picker backfills without signing a cursor from
  the abandoned page.
- Differential tests compare whole picker, Properties, and sparse topic results
  with single-item readers. No-match searches with 30 versus 90 extra people
  have equal prepare and execution counts, zero material lookups, and two
  additional visited rows per added candidate (account and view).

Host verification at `c5bfbdb` stopped in static/unit on an unused binding in
the topic assignment test. Direct ESLint passed on all 47 branch-changed
source files after the fix. With both production checks restored, the service
type check, 17 service unit tests, 13 emitted-service integration tests, and
5 topic assignment tests passed. Local `pnpm verify` could not run static/unit,
browser, integration, or native Mac because dependency setup was denied the
pnpm store lock (`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`). Packaging was not
selected.
