# Property schema

List the production properties registered by concepts. The service registry is authoritative; update
this table when adding, changing, or removing a production definition. Test fixtures do not belong
here. See [property authoring](properties.md) for registration and ownership.

| Item kind | Name | Kind | Origin | Scope | Correctable | Stale usable |
| --- | --- | --- | --- | --- | --- | --- |


## Participants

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
`conversation-visible-structure` version 1 publishes these values:

| Name | Kind | Origin | Scope | Inputs |
| --- | --- | --- | --- | --- |
| `places` | Reference (multiple) | Rule | Shared | Permitted source-place records; empty if none |
| `participants` | Reference (multiple) | Rule | Shared | Current author joins and participant view targets; empty if none |
| `startedAt` | Date | Rule | Shared | Earliest visible original message time |
| `lastActivityAt` | Date | Rule | Shared | Latest visible original or accepted edit time; tombstones use original time |
| `messageCount` | Number | Rule | Shared | Distinct visible members, including readable structural tombstones |

Properties stores the collection evidence with the source and target evidence. The wire
response carries readable evidence, not the collection cache's internal epochs,
value version, or recomputation time.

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

Only set text enters FTS. Pending and computed empty do not match. The batch writer
replaces slots, support, provenance, search projections, and invalidations together.
