---
created: 2026-11-28
last_updated: 2026-12-24
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 006: Configurable AI providers, profiles, and task routing

## Status

Accepted

## Context

Accomplice calls AI models for a fixed set of tasks (`spec.md`): the grouping judge, generated
conversation properties, outcome evidence, topic assignment, unstructured attention rules and asks, and
embeddings. These tasks differ a great deal: some run on almost every change and must be cheap and
fast; summaries become the record of a conversation once its messages are dropped, and need a stronger
model.

What matters most:

- **The user chooses** which provider and model does which task. Companies route AI traffic
  differently: a provider's own API, a company gateway that speaks a provider's protocol, or a cloud
  account.
- **Change without code.** Moving a task to another model is a settings change.
- **Secrets stay secret.** API keys never appear in configuration responses, logs, or the client.
- **Every result is explainable.** Provenance records which provider, model, and settings produced each
  value (`properties`).
- **Cost stays visible**, because high-volume tasks multiply quickly.

## Decision

AI use is configured as data in the service, in four linked records:

- **Credentials**: a named reference to a secret in the keychain (or the host's secret store), never the
  secret itself.
- **Endpoints**: a protocol (initially the Anthropic Messages protocol and the OpenAI-compatible
  protocol) and an address, using one credential. A provider's API and a company gateway are both
  endpoints.
- **Profiles**: a model and where it runs, with its settings. A profile's **target** is either:
  - **remote**: an endpoint, which supplies the protocol, address, and credential; or
  - **local**: a runtime inside the service (node-llama-cpp, ADR-007) and a pinned model file with its
    checksum, needing no endpoint or credential.

  A profile can also run through a Claude Team seat, using the Claude Code installed on the Mac.

  Settings include effort and thinking where the model supports them, output limits, and for embedding
  profiles the dimension and the input recipe (ADR-007).
- **Revisions.** Every change to a profile creates a new revision. Jobs record the revision they
  resolved when they started, and so does every result's provenance, so a past result always shows the
  settings it actually used. For embedding profiles, a change to the model, its version, the dimension,
  the input recipe, or local versus remote defines a **new embedding space**, with its own vectors and a
  rebuild (ADR-007). Rotating a credential keeps the space. Moving to a different endpoint address keeps
  it only when the configuration establishes that both destinations serve the same pinned embedding
  model and version with the same recipe; when that is unknown (for example, two gateways that accept
  the same model name), it is a new space with a rebuild. Either way, provenance records the target
  revision actually used.
- **Spaces during a rebuild.** While a rebuild runs, two embedding spaces accept results: the one
  **serving** queries and the one **being built**. Each result goes only to the space of the revision
  that produced it, under the usual access and freshness checks (ADR-009), so a topic edit made
  mid-rebuild is embedded into both. If the user switches again before the rebuild finishes (from B to
  C while A is serving), A keeps serving, C becomes the space being built, and late results for B are
  discarded and never count toward C's coverage.
- **Routing**: a table from each task to a profile. Every task must route to a profile of the right
  kind (language or embedding). The default embedding route points to a local profile; switching to a
  hosted embedding model is a matter of pointing the same route at a remote profile, which creates a new
  embedding space and starts a rebuild.

How it's used:

- The service resolves a task to its profile when it starts a job, and records the profile, model, and
  settings in the result's provenance.
- Model output is requested in a structured form and validated against a schema before it is used;
  invalid output is retried or treated as a failed attempt, never published.
- Configuration is validated when written: references must resolve; for a remote target, a connection
  test confirms the endpoint and credential work and, where the provider allows it, that the chosen
  model is available to that account and supports the task's operation; for a local target, that the
  runtime loads, the model file matches its checksum, and the settings match the model. Failures are
  reported without revealing secrets.
- **Defaults versus readiness.** Default routes ship with the app, but a route is ready only when its
  profile validates. On a fresh installation the local embedding profile works once its model file is
  downloaded, while the language routes need a credential. Until then, everything that doesn't need a
  language model works (structural grouping, formal attention rules, embeddings, views), and model jobs
  wait in a "needs setup" state instead of retrying. When a credential is added and validates, they
  resume. A configuration that is invalid or unsupported is shown to the user as something to fix, and
  its jobs pause rather than retry.
- Changing a language-model route or profile affects future generations; existing values keep their
  provenance and are regenerated only as they would be anyway. A change that defines a new embedding
  space starts a rebuild (ADR-007).
- Each call records its usage (tokens, where reported) against its task and profile revision. A
  monetary cost is shown only when it can be known: a charge the endpoint reports, or an estimate from
  known rates, labeled as such; otherwise cost is shown as unknown. Local embeddings have no per-call
  charge.
- **Default task-to-profile mappings** ship with the app: high-volume tasks (grouping judge, asks and attention rules, topic
  assignment, outcome evidence, short generated properties) route to a fast, inexpensive model;
  summaries route to a stronger one; embeddings route to the local model (ADR-007). At scaffold time
  that means the current smallest and mid-tier Claude models, with exact model names recorded in the
  default configuration, not here.

## Consequences

**Positive:**

- A user or company can point any task at the provider and model they allow, including through a
  gateway, with no code change.
- Cheap tasks stay cheap and the summary task gets a stronger model, by configuration.
- Provenance makes every generated value traceable to the model that produced it.
- Secrets stay in the keychain or secret store; configuration can be shown and exported safely.
- Usage per task makes spend visible where rates are known, and tuning measurable.

**Negative:**

- Supporting two protocols means two client paths to test, and features (structured output, thinking
  settings) differ between them.
- Users can route a task to a model that does it poorly; the defaults and later tuning have to carry
  most users.
- Prompts are tuned for particular models; moving a task to a very different model may need prompt work.
- More configuration surface to validate, migrate, and present.

## Alternatives considered

### Option 1: One fixed provider and model per task, in code

Each task calls a specific model chosen by the developers.

**Pros:**

- Simplest to build and test.
- Prompts are tuned for exactly one model.

**Cons:**

- Companies that must route AI through their own gateway or account can't use Accomplice.
- Changing models needs a release.

**Why not chosen:** Configurable providers are a stated requirement from the start.

### Option 2: A separate AI gateway service

Run a gateway (such as LiteLLM's proxy) that all calls go through, with routing configured there.

**Pros:**

- One place for many providers, with retries and spend tracking built in.

**Cons:**

- Another service to install and run beside each user's service.
- Provenance and per-task cost would have to be reconciled across two systems.

**Why not chosen:** The routing Accomplice needs is small; keeping it in the service keeps provenance,
secrets, and cost in one place. A company gateway can still be used as an endpoint.
