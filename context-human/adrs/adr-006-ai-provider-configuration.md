---
created: 2026-11-28
last_updated: 2026-12-26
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

- **The user chooses** which provider and model does which task. People pay for AI differently, by
  subscription or by use, and companies route it differently: a provider's own API, a company gateway
  that speaks a provider's protocol, or a cloud account.
- **Change without code.** Moving a task to another model is a settings change.
- **Secrets stay secret.** API keys never appear in configuration responses, logs, or the client.
- **Every result is explainable.** Provenance records which provider, model, and settings produced each
  value (`properties`).
- **Cost stays visible**, because high-volume tasks multiply quickly.

## Decision

AI use is configured as data in the service, in four linked records:

- **Credentials**: a named reference to a secret in the keychain (or the host's secret store), never the
  secret itself.
- **Providers**: a connected way to use a company's models. It is either a subscription the user signs
  in to, or an address with a protocol (initially the Anthropic Messages protocol and the
  OpenAI-compatible protocol) and usually an API key. A subscription and an API key differ only in how
  the user signs in and pays. The user can connect several, including two of the same kind, such as a
  work and a personal subscription.
- **Profiles**: a model and where it runs, with its settings. A profile's **target** is either:
  - **remote**: a provider, and any model that provider offers; or
  - **local**: a runtime inside the service (node-llama-cpp, ADR-007) and a pinned model file with its
    checksum, needing no provider or credential.

  Settings include effort and thinking where the model supports them, output limits, and for embedding
  profiles the dimension and the input recipe (ADR-007).
- **Revisions.** Every change to a profile creates a new revision. Jobs record the revision they
  resolved when they started, and so does every result's provenance, so a past result always shows the
  settings it actually used. For embedding profiles, a change to the model, its version, the dimension,
  the input recipe, or local versus remote defines a **new embedding space**, with its own vectors and a
  rebuild (ADR-007). Rotating a credential keeps the space. Moving to a different provider address keeps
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
  kind (language or embedding). The user picks one model for every language task, and can pick a
  different one for a group of tasks, such as summaries and outcomes. The embedding route points to the
  local profile (ADR-007).

Every provider implements **one interface**, which covers signing in, listing models, limits, and
recognizing the account. The code that sends, retries, records, and shows model calls uses only that
interface, so a new provider needs one adapter. Each call takes two steps:

1. **Get ready:** the provider confirms the account and measures the request.
2. **Send:** the provider sends the request that was measured.

The service records that it is about to send between the two steps, so after a crash it knows whether a
call may have been sent.

Each subscription has **its own sign-in**, separate from the provider's other apps on the same Mac and
held by the provider's own software. Using Claude Code for other work leaves Accomplice's account
unchanged.

How it's used:

- The service resolves a task to its profile when it starts a job, and records the profile, model, and
  settings in the result's provenance.
- Model output is requested in a structured form and validated against a schema before it is used;
  invalid output is retried or treated as a failed attempt, never published.
- Configuration is validated when written: references must resolve; for a remote target, a connection
  test confirms the provider and credential work and, where the provider allows it, that the chosen
  model is available to that account and supports the task's operation; for a local target, that the
  runtime loads, the model file matches its checksum, and the settings match the model. Failures are
  reported without revealing secrets.
- **The user turns AI on.** On a fresh installation the local embedding profile works once its model
  file is downloaded. The language tasks start once the user has connected a provider, chosen a model,
  and turned AI on, so the user decides who reads their conversations. Turning AI off keeps those
  choices. While AI is off, everything that works without a language model continues (structural
  grouping, formal attention rules, embeddings, views), and model jobs wait.
- **Each provider stops on its own.** If a provider is signed out, over its limit, or not answering, the
  tasks that use it wait for it, the others continue, and the user is shown what to fix. If the
  signed-in account changes, that provider stops until the user confirms the new account.
- Changing a language-model route or profile affects future generations; existing values keep their
  provenance and are regenerated only as they would be anyway. A change that defines a new embedding
  space starts a rebuild (ADR-007).
- Each call records its usage (tokens, where reported) against its task and profile revision. A
  monetary cost is shown only when it can be known: a charge the provider reports, or an estimate from
  known rates, labeled as such; otherwise cost is shown as unknown. Local embeddings have no per-call
  charge.

## Consequences

**Positive:**

- A user or company can point any task at the provider and model they allow, including through a
  gateway or a subscription, with no code change.
- Most users choose one model once. Those who want to can give high-volume tasks a cheaper model and
  summaries a stronger one.
- Supporting another provider means writing one adapter.
- A problem with one provider leaves the tasks on other providers running.
- Provenance makes every generated value traceable to the model that produced it.
- Secrets stay in the keychain or secret store; configuration can be shown and exported safely.
- Usage per task makes spend visible where rates are known, and tuning measurable.

**Negative:**

- Supporting two protocols means two client paths to test, and features (structured output, thinking
  settings) differ between them.
- Users can choose a model that does a task poorly, and a new user has to choose one before AI does
  anything.
- Tasks wait while their provider is stopped, even when another provider is connected.
- Providers differ in what they can promise. Some can't limit the length of an answer or measure a
  request exactly, so limits on them are approximate.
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
secrets, and cost in one place. A company gateway can still be used as a provider.

### Option 3: Default models shipped with the app

Send high-volume tasks to a fast, inexpensive model and summaries to a stronger one, from the moment a
provider is connected.

**Pros:**

- One less choice when setting up.
- Frequent tasks start on an inexpensive model.

**Cons:**

- The defaults name one provider's models, so a user of any other provider has to choose anyway.
- Model names go out of date between releases.
- Conversations go to a model the user didn't pick.

**Why not chosen:** Users connect different providers, often several, and choosing one model takes a
single step.

### Option 4: Automatic fallback to another provider

When a provider stops, send its tasks to another connected one.

**Pros:**

- AI work continues while a provider is stopped.

**Cons:**

- Work can move from a subscription to a provider that charges by use, without the user knowing.
- Conversations go to a provider the user didn't pick for that task.
- Results change with the model.

**Why not chosen:** Waiting is safe, because the tasks resume when the provider does. The user can move
them to another provider in Settings.
