---
date: 2026-11-29
status: accepted
superseded_by: null
---
# Property projection identity

**Decision:** Give each live property projection a non-reused SQLite row ID in an ordinary
catalog, use it as the FTS5 row ID, and attach name evidence to the catalog row.

**Rationale:**
- The catalog's unique `(scope, property_ref)` index locates the current FTS row without scanning
  the virtual table on every write or during a withdrawal.
- A name refresh can replace a projection without advancing the property's value version. An
  old FTS row from that version must not borrow the new name evidence. Joining the catalog and
  the FTS row ID makes the old row ineligible.
- A name-only access loss uses the name evidence reverse index to locate affected projections
  even when no property's slot depends on that material.

**Constraints:** Update the property, catalog, name evidence, FTS, and change log in the same
writer transaction. Search still checks the live value version, kind, and permissions independently.

**Rejected:** Look up FTS by unindexed identifiers and couple name evidence only to value version.
