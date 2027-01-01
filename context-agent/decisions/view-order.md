---
date: 2026-12-31
status: accepted
superseded_by: null
---
# View order and shipped view defaults

**Decision:** Keep these exact rules, which came from the views concept when it was shortened.

- **Items:** the view's sort keys, then last activity (newest first), then creation (oldest first), then stable identity. Items whose sort key is pending come after every known value, then follow the same tie-breaks.
- **Groups:** a choice follows its own order, references go by name and then by the referenced item's stable identity, and dates go newest first. The group for empty values comes after the others, and "not yet known" is last.
- **Shipped views:**

| View | Sort | What an open item shows first |
| --- | --- | --- |
| To do | importance, then longest wait | the most important open ask, then the state line |
| Catch up | importance, then last activity | the state line |
| All | last activity | the state line |
| Done & muted | newest choice | topics, people and last activity |

- **Wait in To do:** from the oldest open ask. A commitment uses its due time. An item with neither uses its last activity.
- **Expanded pins:** the first five distinct items in the view's order, ignoring groups. The Pinned section is hidden when nothing is pinned.

**Rationale:** Every client has to show the same order, so ties can't be left to chance.

**Constraints:** The user can change each shipped view's sort, grouping, properties and pinning.

**Rejected:** Keeping the full rules in the concept, because the defaults can change without changing what a view is.
