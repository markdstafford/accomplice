---
created: 2026-11-28
last_updated: 2027-01-01
status: active
---

# Accomplice — central technical overview

This document is the technical overview: the pieces Accomplice is built from and how they fit. It is
meant to be read first and in full, and points one link down for detail: product concepts in the
[concept index](concepts/index.md), architecture decisions in the [ADR index](adrs/index.md). The
product itself is described in [app.md](app.md).

## The pieces

| Piece | Responsibility | Built with |
| --- | --- | --- |
| **Service** | One per user. Holds that user's data, connects to their sources, runs the pipeline, serves clients. Everything in the concepts happens here. | TypeScript on Node.js LTS; Fastify; SQLite through Drizzle, with sqlite-vec and full-text search; node-llama-cpp for local embeddings |
| **Mac client** | Shows the user's views and sends their actions. Holds no judgment of its own. | Tauri 2 with a thin Rust shell; React, Vite, Tailwind, Radix, TanStack Query |
| **Contract** | The API between them: one package of schemas from which types, validation, and the client SDK come. | TypeScript schemas |

All three live in one monorepo built with Nx on pnpm, with module boundaries enforced by tooling
(ADR-001, ADR-002, ADR-005, ADR-010). Mobile clients come later and use the same service and contract.

## Where the service runs

The service runs as a **background process on the user's Mac**, started at login and kept running when
the client window is closed (ADR-003). While the Mac is awake and online, sources stay live, so the list
is current when the user opens the app.

When the Mac sleeps or goes offline, the service stops receiving activity. On wake it reports its
coverage honestly, as `sources` requires: it rechecks the user's access first and withdraws anything
that depended on access the user lost, then catches up on history and live activity without a gap, and
reports itself current only for the interval it has covered. Anything a source can no longer supply is
shown as a history limit.

Later the service runs **hosted**, one instance per user. The pipeline, the data model, and the client
contract stay the same; what changes is the environment around them: how the service is supervised,
where secrets are stored, how Slack events are delivered, and that local GPU embedding gives way to
whatever the host provides or a hosted embedding API. A shared company server, with many users per
instance, is a later roadmap. Keeping shared conversation data apart from personal judgments now is
preparation for it, not a guarantee that it needs no work.

## Visibility

Every value the service publishes (in a view, a search result, a preview, a streamed update, an
explanation) must be supported by material the user is **currently** permitted to see. Holding one
user's data in one service is not enough on its own, because access changes:

- **At read and publish time**, the service checks current access, not just what it once fetched.
- **On revocation**, every result that drew on the lost material is withdrawn at once, including search
  matches and in-flight work; regeneration from what the user can still see follows.
- **No late republishing**: a job whose supporting access changed while it ran cannot publish its
  result.

On a future shared server, work is reused across users only when they have equivalent permitted inputs
and the same applicable configuration.

## The pipeline

Signals flow through stages owned by concepts: **connect** (`sources`), **identify** (`participants`),
**form** (`conversations`), **describe** (`properties`, `conversations`, `lifecycle`), **assign**
(`topics`), **judge** (`attention`), and **show** (`views`). The stages are not a batch that must
finish in order. Every change becomes an event, and each stage reacts to the events it cares about.

What must reach the user within seconds is placement and state that doesn't wait on a model: a new
message placed in its structural unit, formal rules, the user's own choices, and any withdrawal on lost
access. Model-derived values (grouping judgments, summaries, asks, outcome evidence, topic assignment)
follow as their jobs finish, and the concepts define how pending and stale values behave meanwhile.

Three paths show the difference:

- **A new Slack message**: the connector stores it; structure places it in its thread's conversation;
  formal rules update the row, which moves within seconds; grouping judgment, generated properties, and
  asks are queued and update the row again when they finish.
- **A Linear issue assigned to Enzo** (once Linear is a source): the activity updates the work item and
  reaches `attention` directly, without forming a conversation; Enzo's To do updates.
- **Priya replies to a question**: her reply is stored, and the conversation's asks are rechecked first.
  Until the model confirms which asks remain, the row stays in To do marked "checking." If she marks it
  done meanwhile, that applies at once.

### Content and reading

The connector translates [content](concepts/content.md) at ingestion. Store the source body
and normalized Markdown together. Keep source account references stable as participant
relationships change. Enrich missing labels in the background. Computations use normalized
content and the evidence each task needs. Readers get authorized labels on demand.
See [ADR-017](adrs/adr-017-normalized-markdown.md) through
[ADR-021](adrs/adr-021-consumer-inputs.md).

[Reading](concepts/reading.md) shows a conversation the same way in list mode, reading mode
and triage mode. The service owns permissions and preferences. Each client keeps its own navigation
and reading position. The [ADR index](adrs/index.md) covers conversation assembly, inline
images, the renderer and brief checkpoints.

## Durability and recovery

The pipeline must never lose an obligation, even across a crash:

- **Accepting a change records its follow-up.** Every accepted change with consequences downstream (a
  source change, a finished model job, a user's choice or correction) is stored together with the work
  it requires (re-judging asks, recomputing attention, regenerating a summary, updating the search index
  and views), or in a way that lets recovery rebuild that work from what is stored. A restart resumes
  it; nothing is left indefinitely stale. If a model result clears Priya's last ask and the service
  stops at once, her attention is still recomputed after the restart.
- **Repeated or out-of-order delivery converges.** The latest known source state always wins; an older
  copy delivered by backfill never restores an edited or deleted message.
- **Checkpoints advance only after durable storage.** A connector moves its position forward only once
  what it read is safely stored.

Work that takes time runs as **jobs** in the service's database with an in-process worker (ADR-009),
which provides debounce (with a maximum wait), priority (the user's replies and
new messages before older material), freshness (a result computed from changed inputs never replaces a
newer one), and retries for operations where retrying is safe.

## Sending

Quick replies and reviewed drafts go out through the connector, as `sources` defines:

1. The user approves exactly what will be sent: content, attachments, destination (place and thread),
   and audience. The approval gets a **send identity** that stays the same if the client retries the
   request, so one approval is one send, however many times it reaches the service.
2. The service records the send as pending before contacting the source.
3. The connector reports **confirmed**, **rejected**, or **unknown**, and that outcome is stored and
   survives a restart. A send still pending after a restart, which the service can't show never reached
   the source, is treated as unknown.
4. A confirmed send is matched to its echo from the source, so it counts as one message. A rejected
   send keeps the draft and shows the reason. For an unknown send, the
   service looks for the message in the source. It confirms the send if the message is there, sends again
   if it isn't, and gives the draft back if it can't tell or too much time has passed (ADR-027). Anything that
   depends on the send, such as a commitment, stays open until it is confirmed.

General job retries never resend a message; only the rule in ADR-027 can.

## Data

Each service has **one SQLite database** for its user, accessed through Drizzle (ADR-004). It holds the
common records from sources (with source identities, edits, and deletions); participants,
conversations, topics, and their properties, each value with its provenance; the user's policy,
choices, corrections, views, and action record; embeddings, through sqlite-vec; and a full-text index
for text properties. Conversation content and shared properties are stored apart from personal
judgments (attention, importance, asks, choices, corrections).

## AI work

Accomplice uses AI for a fixed set of **tasks**:

| Task | Concept | Kind |
| --- | --- | --- |
| Grouping judge | `conversations` | language model |
| Generated conversation properties (title, summary, state, mover, outcome, progress) | `conversations` | language model |
| Outcome evidence | `lifecycle` | language model |
| Topic assignment | `topics` | language model, with embeddings |
| Unstructured attention rules and asks | `attention` | language model |
| Embeddings | `conversations`, `topics` | embedding model |

Which provider and model does each task is **configuration** (ADR-006): **credentials** (references to
secrets), **providers** (a subscription, or an address such as a provider's API or a company gateway),
**profiles** (a model, its provider, and settings such as effort and thinking), and **routing**:
each check uses the model chosen for it, or the main model if none is chosen. AI starts once the user
has connected a provider, chosen a model, and turned it on (ADR-026).

**Embeddings run locally**: Qwen3-Embedding-0.6B at full precision, through node-llama-cpp, on the
Mac's GPU (ADR-007). Vectors are only compared with vectors from the same embedding profile. Switching
profiles rebuilds embeddings in the background, yielding to user-visible work:

- The new profile is ready only when it covers every current, permitted input through a known point,
  including messages and topics edited or removed during the rebuild, not just a count of items.
- Until then, results keep using the old vectors, and changes are embedded with both profiles.
- If the old profile becomes unavailable before the rebuild finishes (its model file is missing or
  damaged), ingestion and everything that doesn't need vectors stay live, and vector operations (grouping
  candidates, topic similarity, related items) are reported as pending until the new profile is ready.

## Sources and real time

Slack is the first source. Accomplice is registered as an internal Slack app in the company workspace,
which avoids the low rate limits Slack places on apps distributed outside it. Each user's own Slack
token is used for reading and sending on their behalf (ADR-008).

Real-time events arrive over Socket Mode, an outbound connection opened with the app's own token. Slack
delivers each event to whichever connection of that app is open, and one event can concern several
users, so a socket is a feed for the app, not for one user. The first release therefore runs **one
internal Slack app per user**:

- the app is dedicated to one user and installed by them;
- its event subscriptions are authorized by that user, so the events it receives are limited to what
  that user can see;
- its app token opens the Socket Mode connection from that user's service, and the user's token is used
  for reading and sending.

When the service is hosted, events arrive through Slack's HTTP Events API instead of Socket Mode. If
one app then serves several users, the hosted receiver routes each event only to the services entitled
to it (ADR-008).

## The API and live updates

The service serves a typed REST API for reads and actions, and **server-sent events** for live updates
(ADR-005, ADR-028).

- **Snapshot, then changes.** A client reads a view's snapshot with a position marker, then subscribes
  from that marker, so no change between the two is missed.
- **What streams**: items entering, leaving, or moving in a view; changes to counts; and changes to any
  property or preview a client shows, such as a row switching to "you replied · checking."
- **Gaps**: a client that slept or lost its connection resumes from its marker, or takes a fresh
  snapshot if the gap is too old to replay. Resumed delivery is checked against the user's current
  access, not replayed as it happened: withdrawals come first and apply even to items outside the views
  the client subscribes to, and nothing the user can no longer see is sent, even briefly. If the service
  can't replay safely, it requires a fresh snapshot. Until the client has reconciled, it holds back
  cached content, counts, and search results that may depend on lost access.

The service owns judgments, views, and recorded actions, so every client sees the same items and
values. Selection and triage mode's queue are local to each client.

## Access to the service

On the Mac, the service accepts connections only from the same machine. The client and the service
share a per-installation secret, kept in the keychain; every request and every live stream must present
it, including reads, actions, configuration changes, and sends. When the service is hosted, this is
replaced by real sign-in, with the same rule that every call and stream is authorized.

Secrets (source tokens, AI credentials) are kept in the Mac's keychain, and in a secret store when
hosted. Configuration records carry references to secrets, never their values, and no API response
returns a secret. Everything the user configures (sources, AI routing, views, policy) is data in the
service's database, read and written through the API; only what the service needs before it can open
its database comes from launch settings.

## The repository

The monorepo holds the service, the Mac client, and shared packages (the contract, and the libraries
the service is built from). Its layout is described in `context-agent/wiki/code-map.md` as it is built.

## Finding your way

- [`app.md`](app.md): the product.
- [`concepts/`](concepts/index.md): the product concepts and their contracts.
- [`adrs/`](adrs/index.md): the architecture decisions and proposals.
