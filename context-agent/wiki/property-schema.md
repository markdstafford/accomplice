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
