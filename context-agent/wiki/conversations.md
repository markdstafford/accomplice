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
Do not clear `conversation_replay`, `conversation_addresses`, or
`conversation_address_members`. A current exact address takes precedence
over any retirement entry. A scope is an immutable action-time set of IDs;
it is not a redirect and never expands with future grants.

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

`apps/service/src/sources/sources.int.test.ts` drives the emitted app and its
sole writer with fake Slack. The seed test starts from migration 0012 and uses a
development-only temporary trigger to stop after the first committed place.
Restart removes that connection-local trigger without changing the saved cursor.
The intake fault trips when the writer flushes the conversation change entry;
the test inspects rollback before the socket gap commits its own visibility
events and jobs.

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
for the same reason. A foreground read that catches up first applies the same
reconciliation, so it cannot consume a pending refresh without recording
generation work. Explicit permission loss still withdraws reverse-supported
results in the source transaction.
