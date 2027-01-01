# Accomplice — agent instructions

Keep this file short. It holds only the rules you must not miss. Everything else lives in the
docs below and in the context **you** maintain for yourself.

## The one rule that matters most

**You own `context-agent/`. Use, maintain, optimize, and organize it for your future self.**
As you learn anything durable (a technical decision, a module layout, a non-obvious wiring, a
gotcha), write it to `context-agent/` in the *same* change, so the next agent never has to
rediscover it. Organize it however serves agents best; humans rarely look here.

## Doc authority

- `context-human/`: humans decide; you read freely, never edit without approval.
  `app.md` (product overview), `spec.md` (central technical overview), `concepts/`
  (product concepts and their contracts), `adrs/` (architecture decisions), `specs/` (frozen
  point-in-time specs). `notes/` holds gitignored working notes from roadmapping and planning.
- `context-agent/`: yours. `decisions/` (terse technical decisions), `standards/`
  (coding, testing, and logging conventions), `wiki/` (domain notes, gotchas, and the **code map**).
- **Interface work:** the design system is `context-agent/wiki/design-system.md`, and the rules for
  writing interface code are `context-agent/standards/ui.md`. The product side is the `ux` concept.

Concepts are product concepts (conversations, attention, views). Architecture (the service,
the client, the stack) belongs in ADRs and the technical overview, not in `concepts/`.

## Rules

1. Before coding, read the relevant `concepts/`, `context-agent/standards/`, and
   `context-agent/wiki/code-map.md`; before any client interface work, also read
   `context-agent/wiki/design-system.md`; check `context-agent/decisions/` for an existing decision
   before making a new one. Find concepts and ADRs through `context-human/concepts/index.md` and
   `context-human/adrs/index.md` rather than opening every file.
2. **Keep `context-agent/wiki/code-map.md` current.** Update it whenever you add, move, or
   significantly change a module.
3. Record new technical decisions in `context-agent/decisions/` using the format below.
   Concept contracts and architecture decisions belong in `context-human/` (with approval).
4. Use `micromanager` (`mm`) for any human-facing document (concepts, ADRs, specs, PR and issue
   writeups). Its config is `mm.toml`.
5. Don't invent build, test, or run commands before the scaffold defines them; once they exist,
   record them in `context-agent/wiki/`.
6. Keep `context-human/concepts/index.md` and `context-human/adrs/index.md` current.
7. Never commit Slack data, tokens, or anything under `data/`. The sample data is real
   conversations from the user's workspace.
8. Never define a one-off style in client code. Colors, type, spacing, and motion come from the design
   system; if it lacks something, add it there, in the design lab, and in `design-system.md` together.
   ADR-014 says how a genuine exception is recorded.
9. Run `pnpm verify` before reporting work done. Fix failures, list groups that could not run and
   why, and never report an unrun check as passed.
10. Before starting a release, run `pnpm release:check MAJOR.MINOR.PATCH` from up-to-date main. It only reads.

## Agent decision format (`context-agent/decisions/<topic>.md`)

```markdown
---
date: YYYY-MM-DD
status: accepted
superseded_by: null
---
# <topic>
**Decision:** <one sentence>
**Rationale:** <bullets>
**Constraints:** <what shaped this>
**Rejected:** <option — reason>
```
