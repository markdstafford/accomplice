---
created: 2026-11-28
last_updated: 2026-11-28
purpose: Index of the concept docs — read this to find the right concept without opening each.
---

# Concept index

Each concept below is a product concept and its contract. See its frontmatter for the current `status`.
Concepts marked *planned* are not written yet; their scope line says what they will own.

| Concept | Scope |
| --- | --- |
| [properties](properties.md) | How every kind of item (conversations, participants, topics) carries properties: kinds (a few meaningful values, usable to filter, sort, and group in views, versus free text, used for search); where a value comes from (the source, a rule, a model, or the user); how derived and generated values record their origin and stay current; how views and the preview use properties. The concrete list of each item's properties is not here. |
| sources (*planned*) | The contract every connector implements: sign-in, backfill, real-time events, rate limits, and membership changes; the common records sources map into (places, messages, reactions, references to work items); Slack's specifics; what Linear, Amp, Pylon, and email must fit. Not grouping, and not participant identity. |
| participants (*planned*) | The people, bots, and apps that take part: one participant across all their accounts, humans versus bots and apps, relationships to the user (manager, team, VIPs), and how much each matters to the user. Not what they said. |
| conversations (*planned*) | What a conversation is (messages working toward one outcome, across places); each message in exactly one conversation; how conversations form (candidates, guards, a model judge, link rather than merge when unsure); stable identity and merge history; links (same, related, mentioned in); a conversation's generated properties. Not any per-user judgment. |
| topics (*planned*) | Named subjects conversations belong to, starting with what the user declares they own or work on; assigning conversations to topics; a topic's weight as a signal for importance. Automatic topic extraction is later. |
| lifecycle (*planned*) | Where a conversation is: active, quiet, done; outcome status (open, reached, abandoned); complete records while active; revival; where compaction to a summary attaches. Not the user's own done or mute. |
| attention (*planned*) | The per-user attention policy (named rules, formal or plain-language, each with a trigger and an effect); the level (nothing, attention, input) and importance it sets for each item, conversations first; the user's choices (done, mute, breaking through mute, reopening) and how they win; the "why" on every judgment; the record of user actions used for tuning. Not how views present any of it. |
| views (*planned*) | Named views over items, conversations first: filter, sort, and group on view-usable properties; pinned preview properties; the default views; To do; pinned views; triage mode; rows moving live as properties change. Not rendering. |
