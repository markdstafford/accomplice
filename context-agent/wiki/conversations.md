# Slack conversation formation

## Writer

CommonRecords notifies Conversations synchronously after accepting a record.
The same commit includes membership, operation history, identifier-only change
entries, and durable follow-up. Trusted operations (merge, split, link) run only
through the writer; there are no public mutation routes.

A unit is a source/place-local structural group. Its members each have one
shared conversation. Thread units use the native root identity, including
before the root is present. Run/DM adjacency uses exact decimal Slack time,
not the indexed millisecond bounds, which only find possible neighbors.
Both gap settings live under `conversations`. Reflow has a durable source/place
cursor and a revision. A live write uses the latest revision for its place.
The local seed gates conversation reads, not general service readiness.

An accepted new top-level message strictly outside a run/segment endpoint
can use the indexed extension path once the neighborhood is seeded at the
current revision. It needs exactly one candidate, exact gap eligibility,
no thread or key collision, and one active owner spanning only the uncut unit.
It updates the unit and writes one membership and first-placement row using
the existing operation writer. Both paths keep the exact canonical key, even
when a prepend retains the unit UUID. A fallback rekey still affects the
identities that the old unit replacement would have affected.

For that closed extension, the existing place dependency covers every raw
member-ID dependency (rule publication adds the two together, even for a
tombstone). Potential hidden join proofs are indexed by place and namespaced
material refs; intake still performs its direct material/reference wakes.
Grouping's synchronous wake uses the real first message ID without reading
`unitParts`. The dirty-unit worker still replaces any obsolete anchored part
and vectors. This does not bound all work performed at live projection or later
job settlement.

Member history now records only first placements and shared conversation moves.
Part-only and unit-only changes still update current membership. Use the
ordered operation delta for replay and saved-address retirement, not member
history. No migration rewrites earlier history. See
[the decision](../decisions/conversation-member-history.md) and
[isolated measurements](clean-reingestion.md#one-conversation-measurement-204).

Attention reply history is separate from the conversation operation ledger.
Migration 0045 records action-time coverage in spans scoped to the recorded
viewer, source and item. The reply keeps coverage after moves or splits without
using the current row address as a grant or covering messages that arrived
later. See [the decision](../decisions/conversation-member-history.md#reply-action-history-204-part-c).

## Visibility and retention

Shared membership, history, split constraints, merge evidence, and anchored
links are separate from viewer state. The history's replay deltas contain
record IDs, structural facts, versions, and access decisions, not message
text. A proof bundle can use Slack messages and current CommonRecords grouping
facts; every item in a bundle must be readable.

The retirement checkpoint stores the replay facts and last authorized rows
alongside its position. Ordinary catch-up reads only newer operations and
commits the new basis and retirement cohorts together. A cache reset or a change
that can invalidate earlier permissions or proof may require replay from birth.
A pre-0014 checkpoint hydrates its basis once, without repeating retirements.

Background `conversations.refresh` hands off a nonempty prefix to the stepper
in `visibility/replay.ts`. Migration 0033 stores one private, versioned work
record beside the committed replay basis. It pins the replay base, projection
position, and suffix target. A historical access or proof transition uses its
own scan cursor and preserves the exact before-cohort. The serving scan uses
stored permission and the existing current-support rules. A topology-only
append can wait for the next refresh; a relevant append or binding change
cannot publish behind its old fence.

Nonterminal checkpoints write neither view rows nor observer state. The final
transaction applies the prepared row/member/origin and retirement batches,
writes the normal replay basis, runs the existing observers, and clears work.
Recovery recognizes unfinished work even at the current ledger head. A
foreground publication or binding change clears obsolete progress; neither
foreground detail replay nor action admission consults private progress.

The emitted fixture in `source-prefix-rebuild.int.test.ts` traces the writer
from permit acquisition through release, including observer hooks. This is
private fixture IPC, not the production writer-wait diagnostic. It uses a
settled seeded workspace and parks unrelated model-owner sweeps in that
fixture only; projection observers and Views reconciliation still run.
The timed HTTP overlap no longer pauses final publication. For #100,
a separate test holds only admission to `views.reconcile` to verify the
bounded Browse wait and timeout. The rebuild's 250 ms permit limit
still applies to every tagged turn, not to standalone reconciliation.
See [prefix publication and verification](live-stream.md#prefix-rebuild-publication-100).

Slack confirms an open connection periodically. Holds, timeouts, and confirmations
change source health, not conversation membership or retirement history. Only
stored permissions and visible structural evidence govern the current projection.
The first replay of an older checkpoint rebuilds the cohort without its old gate
samples; it does not erase saved addresses.

To reset a current projection, clear `conversation_projection_generation`,
`conversation_projected_rows`, and `conversation_projected_members` together.
Do not clear `conversation_replay`, `conversation_addresses`, or
`conversation_address_members`. A current exact address takes precedence
over any retirement entry. A scope is an immutable action-time set of IDs;
it is not a redirect and never expands with future grants.

### Historical Browse gap (#98): member access does not prove a join

The description below is the pre-#98 baseline. See [the routing reader and
open gates](browse-routing.md) for the current branch.

Do not retain a published grouping across a proof withdrawal on the assumption
that Browse rechecks the join. `currentConversationViewLookups` in
`visibility/read-port.ts` checks for a non-deleted projected member in an
authorized place. It does not recheck the row's merge explanations. The service
uses that lookup both to build view membership and to admit the saved rows for
the directory and snapshot. A view fence forces reevaluation, but reevaluation
uses the same lookup against the same published conversation rows.

Reproduced on unchanged replay (`740e378`): publish a merge between two public
rows whose only witness is a message in a third, private place. Mark a Slack
history run active so source changes defer viewer replay, then revoke the
private place through `CommonRecords.access`. The Browse lookup hides the private
row but still admits the joined public row and both members remain assigned to
it. Foreground address replay then restores the two original public addresses.
The [in-process reproduction](fixtures/browse-withdrawal.patch) also exercises
the real view writer and Browse provider on `8216456`. The withdrawal fences the
view initially. After the view writer settles, with `conversations.refresh`
still parked for import, the directory counts one row and the snapshot returns
one joined row. Both should report the two public rows. The private witness is
not readable, so filtering the witness does not fix the grouping.

To rerun this diagnostic from a clean checkout, temporarily apply the patch and
run the named test. The final assertion is expected to fail on the unchanged
reader; remove the diagnostic patch afterward. This test does not start an
emitted service or measure HTTP latency.

```sh
git apply context-agent/wiki/fixtures/browse-withdrawal.patch
pnpm nx run @accomplice/service:test --skip-nx-cache -- \
  --project=integration src/conversation-asks.int.test.ts -t 'diagnostic: settled Browse'
git apply -R context-agent/wiki/fixtures/browse-withdrawal.patch
```

The owner accepted this stale-join window for the prefix rebuild in
`9f06836`. Track the reader gap in #98; do not change the reader as part of
the rebuild. The withdrawn message and place must still be hidden immediately.
Do not publish a result prepared before the revocation; the join must be gone
after publication.

The unchanged Ubuntu import baselines supplied by the spec for `740e378` are
30,437 ms (run 47684767891) and 34,962 ms (run 47554016231); these are not
candidate timings.

Build verification: 53 Conversations tests passed, as did focused Service and
Conversations lint and type checks and the migration drift check. The emitted
12-place import took 13,442 ms on macOS arm64 with the budget enabled. An
emitted-writer probe using Fastify injection saw eight rebuild reservations
(longest 37.9 ms) and 138 successful reads, with each route overlapping a
reservation. This was not real TCP or Linux timing. The TCP and SIGTERM tests
could not start in the sandbox (`listen EPERM`). `pnpm verify` could not open pnpm's store lock for
static-unit, browser, integration, or native-mac; packaging requires CI.

### Accepted Browse snapshot limit (#99)

The owner accepted this separate baseline failure on 2026-12-10. Track it in
#99; it is not a stop condition for the prefix rebuild.
On `9f06836` (production code unchanged from `740e378`), the default All view
settled with 1,500 rows and 10,507 synthetic messages. The replay and published
positions matched the ledger head. With Jobs stopped and before any rebuild
trigger, three requests per route had these outcomes:

| Route | Result |
| --- | --- |
| `GET /v1/settings` | 200 on all three requests |
| `GET /v1/views` | 200 on all three requests; 1,500 All rows |
| `GET /v1/views/local-all/snapshot` | 503 `storage_unavailable` on all three requests; `snapshot_work_budget_exceeded` |

`apps/service/src/live/transport.ts` caps reader work at 25 ms of thread CPU.
Calling the same provider separately to produce the 1,500 rows, without HTTP
serialization, used 81.605 ms of thread CPU on this macOS arm64 runner
(90.102 ms in the initial run). The normal request used the original budget.
This is an in-process diagnostic using the built app and real routes, not
emitted-service integration or Linux timing.

To reproduce, temporarily apply the [populated baseline probe](fixtures/browse-populated-baseline.patch).
It forms the rows through CommonRecords and Conversations, joins two public
conversations using a private witness, and checks Browse **before** revoking
the witness. It exits nonzero if a baseline request fails.

```sh
git apply context-agent/wiki/fixtures/browse-populated-baseline.patch
pnpm nx run @accomplice/service:build --skip-nx-cache
node apps/service/src/sources/prefix-baseline.probe.mjs
git apply -R context-agent/wiki/fixtures/browse-populated-baseline.patch
```

For the rebuild, keep 1,500 or more conversations and 10,000 or more messages.
Check Settings, the full view directory, and the one-row Catch up snapshot.
Linux PR CI run 48683481398 first showed that the snapshot exceeded the old
reader budget during a rebuild. #99 fixed bounded view reads separately.
On unchanged `2949df4`, a repeated preflight on the same 1,500-row,
10,507-message fixture returned typed 200 responses for those three reads
(one row in the Catch up snapshot). Revoking the private witness with Jobs
stopped hid both its message and place and left both public messages readable.
This was macOS Fastify injection, not emitted-service or Linux timing.

## Read contract

`GET /v1/conversations/:address` uses the existing installation bearer and
takes no viewer parameter. It returns a current row, at least two current
visible choices, or the same not-found body for a missing or inaccessible
address. The HTTP thread validates the result and rechecks the committed head
and current source permissions under the writer publication permit before sending
bytes. All responses are `no-store`. Source gates, proof paths, shared redirects,
and retirement inputs are never sent as separate records.

Read diagnostics record projection time, seed age/duration, replay backlog age,
and the age of the newest visible placement commit, with no addresses or
source content. Job failure and retry diagnostics use the existing worker logger.

## Integration fixtures

`apps/service/src/sources/source-formation.int.test.ts` drives the emitted app and its
sole writer with fake Slack. The seed test starts from migration 0012 and uses a
development-only temporary trigger to stop after the first committed place.
Restart removes that connection-local trigger without changing the saved cursor.
The intake fault trips when the writer flushes the conversation change entry;
the test inspects rollback before the socket gap commits its own visibility
events and jobs.

## Grouping by outcome

The grouping jobs use stable unordered unit-part keys, not current shared
conversation IDs. Seeds, citation bucket scans, and discovery continue in pages.
Changes enqueue follow-up in the source transaction. For a citation that
disappears, rediscover the remaining citations in its old target bucket: a
previously over-limit pair may have no reverse proof yet.

Routine author and access changes enqueue paged scope jobs, not a full seed.
Access recovery also finds affected pairs and dirty cuts through source/place
reverse support. A source gate generation still fences an in-flight call,
but a gate-only renewal does not change a settled candidate or recipe.
Discovery skips completed, unchanged scans: a new neighbor initiates the
comparison on its own side, while changed reference fan-out forces a bucket
revisit. Recurrence reads only indexed starts from the resolved author's
visible accounts and memoizes each start; start, identity and access changes
invalidate that memo.

Grouping settings are separate from the structural gap settings. Defaults are a
seven-day reference window with at most six citing units, a 72-hour similarity
window with cosine at least 0.65 and a shared resolved person, three recurring
starts at 0.90 trigram cosine, and five distinct targets for a hub. Pair prompts
allow 12,000 characters per side. Pair and split work debounce for two seconds,
with a 30-second maximum wait; split checks default to five unchecked messages.
The finished-outcome hook is available to lifecycle when that feature lands.

Split progress follows accepted message IDs across restarts and identity
changes. When the authorized conversation fits the budget, each check reviews
it in one call, including previously checked outcomes. A full partition can
split without a link; a related link needs its own verified support.
An over-budget scan starts at the first unchecked message, with a pinned
reviewed overlap anchor and up to two context-only messages. It keeps omitted
messages with the original outcome. An unsupported partial partition does
not consume progress or redispatch the same input. A cut recheck that comes
back with the same revision reuses its answer. So does a window, but only the last answered
window is remembered. Changed evidence can wake that pending window. Each result fences only the captured read set, so a
tail append stays unchecked without invalidating work already in flight.

A unit that has no serving vector holds its own `pending_vectors` similarity
row. It makes no pair rows or judge jobs for neighbors that are only pending,
and it does not walk the 72-hour window: only reference and link candidates
are prepared. Publication of that unit's vector changes its scan revision and
runs the window scan then; the later-published side of a pair finds the pair.
Do not put this back per pair. Every discovery page prepares up to 32 full
pair inputs on the writer thread (about 4 ms each), and during a history
import with no model that was units squared, ahead of `slack.history-page`
in the same class. PR 59's CI failures were this.

With a ready vector, discovery screens up to 256 window neighbors per page
through `GroupingVectors.near` (`Embeddings.servingUnitsNear`): stored serving
vectors only, no input read, no support check. It prepares a pair input only
for a neighbor at or above the cosine threshold, a reference or link
candidate, or a pair that already has work, at most 32 per page. `compare`
still confirms every hit. Measured on 150 same-author units becoming ready:
22,350 pair inputs and 64 s without the screen, none and 1.2 s with it. The
scan is still linear in the window, just cheap; `near` is optional so tests
without it prepare everything.

Placement changes from a source transaction go through `unitsDirty`: one row
in `conversation_grouping_dirty_units` (migration 0018) and the single
`conversations.grouping.refresh` job. That job is debounced 250 ms with a
10-second maximum wait, so busy intake keeps pushing it back and an import
gets one page of 16 units per maximum wait. It calls `unitsChanged`, which
syncs parts, versions the embedding input, queues discovery and counts split
progress. Until it runs, a changed unit's embedding input reads as denied and
its similarity stays pending. Invalidation of existing work
(`sourceMessageChanged`) stays in the source transaction. A job class cannot
do this: slots are rarely contended, the writer thread is. Inline, this work
made import 2.5 times slower than main; deferred, about 1.2 times.

Discovery is a `background` job, and the refresh job queues it at the lowest
base priority, so post-import catch-up shares the writer with other background
work by age. In `normal` at the top base priority it ran ahead of
`slack.participant-directory` for the whole catch-up, and the directory test
on main missed an 8-second wait on a Linux runner. Judge jobs stay `normal`.

Query `conversation_grouping_work` for generations, admitted signals, and closed
guard codes. `witness_budget` is a completed guard, not a provider failure.
`pending_vectors` waits for a publication or a usable serving observation,
not a poll while the model downloads. An answered pair awaiting similarity instead
keeps its state and proof, with an indexed input dependency
`grouping:similarity-readiness-recheck`. This marker is never evidence and does
not count as a vector hold. Serving readiness queues a distinct scope key; it
does not reopen the grouping seed or wake topics. The scope reads newest unit
end time first, followed by work key, then commits at most 32 keys with a 10 ms
soft budget and resumes at the last processed key. Only a readiness edge with
true waits resets vector grace. A synthetic 1,024-row backlog measured permit
holds at p95/max 1.149/2.193 ms for 64 readiness transactions and 13.151/18.183 ms
for 41 scope commits. The 10 ms check is between keys; finishing a key and
committing can exceed it. These are measurements, not CI thresholds.
Explicit signals do not wait for vectors. Route setup
uses Jobs' `needs-setup:route:grouping-judge`; both prompts use that existing task.
Use job status and usage outcomes to distinguish placement delay, blocked
setup, failed validation, and in-flight grouping work. Don't log prompts,
model reasons, excerpts, or raw provider errors.

A pair's `input_revision` tracks the last question evaluated or attempted.
`cursor.answeredQuestion` and `judgment` track its last valid answer. The question uses
normalized text, source message times, prompt/citations, non-vector witnesses and
access epochs. Exact versions and source gate state fence a live capture but
similarity score, space, recurrence proof and vector versions do not identify a question.
Definitive ineligibility withdraws the pair's owned effect, not its answer. On
requalification, validate citations and apply the saved answer with current support.
Do not rewrite the historical judgment or count reuse as judge progress.

Proof covers the authorized read set and the ground for the effect, not just
the IDs cited by the model. Only the admitted explanation witnesses leave the
writer in merge explanations and links. Reads can temporarily suppress an obsolete join
without changing shared membership or closing its edge. Re-accepting current
proof can restore the joined projection without a shared split/merge cycle.
A cut fences the full components at discovery and commit, including indirect
paths. Viewer replay applies the component constraint only with current,
readable cut proof. Hiding that proof does not remove the writer fence. The
edge replay fence is model-specific; an explicit #13 join can still cross a
trusted structural cut.

### Offline scoring

Run `pnpm nx run conversations:eval-grouping` from the repository root. It
reads `data/lab/grouping_review.json`, prints aggregate comparison tables, and
atomically replaces `data/lab/grouping-eval-report.json`. An inline label wins
over the same case's keyed label in optional `data/lab/grouping_labels.json`.
Unlabeled cases with archived judgments measure earlier-model agreement, not
ground truth. Gray-zone cases and incomplete guard metadata have separate
counts. Default scoring uses archived judgments and needs no installation,
locks, vector runtime, or provider.

`pnpm nx run conversations:eval-grouping --model` sends selected excerpts to
the configured `grouping-judge` provider and writes usage to the installation
database. First start the upgraded service once to migrate, then stop it.
Maintenance takes both existing service locks before opening the store or
reading credentials. It does not migrate or create the store, start HTTP,
enqueue work, or fall back to a different provider. Usage has an opaque
maintenance attempt ID and no job ID. Interrupted reservations become
`indeterminate`; they are never dispatched again.

`conversations.test.ts`, `candidates/signals.test.ts`, and `judge/prompt.test.ts`
cover writer behavior and rules. `sources/source-grouping*.int.test.ts` exercises the
emitted writer, scripted route and authorized detail read. The outcome
walkthroughs use the development-only `conversation_fixture` port to feed
synthetic CommonRecords and simulate a finished-outcome notification. The
emitted worker still owns all writes and the walkthroughs assert topology
through the normal detail route. `grouping.test-support.ts` scripts both
language results and vectors over the existing broker transport; there are
no real provider calls. `evaluation.test.ts`
uses synthetic fixtures and skips the real archive in CI or when absent.
`grouping-maintenance.test.ts` injects a transport and checks locks and usage.
Neither test path needs a live provider; keep private archives and reports out of Git.

## Generated properties

Demo with `GET /v1/conversations/:address?properties=generated` and the same bearer,
or use `client.getConversation({ params: { address }, query: { properties: 'generated' } })`.
Without the query the SDK still decodes exactly the legacy row, including against an
older service. Choices and not-found are identical for both requests. Each of the six
slots is pending, set, or (mover, outcome, progress) explicitly empty. Only set/empty
have model provenance. Reserve the title position and show `Pending` for an
uncomputed slot; for empty slots use `No mover identified`,
`No outcome identified`, or `No progress identified`. Render text literally,
resolve mover references through the authorized participant projection, and
show a visible `Stale` label independently of the state.

The writer coalesces accepted CommonRecords changes before commit. Ordinary edits
find rows by projected membership; topology changes use the replay projection's
current-row deltas. Two normal-priority jobs use the same row input clock and independent
accepted sequences. Each has a 60-second pause, a ten-minute cap, and at most one
successor window. Upgrade seeding pages through current projected identities; it
preserves existing pending and blocked jobs and never evaluates saved redirects.

`conversation-members:` is deliberately expendable rule-cache evidence.
`conversation-row:` binds generated results to a continuing viewer identity and
advances freshness for changes even to omitted messages. Source-wide
`conversation-source-access:`, place visibility, and actual recipe evidence fence
access separately. A Slack hold or missed heartbeat leaves the last permitted raw
messages and generated slots visible. Only AI admission checks the live gate and
parks existing work; reopening unblocks it without creating work for idle rows.
Real place loss, retirement, disconnect, or source access issues withdraw affected
slots and FTS rows in the writer transaction. A revocation while offline applies
when Slack first validates it on reconnect. Membership moves with unchanged access
leave continuing results stale.

Only actual prompt excerpts appear in ordered `messagesRead`; other support may
include an authorized place, participant projection, or grouping proof. Prompts and
provider response text are not job payloads or live events. Current live providers
receive identifier-only invalidations; a model withdrawal forces a safe resnapshot
so a consumer discards its previous copy before reading any current projection.

Each accepted job stores a private SHA-256 of its task, recipe version, selected
profile/revision (including the execution pin), and packed prompt. A matching
readable batch revalidates stale proof under the writer fences instead of
dispatching. A current legacy batch can still hit the old manifest check; it
does not learn a digest until a legitimate model result publishes. Equivalent
touches can come from a place rename, redundant grouping proof, or resolution
of an author omitted from both selected messages and the metadata prefix. A
selected author resolution is a real recipe change. Test new Slack account
projection, not a display-name edit: only new views reach the author's row lookup.

The emitted fixture proves routing, request shape, validation, and persistence,
not model quality. On a configured service, review synthetic decision,
unresolved, and link-only exchanges separately: check the summary for missing
asks/open points and invented decisions or claims about external work.

Initial history pages commit structural placement and direct support invalidation
without replaying viewer rows or creating row/task jobs. Their history deltas carry
an import marker. One debounced `conversations.refresh` obligation drains the
committed suffix, including imported edits that did not change membership. It
parks until the durable initial-history run finishes, then waits two seconds to
let final receipts and Originals reads settle. Generation startup seeding parks
for the same reason. A foreground read that catches up first applies the same reconciliation. This is
separate from `conversations.grouping.refresh`, which drains dirty grouping units.
Explicit permission loss still withdraws reverse-supported results synchronously.
## Detail admission (#201)

The normal detail route uses one save-free writer turn, with one fresh attempt
on refusal. The worker keeps the existing replay, retirement and rule writes in
`BEGIN IMMEDIATE`, then uses `readCommitted` on the same stack after synchronous
notifications. The read-only seal checks the settled serving generation,
resolves the current address and verifies the rule counts and times against the
disclosed members. Proof and selector values come from that scope. The validated
response is transferred as UTF-8; no SQLite handle crosses the handoff. One
request-local atomic reservation races expiry, cancellation and claim. The
worker has no open transaction, permit, or writer wait bit while it waits.
The HTTP callback claims under the existing FIFO and submits once. A later
save cannot recall queued bytes. A transport exception destroys the response.

### Same-machine timing sample

Mac arm64, macOS 27.2.1 (26B131), Node 26.13.1, pnpm 12.23.0, better-sqlite3
12.10.0. Compare the emitted main worker at `78380ef` and the emitted build
candidate. File-backed SQLite, offline synthetic source, 1,400-character
messages in a thread; small = 10 messages, padded = 10 plus 1,500 unrelated
one-message conversations, long = 1,000 messages. The probe used authenticated
Fastify injection (not a kernel TCP socket) and real worker IPC. A ready save
writes an unrelated message on the sole writer and is queued on receipt of
the writer's turn-start marker. Busy adds three injected 1,000-message-equivalent
HTTP reads and decodes their bodies around each offer. No real providers or
workspace data. These are not CI timing assertions.

Settled figures in milliseconds, median/max. Each row is **6 requests per
revision**. Main hold sums its separate write and synchronous publication
turns, including repeats; CPU preparation and time between main's turns do not
block the writer and are not added to that sum. Candidate hold runs from worker
dispatch (before permit acquisition) through response submission. Save wait
runs from posting to entry into the save handler; save completion also includes
its own permit wait, write, and reply.

| Fixture | Selector | HTTP | Main hold | Main save wait | Candidate hold | Candidate save wait | Candidate save completion |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| small | default | idle | 5.8/6.0 | 2.7/2.9 | 5.6/14.2 | 9.4/17.4 | 30.6/37.3 |
| small | default | busy | 5.7/6.0 | 2.6/2.9 | 11.4/15.2 | 15.9/27.3 | 38.4/45.6 |
| small | generated | idle | 5.7/6.5 | 2.7/3.4 | 7.9/10.0 | 13.7/34.2 | 44.6/64.0 |
| small | generated | busy | 5.8/6.0 | 2.7/2.7 | 12.4/14.7 | 16.4/28.7 | 48.1/58.4 |
| padded | default | idle | 11.9/12.0 | 5.8/5.9 | 18.4/30.8 | 53.4/78.6 | 114.4/144.8 |
| padded | default | busy | 11.5/12.0 | 5.6/5.6 | 30.5/39.6 | 68.2/93.8 | 141.3/166.3 |
| padded | generated | idle | 12.2/12.7 | 5.9/6.2 | 19.2/27.0 | 51.3/59.7 | 101.6/112.9 |
| padded | generated | busy | 11.6/13.1 | 5.6/6.0 | 24.8/30.2 | 55.1/62.3 | 112.6/127.4 |
| long | default | idle | 188.7/203.9 | 95.2/98.7 | 166.5/176.8 | 179.0/223.9 | 216.0/246.0 |
| long | default | busy | 187.3/192.1 | 94.9/97.8 | 171.4/182.7 | 182.5/597.8 | 211.9/627.3 |
| long | generated | idle | 209.5/222.5 | 106.6/109.7 | 151.0/162.4 | 161.2/445.9 | 184.5/467.2 |
| long | generated | busy | 206.0/216.1 | 103.9/109.0 | 154.7/165.1 | 162.2/199.2 | 185.8/219.2 |

Phase detail for the same settled requests, also median/max in milliseconds.
Main transactions are summed across repeats; its encoding and publication are
separate HTTP work. Candidate transaction includes permit, projection and hooks;
the seal is a second, synchronous SQLite read after commit.

| Fixture | Selector | HTTP | Main transaction | Main encode | Main publication | Main repeat requests | Candidate transaction | Candidate mutable projection | Candidate seal | Candidate encode | Candidate submit |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | default | idle | 5.3/5.4 | 0.2/0.4 | 0.6/0.6 | 6/6 | 2.8/10.2 | 2.7/10.1 | 2.3/3.6 | 0.1/0.2 | 0.1/0.1 |
| small | default | busy | 5.2/5.5 | 0.2/0.3 | 0.5/0.6 | 6/6 | 3.0/3.9 | 2.9/3.8 | 2.2/2.8 | 0.1/0.2 | 0.1/0.2 |
| small | generated | idle | 5.3/6.0 | 0.2/0.2 | 0.4/0.5 | 6/6 | 4.4/6.4 | 4.4/6.3 | 3.1/3.5 | 0.2/0.2 | 0.1/0.1 |
| small | generated | busy | 5.3/5.4 | 0.2/0.3 | 0.5/0.6 | 6/6 | 4.0/4.6 | 3.9/4.5 | 2.9/3.4 | 0.2/0.3 | 0.1/0.2 |
| padded | default | idle | 11.4/11.5 | 0.2/0.2 | 0.4/0.5 | 6/6 | 9.9/15.4 | 9.9/15.2 | 8.0/14.5 | 0.2/0.4 | 0.1/0.2 |
| padded | default | busy | 11.1/11.5 | 0.2/0.2 | 0.5/0.5 | 6/6 | 11.4/14.9 | 11.3/14.7 | 10.3/14.2 | 0.2/0.3 | 0.1/0.1 |
| padded | generated | idle | 11.7/12.1 | 0.2/0.2 | 0.5/0.6 | 6/6 | 9.8/11.1 | 9.7/11.1 | 8.9/15.5 | 0.2/0.3 | 0.1/0.1 |
| padded | generated | busy | 11.1/12.6 | 0.2/0.3 | 0.5/0.5 | 6/6 | 9.2/10.0 | 9.1/9.9 | 8.4/10.7 | 0.2/0.3 | 0.1/0.1 |
| long | default | idle | 187.7/202.9 | 7.1/7.3 | 1.0/1.1 | 6/6 | 110.9/117.6 | 110.8/117.5 | 50.7/54.0 | 4.2/4.5 | 0.4/0.7 |
| long | default | busy | 186.3/191.2 | 7.5/10.8 | 0.9/1.2 | 6/6 | 111.5/118.0 | 111.4/117.9 | 50.5/54.2 | 4.1/4.8 | 0.3/0.6 |
| long | generated | idle | 208.5/221.1 | 7.7/7.9 | 1.0/1.4 | 6/6 | 100.4/109.8 | 100.4/109.7 | 46.2/47.9 | 4.0/4.4 | 0.4/0.7 |
| long | generated | busy | 204.9/215.2 | 7.9/8.8 | 1.1/1.6 | 6/6 | 100.4/103.7 | 100.3/103.6 | 45.9/52.4 | 4.0/4.4 | 0.4/1.0 |

First read after synthetic import: **one request per row per revision**
(milliseconds). Main's two transaction and publication entries are in attempt
order. Candidate submit is included in its full hold.

| Fixture | Selector / HTTP | Main tx turns | Main encode turns | Main publication turns | Main save wait / status | Candidate tx / seal / encode / handoff | Candidate hold | Candidate save wait / status |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small | default / idle | 17.7, 2.8 | 1.0, 0.2 | 0.2, 1.6 | 17.8 / 200 | 18.6 / 2.3 / 0.8 / 0.3 | 23.1 | 30.1 / 200 |
| small | generated / busy | 16.6, 2.8 | 0.4, 0.2 | 0.1, 0.1 | 16.7 / 503 | 23.0 / 3.1 / 1.5 / 6.2 | 33.9 | 51.7 / 200 |
| padded | default / idle | 21.4, 5.9 | 0.1, 0.1 | 0.1, 0.4 | 21.5 / 200 | 42.0 / 7.2 / 1.1 / 0.2 | 50.6 | 70.9 / 200 |
| padded | generated / busy | 21.8, 6.0 | 0.1, 0.1 | 0.1, 0.4 | 21.9 / 200 | 35.2 / 11.2 / 1.5 / 8.3 | 56.3 | 87.9 / 200 |
| long | default / idle | 908.4, 94.3 | 3.9, 7.0 | 0.1, 0.1 | 909.9 / 503 | 1126.0 / 56.8 / 6.3 / 0.2 | 1190.0 | 1252.6 / 200 |
| long | generated / busy | 1028.1, 145.4 | 4.0, 10.9 | 0.1, 0.4 | 1029.8 / 503 | 982.7 / 48.5 / 5.7 / 5.5 | 1043.0 | 1098.2 / 200 |

Candidate handoff, milliseconds (median/p95/max; nearest-rank p95). The
natural sample has **0/78** first expiries, **0/78** final turns, **0/78**
requests exhausting both offers due to transport delay, and **0/78** storage
errors. Each settled row above has **0/6** for those counts; each first read
above has **0/1**. These are observed counts, not availability guarantees.

| Fixture | Selector | HTTP | Offers | Handoff |
| --- | --- | --- | ---: | ---: |
| small | default | idle | 6 | 0.1/0.2/0.2 |
| small | default | busy | 6 | 6.2/9.3/9.3 |
| small | generated | idle | 6 | 0.1/0.2/0.2 |
| small | generated | busy | 6 | 5.5/6.8/6.8 |
| padded | default | idle | 6 | 0.1/0.3/0.3 |
| padded | default | busy | 6 | 8.3/10.1/10.1 |
| padded | generated | idle | 6 | 0.2/0.2/0.2 |
| padded | generated | busy | 6 | 6.8/9.2/9.2 |
| long | default | idle | 6 | 0.1/0.1/0.1 |
| long | default | busy | 6 | 5.0/5.5/5.5 |
| long | generated | idle | 6 | 0.1/0.2/0.2 |
| long | generated | busy | 6 | 4.4/6.1/6.1 |
| long | default | forced first expiry, then final claim | 2 + 2 | 100.0/100.0/100.0 deadline; 0.1/0.1/0.1 claim |
| long | generated | forced first expiry, then final claim | 2 + 2 | 100.0/100.0/100.0 deadline; 0.1/0.2/0.2 claim |

The forced probe spent 115 ms processing synthetic large responses at the first
offer: **4/4** first offers expired at their configured 100 ms deadlines, **4/4**
used a final attempt, **0/4** final offers expired, **0/4** exhausted both, and
**0/4** returned a storage error. The recorded deadline is not a separate
measurement of the worker's wake latency. The save entered after
301.0/310.9 ms (median/max), between the attempts. The final attempt got
the 100 ms floor when its pre-offer phases already took more than 150 ms.

Main returned 3/78 503s under this save
overlap; its transactions released before validation and its later, separate
publication turns. The candidate avoided those refusals at the cost of
longer uninterrupted writer occupancy. In the long settled case, one
candidate turn was shorter than main's two turns combined, but the ready
save still waited longer because it could no longer run between them. **Review timing before rollout**: long first reads
on both revisions exceed the 250 ms target and the candidate adds a material
settled-read cost in its read-only seal (not in the handoff or socket enqueue).
The candidate's first-long holds were about 1.04–1.19 s; active projection and
handoff do not enter the 1,000 ms permit-acquisition latch. The measurements
do not justify raising either limit.

### Build verification

The post-projection barriers in `source-formation.int.test.ts` queue saves
behind a live offer, abandon offers before committing withdrawals, force an
independent last-offer expiry, and keep several detail reads pending alongside
a save and a due job. The same-head material case checks that the writer
really de-authorized previously disclosed author evidence without moving the
public log. Other cases exercise place and off-row proof withdrawal, edits
and tombstones, retired choices, negative-to-visible and visible-to-negative
addresses, account permission, credential withdrawal, and binding change.
The Conversations unit suite steps past heartbeat expiry without a
stored withdrawal and checks last-known generated content. A separate
sealing test checks that before-commit and synchronous post-commit writes
are visible. The reservation and HTTP tests cover the clock math, late
claim, cancellation, sanitized refusal, and a throwing transport.

Local: the reservation/HTTP/permit tests (14), Conversations (62),
formation/asks/lifecycle integration (49), and the emitted Team summary
fixture passed. Nx lint and typecheck for Service, Conversations, Lifecycle,
and Attention passed. The generated file passed all five cases without the
temporary retry, in the service tests using the hosted `5/6` sharder locally.
That shard did not pass as a whole: the prefix rebuild, Browse scale and
Claude diagnostics boot cases could not bind IPv4 loopback (`listen EPERM`).
No hosted CI was launched here.

`pnpm verify` could not run the static-unit, browser, integration, or
native-mac groups: pnpm's store operation lock was denied by the sandbox
during dependency preparation. Packaging was not selected. The targeted
checks used prepared, lockfile-matched dependencies and do not substitute
for those groups.

## Normalized grouping evidence

Pair and split use v2 alias-free Markdown excerpts; recurrence and unit vectors use
plain projections. A citeable explicit witness can have no semantic text, and a bare
quoted external link can be evidence without making a vector. An accepted body-only
change rechecks existing indexed work; do not add it to live reply or placement inputs.
Grouping keeps channel context in pair and vector lanes only, with type-only direct
places. Author relationships use existing permission and view evidence, not names.


### Grouping answer comparison

Live grouping's compact schema omits pair reasons and split-part outcome text. Only
those exact echoed keys are stripped; offered IDs and witness rules are unchanged.
The offline comparison holds both versions to the same inputs and a single cap across
first sends and repairs. It stores private reports under `data/lab/`; the build does not
use the private archive or send model requests.

### Grouping settlement for AI ordering (#88)

`ai-order.ts` in the Conversations package updates live and latest-message rank in the visible
membership write. Slack intake supplies an observation sequence only for a first accepted
live create; gap replay and edits don't supply it. Live rank moves by its triggering member.
A full join keeps the larger accumulated front time; a split keeps time on the surviving
address. A terminal cohort retires its live trigger and front credit.

The grouping writer records channel input coverage when it drains dirty units and commits
new discovery/judge work. The service reads pending, running and resumable grouping carriers,
including the remaining scope, alongside coverage. One pair can hold both of its channels.
A rejected split can remain dirty without holding anyone: it needs an actual carrier or
continuation. Existing seed cursors survive restart; a covered restart is not a new seed.
Seed and refresh pages prefer recent units. Reference-removal continuations use background
priority, like the other grouping maintenance jobs.

The writer resets judge elapsed time only when it saves a usable judgment, including
no-change. The existing serving-vector publication hook resets vector elapsed time when
grouping is waiting for that part. Resetting a clock is not a new grouping obligation.

`conversations.test.ts` observes these facts at real writer commits: partial pages retain
their remaining carrier, a join commits its split before clearing the pair, and intake
after a finished outcome retains the required check as coverage advances. Its restart
fixture reopens SQLite on the saved seed cursor and verifies no reseed after completion.
