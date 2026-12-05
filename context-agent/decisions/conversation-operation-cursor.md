---
date: 2026-12-05
status: accepted
superseded_by: null
---
# Conversation operation cursor

**Decision:** Convert immutable operation deltas from bounded byte slices into
semantic parts, and publish their completeness separately from the in-operation cursor.

**Rationale:** Stable byte offsets resume across encoding boundaries without
re-reading earlier parts; a completed sequence distinguishes an empty operation
from a partial one. The lease, cursor, parts, and continuation share a writer commit.

**Constraints:** Preserve immutable ledger rows and natural IDs. The converted
parts do not authorize a read or replace the serving marker.

**Rejected:** Paginating the results of `json_each` over an arbitrary old blob;
each page would start from the whole serialized operation again.
