---
created: 2026-12-17
last_updated: 2026-12-17
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR-018 — Anchor source mentions to accounts

## Status

Accepted

## Context

Alex has a Slack account and a GitHub account. If Priya mentions Alex on Slack, the message
must retain which account she selected. Different readers may have different evidence
that the accounts belong together. A mistaken link between accounts can also be corrected.

## Decision

In normalized content, refer to the **source account** by its stable Accomplice identifier.
Use that same account identity for the author in message metadata.

For example, Slack reports `<@U123>` in Priya's workspace. Accomplice looks up the pair
(workspace connection, `U123`) and writes `<accomplice://accounts/42>` for the resulting
account. The same Slack identifier in another workspace can refer to someone else.

| Source evidence | Reference to keep |
| --- | --- |
| A selected place | The local place identity, such as `<accomplice://places/87>` |
| A workspace emoji | The identity in that workspace, with the original shortcode as image alt text |
| An ordinary link, including a profile link | The original destination and label |
| A generated reference to a related conversation | The Accomplice conversation itself |

A pasted internal address is literal text unless the source identifies a genuine reference.
Only source evidence, a deliberate selection or validated generated output can establish a
reference. An address alone never grants access or authorizes a notification.

When a task needs to know whether two accounts represent the same person, apply the reader's
participant visibility rules in `participants`. A claim about both accounts
depends on the evidence that joins them. A claim about one account can cite it directly.

## Consequences

- Correcting a mistaken join to a manager preserves historical mentions. Recheck the affected
  manager rules and claims. Redirecting the label alone would leave the wrong priority.
- Searching for Alex by identity requires the accounts the reader can currently associate
  with Alex. Editing a display name leaves every account reference intact.

## Alternatives considered

- **Store a merged participant in every mention.** Convenient for filtering, but the body then
  loses which account to use after a split or for a native destination.
- **Keep source syntax throughout.** This preserves the account but requires every consumer to
  understand each source and supply its workspace context.
