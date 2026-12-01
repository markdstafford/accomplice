---
date: 2026-11-30
status: accepted
superseded_by: null
---
# ui-motion-styles
**Decision:** `ui.motion` becomes `slide | lift | crossfade | calm` with a per-style speed; a stored `spring` or `highlight-then-move` reads as `slide`.
**Rationale:**
- The owner rejected spring and highlight-then-move in prototyping and asked for lift.
- Mapping retired values to the default keeps every stored setting valid without a prompt.
- Speed is stored per style because one base duration does not suit all styles (lift is 1000ms, slide 280ms).
**Constraints:** On 2026-12-01 the owner approved replacing the released string value in place with a strict object because there are no users or deployed clients. Old clients cannot read the object and old string writes are rejected. Reduced motion plays calm and must not change the saved value. Calm has no speed.
**Rejected:** Keep all five styles and add lift — the owner disliked two of them. One global speed — a speed that suits slide makes lift too fast.
