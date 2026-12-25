# Property schema

List the production properties registered by concepts. The service registry is authoritative; update
this table when adding, changing, or removing a production definition. Test fixtures do not belong
here. See [property authoring](properties.md) for registration and ownership.

| Item kind | Name | Kind | Origin | Scope | Correctable | Stale usable |
| --- | --- | --- | --- | --- | --- | --- |


## Participants

The private `source-account.personalReferenceLabel` is personal user-authored text on
an exact account ID, not a participant view. Only the reference presentation boundary
reads it; there are no view operations or FTS entries for it.

All item references are authorized participant view IDs, not shared identity IDs.

| Name | Kind | Origin | Scope | Correction |
| --- | --- | --- | --- | --- |
| `name` | Text | Source | Shared | None; authorized name/handle or neutral kind |
| `kind` | Choice (person, bot, agent) | Rule | Shared | None; an agent override requires admitted evidence |
| `inactive` | Flag | Rule | Shared | None; all accounts explicitly deactivated |
| `relationship` | Labels (manager, report, peer, team, vip, external) | Rule | Personal | Participant-owned ledger, resolved per label; the owner can project explicit empty |
| `importance` | Choice (low, medium, high) | Rule | Personal | Participant-owned ledger; direct winner overlays the current computed slot |

The owner-projection registration in Properties does not enable the generic correction
path. Participant actions anchor to the current account set; the core still validates
material epochs, owns withdrawals and search, and emits `property.changed`.

## Conversations

All five rules are shared and non-correctable. The owner uses a viewer-row item key
so one viewer's permitted inputs cannot overwrite another's. The rule
`conversation-visible-structure` version 2 publishes these values:

| Name | Kind | Origin | Scope | Inputs |
| --- | --- | --- | --- | --- |
| `places` | Reference (multiple) | Rule | Shared | Permitted source-place records; empty if none |
| `participants` | Reference (multiple) | Rule | Shared | Current author joins and participant view targets; empty if none |
| `startedAt` | Date | Rule | Shared | Earliest visible original message time |
| `lastActivityAt` | Date | Rule | Shared | Latest visible original or accepted edit time; tombstones use original time |
| `messageCount` | Number | Rule | Shared | Distinct visible members, including readable structural tombstones |

Properties stores compact row, collection, distinct place/author/target and active
join support. The formation reverse keys route exact member losses before commit.
The wire response carries readable evidence, not internal row/collection epochs,
non-disclosed witness refs, value versions, or recomputation time.

Generated slots are also shared and non-correctable, with model origin and the same
viewer-row key. Their results may remain stale only while all recorded support is
readable.

| Name | Kind | Task | May be empty? |
| --- | --- | --- | --- |
| `title` | Text | `conversation-properties` | No |
| `state` | Text | `conversation-properties` | No; describes the exchange, not the lifecycle state |
| `mover` | Reference (multiple participants) | `conversation-properties` | Yes; no mover identified |
| `outcome` | Text | `conversation-properties` | Yes; the aim, not #16's outcome status |
| `progress` | Text | `conversation-properties` | Yes; no progress identified |
| `summary` | Text | `conversation-summary` | No |

Only set text enters FTS. For these five text fields, a validated Markdown value
indexes plain wording and safe fallback labels, not destinations. Legacy values
without private accepted coverage retain literal indexing. Pending, computed empty,
and an empty Markdown projection do not match. The batch writer
replaces slots, support, provenance, search projections, and invalidations together.
Generated detail variants optionally store `inputFingerprint` and private normalized
excerpt coverage; structured outcome
evidence also stores an optional `witnessSelector` of at most eight typed IDs.
Neither is public provenance. Old rows need no backfill. Revalidation retains
the original compute time and dispatched manifest while replacing checked support.

### Lifecycle

Lifecycle definitions are shared, non-correctable, and independently stored on the
same stable viewer-row item key. A generated `outcome` is an optional input; it is
not evidence of settlement on its own.

| Name | Kind | Origin | Inputs |
| --- | --- | --- | --- |
| `outcomeEvidence` | Structured, internal | Model (`outcome-evidence`) | Exact authorized recipe inputs and permission dependencies; one accepted snapshot |
| `outcomeStatus` | Choice (unachieved, achieved, abandoned) | Rule | Consumed evidence slot, including its version and staleness |
| `lastQualifyingActivityAt` | Date | Rule | Latest readable qualifying source event; empty if evaluated and none |
| `lifecycleState` | Choice (active, inactive, complete) | Rule | Outcome status; activity date and inactivity period for unachieved outcomes |
| `fidelity` | Choice (full, summarized, partial) | Rule | Admitted exact originals; summarized is reserved and not written |

The structured slot has no search or view operations and never appears in the
detail payload. Activity is separate from the structural `lastActivityAt` and
lifecycle state is separate from the generated descriptive `state`. A pending
value carries no explanation or previous value. See [lifecycle](lifecycle.md).

### Conversation asks

Both slots are personal, non-correctable, and have no filter, sort, or search operations.
Attention owns both slots on the current viewer-row item key.

| Name | Kind | Origin | Value and support |
| --- | --- | --- | --- |
| `asks` | Structured | Model (`asks` recipe, `attention` route) | Set stores ordered ask `ids` and `headlineAskId`; empty stores an assessed empty result. Pending exposes neither. The accepted row revision also identifies the permitted handled IDs. |
| `asksChecking` | Flag | Rule (`attention-asks-check`) | True only while the row has an applicable durable reply generation; supported by the current viewer row and projected only with an outstanding snapshot. |

Ask provenance records route, provider, model, profile ID and revision, prompt version, computation
time, and the captured message IDs and versions (including tombstone markers). Permission support
also covers the row proof, profile, participants, and admitted prior evidence. Neither proof references
nor the internal checking flag are exposed as standalone detail properties.

## Personal topics

| Item kind | Name | Kind | Origin | Scope |
| --- | --- | --- | --- | --- |
| Topic | `name`, `description` | Text | User | Personal |
| Topic | `status` | Choice (active, upcoming, archived) | User | Personal |
| Topic | `people` | Reference (multiple participants) | User | Personal |
| Topic | `relationship` | Labels (owner, contributor, following) | User | Personal |
| Topic | `computedWeight`, `effectiveWeight` | Choice (low, medium, high) | Rule | Personal |
| Conversation | `topics` | Reference (multiple topics) | Rule | Personal |

Topics registers read projections on Properties rather than an aggregate slot. The owner's
projection admits each basis separately; dropping one route to membership does not require all
other proofs to be regenerated. Choices and explicit weights use the Topics command ledger, not
generic correction. An evaluated negative or bounded empty result is not a positive reference.
