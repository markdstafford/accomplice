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

Slack confirms an open connection periodically. Holds, timeouts, and confirmations
change source health, not conversation membership or retirement history. Only
stored permissions and visible structural evidence govern the current projection.
The first replay of an older checkpoint rebuilds the cohort without its old gate
samples; it does not erase saved addresses.

To reset a current projection, clear `conversation_projection_generation`,
`conversation_projected_rows`, and `conversation_projected_members` together.
Those tables are generation zero. Clear its `conversation_viewer_head` too;
do not use this reset with an active build or a positive serving generation.
Do not clear `conversation_replay`, `conversation_addresses`, or
`conversation_address_members`. A current exact address takes precedence
over any retirement entry. A scope is an immutable action-time set of IDs;
it is not a redirect and never expands with future grants.

Migration 0034 separates the serving and action position columns, and adds three
durable work queues: a per-viewer refresh cut, pending live replies, and deferred
model reconciliation keyed by address. An open cut keeps its oldest deadline;
after closing, new pages accumulate behind its pinned target. A deadline or
capacity close can publish structural changes without allowing background models.
Finish, pause, cancellation or a confirmed Slack coverage access park closes
and releases model work;
a genuine Slack model gap also has its own, separate dispatch guard. Own live
replies are delivered through their durable obligation after rechecking binding,
author and scope, not inline in message intake.
An Ask result is fenced while a pending own reply can intersect its shared
placement; draining those obligations releases the placement wait. Startup
detects an old cache format from its stored permission marker and queues
hydration without loading replay state in the read path.

Action readiness can certify a lagging untouched place via latest operation
watermarks and the indexed live and retired membership. Complex changes and old
operations use a conservative global mark. The production refresh switches
staged placement generations, but does not yet reserve action-page credits or
pre-stage an action root before accepting Slack history.

Migration 0035 separates Slack history admission (`active`, `paused`, `cancelled`)
from coverage phase. Advancing the admission revision fences observations already
in flight. A pause or cancellation closes the committed observer cut, not the Slack
coverage claim; cancellation reports limited coverage and discards the remainder.
Do not use cancellation to stop the service: SIGTERM must leave the cursor resumable.
Model backlog rows save the last acknowledged stable consumer name. Renaming or
adding a consumer before that cursor requires an explicit reseed or migration.
The emitted publisher puts work in the promoted generation's transition outbox.
Transfer identities apply before retirement and row reconciliation. Each event's
effects and acknowledgement share a writer transaction. The structural sequence
checkpoint advances after the drain, not at the pointer flip.

Migration 0035 also stores ordered semantic parts of immutable operation deltas. The
normalizer reads byte slices since byte offsets stay stable across Unicode, and
commits parts, the cursor, and any continuation together. History can contain a
partially normalized operation; consumers only read through the completed marker.
Emitted intake defers placement reconciliation to refresh; own replies wait for
its durable frontier. Refresh waits for the closed cut's normalization marker.

Migration 0036 leaves installed rows in place. The refresh owner registers a warm
generation zero by comparing the current permission digest and marker, without
opening the legacy basis. Serving views resolve each natural key against the
head's immutable generation interval (including tombstones), not a chain of
parents. Binding and stored place/proof changes advance a separate authority
revision. A cold draft hides the unavailable base; ordinary append never changes
the pinned target. Abandonment must remove draft records and reopen their prior
intervals before a replacement can start. A SQLite reader already in a snapshot
continues to see its old pages during reclamation.

The storage adapter preserves historical ordered membership and merge origins as
separate records. Migration 0037 adds workspace partitions for outer lineage,
a nested historical authority cutoff, and the final serving computation. The
nested completed sequence and intra-operation output offset are independent of
the outer frontier. A reader may reapply immutable facts to hydrate its maps,
but it loads committed placements from the workspace instead of replaying the
completed graph operations. Provisional versions at a later logical sequence
remain private even after part of that operation commits.

A normal warm action miss captures its indexed dirty through-position and waits
without holding the writer or publication permit. History-source updates mark
old and new merge anchor places and external proof references. Action reads
traverse these dependencies from the requested live and retired cohorts, not
the ledger gap. Closed merge anchors are retained because withdrawn proof can
change historical lineage. Active model-cut cases keep the conservative fence
until their own reverse index exists. The action frontier supplies the wake;
binding, scope and the original token are rechecked for the receipt.

Migration 0038 adds one private fetched message page per active Slack history
run. Acceptance rechecks the provider binding, admission revision, cursor,
generation, and place grant. It commits one debt marker for the accepted page
if its ledger sequence advances. While that marker is ahead of the action
frontier the next staged page parks, and the covering action commit removes
the marker and wakes the parked job. Debt pulls the replay cut forward rather
than adding a two-second debounce per accepted page. Pause and cancellation
discard staged bytes, not accepted history. The private response is not yet
a prepared action root, and the one-page cap does not prove a 16-turn cap.
Preparing that root requires stable identities for provisional source messages
and operations; the raw observations alone cannot certify the remaining work.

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
