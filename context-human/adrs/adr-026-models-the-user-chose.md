---
created: 2026-12-31
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 026: Send conversations only to models the user chose

## Status

Accepted

## Context

Most of Accomplice's AI tasks send parts of the user's conversations to a provider. Providers also differ
in how they charge: one may be covered by a subscription and another bill for each call. ADR-006 lets the
user connect several.

That raises two questions. What should AI do before the user has chosen anything, and what should happen
to a task when its provider stops working?

## Decision

Accomplice sends a conversation only to the main model the user chose, or to another model they picked for
that task.

- **The user turns AI on.** Language tasks start once the user has connected a provider, chosen a model
  and turned AI on. Turning it off keeps their choices. Everything that doesn't need a language model
  works either way.
- **A stopped provider's tasks wait for it.** If a provider is signed out, over its limit or not
  answering, its tasks wait and the user is shown what to fix. Tasks on other providers continue.
- **A changed account needs the user's confirmation.** If the signed-in account changes, that provider
  stops until the user confirms the new one.

## Consequences

**Positive:**

- The user decides which provider gets their conversations, and work never moves to one that charges
  differently without their choice.
- Results don't change because a task quietly moved to another model.

**Negative:**

- A new user has to make a choice before AI does anything.
- Tasks can wait while another connected provider is idle.

## Alternatives considered

- **Ship default models.** Setup would have one less step, and frequent tasks would start on an
  inexpensive model. But the defaults would name one provider's models, go out of date between releases,
  and send conversations to a model the user didn't pick.
- **Fall back to another connected provider.** Work would continue during an outage. But it could move
  from a subscription to a provider that charges for each call, without the user knowing. Waiting is safe,
  because the tasks resume when the provider does.
