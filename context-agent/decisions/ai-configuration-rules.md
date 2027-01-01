---
date: 2026-12-31
status: accepted
superseded_by: null
---
# AI configuration rules

**Decision:** Keep these detailed rules behind ADR-006 (provider configuration) and ADR-007 (local embeddings).

- **New embedding space:** changing the model, its version, the dimension, the input recipe, or local versus remote defines a new space, with its own vectors and a rebuild. Rotating a credential doesn't. Moving to another address doesn't either, but only if the configuration shows both serve the same pinned model and version with the same recipe. If that's unknown, it is a new space.
- **During a rebuild:** two spaces accept results, the one serving and the one being built. A result goes only to the space of the revision that made it, so a topic edited meanwhile is embedded into both. If the user switches from B to C while A serves, A keeps serving, C is built, and late results for B are discarded and never count toward C.
- **Changing a language model:** affects later results only. Existing values keep their provenance and are made again only when they would be anyway.
- **Validation on save:** references must resolve. A remote target passes a connection test, and where the provider allows it, a check that the model is available and supports the task. A local target loads, and its file matches its checksum. Failures never reveal a secret.
- **Output:** ask for structured output and validate it against a schema. Invalid output is retried or fails, and is never published.
- **Cost:** record usage for each call against its task and revision. Show money only when the provider reports a charge, or as a labeled estimate from known rates. Otherwise show it as unknown. Local embeddings have no charge per call.

**Rationale:** Vectors from different spaces can't be compared, and two gateways can use one model name for different models.

**Constraints:** How calls are chosen and sent is in [check choices](ai-check-choices.md) and [one sender](ai-one-sender.md).

**Rejected:** Treating a matching model name as proof of the same embedding model.
