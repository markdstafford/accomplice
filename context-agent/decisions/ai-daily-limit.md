---
date: 2026-12-27
status: accepted
superseded_by: null
---
# Daily limit on AI checks

**Decision:** Count today's sends from the ledger inside the transaction that admits the next one, and
let everything that finds no room wait on one reason, `ai-daily-limit`, with one function that wakes it.

**Rationale:**
- `begin` is where every send of every connection passes, tests and maintenance included. A gate in
  `dispatchBlock` or a provider's queue misses some of them, and two providers could share the last place.
- The usage row and its send are already saved together there. Counting them needs no counter to repair
  after a crash, a change of time zone or proof that a send never left.
- Waiting is the queue's own `blocked`, which spends no attempt and has a fence for a wake that comes
  before the job has parked.
- A held check was never sent, so its saved retry keeps its reason, phase and time. It must not count as
  refused by a provider, which would delay it.
- Work is marked as held in memory. A new process assumes that there is some, so nothing has to be saved.
- The timer is in the worker and not a job. It reads the clock at least every 30 seconds, since a timer
  set for midnight fires late after sleep or a changed clock. A late one can only delay work, because
  `begin` works the day out for itself.
- A raise wakes everything that waits. Waking only as many as fit would choose an order here, and could
  give a place to work that something else still holds.

**Constraints:** The day is the owner's local date, and may have 23 or 25 hours or not exist. A lower limit
takes back permits that were not used yet, as any other save of the AI settings does; one that is
already on its way counts and may finish.

**Rejected:** A stored counter — it needs recovery, a move between days for each new time zone, and a
correction for each send that never left.

**Rejected:** A job at midnight — it adds a row that has to follow the time zone, and is late after sleep too.

**Rejected:** Count per connection — the owner sets one number for all of them.
