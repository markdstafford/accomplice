---
date: 2026-12-18
status: accepted
superseded_by: null
---

# Account kind provenance

**Decision:** Keep the connection-scoped source UUID stable from first observation, and keep account kind unknown until an authorized classification supplies it.

**Rationale:**
- An account anchor is sufficient for attribution, not for human or automated rules, joins, manager evidence, or the person picker. Direct selections and native self binding do not depend on kind.
- Classification stamps store the authorizing connection, observation class, and ordered version. An unclassified event or a display-only profile cannot set kind. Name and photo have independent first-observation defaults and may arrive separately.
- To preserve the existing participant CHECK, the shared singleton stores an unknown marker. Authorized graph inputs, not that table's filler kind, drive judgments and API output.

**Constraints:** Per the approved #141 historical exception, existing kinds remain usable as observed; they are not reclassified, rewritten, or given a new provenance stamp by the migration. A pre-change partial live member event could have defaulted to person. That historical row can still supply human or manager evidence until corrected by an ordinary authorized observation.

**Rejected:** Native ID prefixes as classification; eager profile I/O on message intake; upgrading historical rows from their version; using participant IDs as source reference targets.
