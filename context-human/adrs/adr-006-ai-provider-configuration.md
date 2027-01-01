---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 006: Configurable AI providers, profiles, and task routing

## Status

Accepted

## Context

Accomplice calls AI models for a fixed set of tasks (`spec.md`), and the tasks differ a lot. Some run on
almost every change and need to be cheap and fast. Others, such as summaries, need a stronger model.

- **People pay for AI in different ways:** by subscription or by use. Companies may require their own
  gateway or cloud account.
- **Models change often.** Moving a task to another one shouldn't need a release.
- **Every result has to be explainable,** including which model and settings produced it (`properties`).

## Decision

AI use is **configured as data** in the service. The configuration has four parts:

- **Credential:** a reference to a secret. The secret itself stays in the keychain or the host's secret
  store.
- **Provider:** a connected account that can run models. It is either a subscription the user signs in to
  or an address, usually with an API key. The user can connect several, including two of the same kind.
- **Profile:** a model with its settings, run by a provider or on the user's machine (ADR-007). Each
  change makes a new revision, and every result records the revision that produced it.
- **Routing:** the profile each task uses. A language task uses the main model unless the user picks
  another. Embeddings use the local model (ADR-007).

Every provider implements **one interface**. The code that sends, retries, records and shows model calls
uses only that interface, so adding a provider means writing one adapter.

Each subscription has **its own sign-in**, separate from the provider's other apps on the same Mac. Using
Claude Code for other work doesn't affect Accomplice's account.

## Consequences

**Positive:**

- The user or their company can use any supported provider for any language task, with no code change.
- Most users choose one model once. Others can give frequent tasks a cheaper model.
- Every generated value can be traced to the model and settings that made it.
- Configuration can be shown and exported without exposing a secret.

**Negative:**

- Providers differ. Each has to be tested, and some can't limit an answer's length or measure a request
  exactly.
- A user can choose a model that does a task poorly, and prompts may need work for a very different model.
- There is more configuration to validate, migrate and explain.

## Alternatives considered

- **One model per task, set in code.** This is the simplest to build, and prompts could be tuned for
  exactly one model. But changing a model would need a release, and a company that requires its own
  gateway couldn't use Accomplice.
- **A separate gateway service,** such as LiteLLM's proxy. It supports many providers and tracks spending
  already. But it is another service to run beside each user's own, and the record of which model made a
  value would be split across two systems. The routing Accomplice needs is small. A company's gateway can
  still be connected as a provider.
