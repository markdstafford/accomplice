---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 007: Local embeddings with Qwen3 through node-llama-cpp

## Status

Accepted

## Context

Embeddings find conversations that may belong together, match conversations to topics, and find related
items (`conversations`, `topics`). They run on every new or changed conversation, so they are the most
frequent AI task.

- **Quality comes first, then speed.** Importing a month of history should take minutes.
- **The model should run inside the service,** on the Mac's GPU now and on a Linux host later.

A prototype embedded about 1,100 units of real conversation with Qwen3-Embedding-0.6B on the Mac's GPU in
under a minute. The grouping it produced was checked against the owner's own labels.

## Decision

We use **Qwen3-Embedding-0.6B** at full 16-bit precision, run inside the service with **node-llama-cpp**.

- **The app chooses the model.** Its exact file is pinned and checked, and the service downloads it on
  first start. A better model arrives with an app update.
- **Vectors from different models are never compared.** Changing the model or what goes into it builds a
  new set in the background, while the old one keeps working.
- **Everything else works without embeddings.** Conversations still form from structure and links, topics
  use mappings and the model's judgment, and search uses text.

## Consequences

**Positive:**

- There is no cost for each call, and no text leaves the machine for this task.
- There is no second runtime to install, and the same code runs on a Linux host.

**Negative:**

- The first start downloads about 1.2 GB, and embedding uses memory while it runs.
- It is somewhat slower on a Mac than Apple's own framework, mostly during a large import.
- Native code has to be built for each platform.
- The prototype's results don't prove this runtime. Its embeddings still have to be checked against the
  same conversations.

## Alternatives considered

- **A hosted embedding API.** There would be nothing to download, and the strongest models are available.
  But it would charge for the most frequent task and send every conversation off the machine.
- **MLX through a Python helper.** It is usually the fastest on Apple chips. But it needs a Python process
  to package and supervise, and its speed matters mostly during imports.
- **candle.** It can run inside the service and use the GPU. But we would have to build and maintain the
  native module, and its support for the Mac's GPU is less mature.
- **ONNX Runtime through transformers.js.** It is easy to package. But it makes limited use of the Mac's
  GPU, so imports would be slower.
