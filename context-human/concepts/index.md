---
created: 2026-11-28
last_updated: 2026-11-30
purpose: Index of the concept docs — read this to find the right concept without opening each.
---

# Concept index

Each concept below is a product concept and its contract. See its frontmatter for the current `status`.
Concepts marked *planned* are not written yet; their scope line says what they will own.

| Concept | Scope |
| --- | --- |
| [properties](properties.md) | How every kind of item (conversations, participants, topics) carries properties: kinds (a few meaningful values, usable to filter, sort, and group in views, versus free text, used for search); where a value comes from (the source, a rule, a model, or the user); how derived and generated values record their origin and stay current; how views and the preview use properties. The concrete list of each item's properties is not here. |
| [sources](sources.md) | The contract every connector implements: connecting with the user's own access, backfill, live activity, catching up after gaps, tracking access, rate limits, fetching originals, sending as the user, and health; the common records (accounts, places, messages, activities, work items) and references; Slack's specifics; how Linear, GitHub, Amp, Pylon, and email fit. Not grouping, and not participant identity. |
| [participants](participants.md) | The people, agents, and bots that take part: one participant across all their accounts; joining accounts only on strong evidence; the user's relationships to participants (manager, report, team, VIP, external); and how much each matters to the user. Not what they said. |
| [conversations](conversations.md) | What a conversation is (messages working toward one outcome, across places and sources); each message in exactly one conversation; how conversations form (structural units, candidates, guards, a model judge on outcome, link rather than merge when unsure); stable identity and merge history; links (same, related, mentioned in); what each user sees; a conversation's own shared properties. Not any per-user judgment, and not lifecycle. |
| [topics](topics.md) | Named subjects that conversations and other items belong to, starting with what the user declares; status (active, upcoming, archived); the user's relationship (owner, contributor, following); assigning conversations through explicit mappings, model judgment, and the user; a topic's weight as a signal; renaming, archiving, merging, and deleting topics. Automatic topic extraction is later. |
| [lifecycle](lifecycle.md) | Where a conversation is, as Accomplice infers it: outcome status (unachieved, achieved, abandoned) from model evidence; what counts as activity (messages, reactions, edits, work-item activities); lifecycle state (active, inactive, complete) and its transitions, including reopening; fidelity (full, summarized, partial) and revival from the source; merges and splits; all per user's view. Not the user's own done or mute. |
| [attention](attention.md) | What each item asks of one user and how much it matters: attention (none, watch, input), importance (low, medium, high), and asks; the per-user attention policy of named formal and unstructured rules, the user profile, how rules combine, and the defaults; recognizing a handled ask; done and mute and what brings items back; choices across merges and splits; To do; the why; the action record; corrections and proposed rule changes. Not how views present it. |
| [views](views.md) | Named, saved ways of looking at items: ordinary views cover one kind of item, conversations first, and To do spans every kind; filter, sort, and group on view-usable properties; row and pinned preview properties; the shipped views the user can't delete (To do, Catch up, All); To do and pinned views in the sidebar; live movement and the motion setting; acting on items and triage mode. Not where these appear in the window. |
| [ux](ux.md) | How the client is shaped and behaves: the principles the interface follows; the window (toolbar, left column, list and preview); the modes that take it over (Settings, full chat, triage); finding and managing views; search and chat; how actions are confirmed and undone; empty, loading, and error states; how trouble is shown; how settings save; keyboard shortcuts; window sizes. Not the drawing rules, which are in the design system. |
