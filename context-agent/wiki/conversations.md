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
not consume progress or redispatch the same input. Changed evidence can wake
that pending window. Each result fences only the captured read set, so a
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
Unchanged startup scans do not advance its generation. `pending_vectors` waits
for a publication, serving-space change, or startup reconciliation, not a poll
while the model downloads. Explicit signals do not wait for vectors. Route setup
uses Jobs' `needs-setup:route:grouping-judge`; both prompts use that existing task.
Use job status and usage outcomes to distinguish placement delay, blocked
setup, failed validation, and in-flight grouping work. Don't log prompts,
model reasons, excerpts, or raw provider errors.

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
