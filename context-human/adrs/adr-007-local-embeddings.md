---
created: 2026-11-28
last_updated: 2026-12-26
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 007: Local embeddings with Qwen3-Embedding-0.6B through node-llama-cpp

## Status

Accepted

## Context

Embeddings find grouping candidates (`conversations`), score topic assignment (`topics`), and power
related-item search. They run on every new or changed conversation, so they are the highest-volume AI
task. A prototype embedded about 1,100 conversation units from a real Slack sample with
Qwen3-Embedding-0.6B on the Mac's GPU in under a minute, and the grouping it produced was checked
against the owner's own labels.

What matters most:

- **Quality and speed**, in that order: good candidates matter more than raw throughput, but backfill of
  a month of history should take minutes, not hours.
- **Runs inside the service** (ADR-001) without a second runtime to install.
- **Works on the Mac's GPU now and on a Linux host later.**
- **Replaceable**, so a later release can move to a better model.

## Decision

The embedding model is **Qwen3-Embedding-0.6B**, at **full 16-bit precision**, run inside
the service through **node-llama-cpp** (llama.cpp's Node.js bindings), which uses the Mac's GPU through
Metal and the CPU or other GPUs elsewhere.

- **Pinned model.** The exact model file and its checksum are part of the default configuration. The
  service downloads it on first start (it isn't bundled with the app), verifies it, and never upgrades
  it silently: a different model or version is a different embedding profile.
- **Chosen by the app.** A better model ships with an app update, which starts a rebuild. Settings shows
  the current model and whether it is ready.
- **What gets embedded.** The input recipe is part of the profile, so changing it defines a new
  embedding space (ADR-006):
  - **A conversation unit with its messages**: its places and title, then its messages in order, each
    with its author, up to a fixed length.
  - **A summarized or partial unit**: its places, title, and retained summary, plus whatever original
    messages are available, under the same length limit.
  - **A topic**: its name, description, and the names of its people. A topic's vector is recomputed
    when any of these change. A name-only change refreshes the vector but keeps the topic's existing
    assignments, as `topics` requires for a rename; a description or people change can trigger
    reconsidering model assignments, as `topics` describes.

  Topic similarity compares a unit's vector with each topic's vector in the same embedding space. A
  unit or topic that can't produce a usable vector (nothing readable left) is recorded as having no
  vector: it is left out of vector operations and counts as covered, so it never blocks a rebuild.
- **Vectors by profile.** Each embedding profile has its own vector table (ADR-004), and vectors are
  only compared within one profile.
- **Changing profiles** rebuilds in the background under the rules in `spec.md`: the new profile is
  ready only when it covers every current, permitted input (units, summarized units, and topics, each
  with a vector or recorded as having none); until then the old vectors serve results; if
  the old profile becomes unavailable, vector operations are pending while everything else stays live.
- **When embeddings are unavailable** (model still downloading, rebuild pending), grouping still forms
  conversations from structure and references, topic assignment uses mappings and the model judge,
  and search falls back to full-text search.
- **Resource use.** Embedding runs as background jobs in bounded batches that yield to user-visible
  work (ADR-009).
- **Checked before relied on.** Before the first release depends on it, embeddings from this runtime
  are compared with the prototype's results on the same sample, and the grouping candidates checked
  against the owner's labels.

## Consequences

**Positive:**

- Strong embedding quality for its size, with no per-call cost and no data leaving the machine for
  this task.
- No second runtime: the model runs in the service's own process.
- The same code runs on the Mac's GPU and on a Linux host.
- Pinning and per-profile vector tables make model changes deliberate and safe.

**Negative:**

- About 1.2 GB to download on first start, and memory in use while embedding.
- llama.cpp on the Mac is somewhat slower than Apple's own framework for this kind of model, which
  matters mostly during backfill and rebuilds.
- Native bindings must be built or fetched for each platform.
- Embedding quality from this runtime must be verified against the prototype before it is trusted.

## Alternatives considered

### Option 1: A hosted embedding API

Send text to a provider's embedding endpoint.

**Pros:**

- Nothing to download or run locally; the strongest models are available.

**Cons:**

- A per-call cost on the highest-volume task.
- Every conversation's text leaves the machine for embedding.

**Why not chosen:** Local embedding is good enough at this scale and costs nothing per call. Keeping
vectors apart by profile leaves room to add a hosted API later.

### Option 2: MLX through a Python helper

Apple's machine-learning framework, run in a small Python process beside the service.

**Pros:**

- Usually the fastest option for this kind of model on Apple chips.

**Cons:**

- A Python runtime and helper process to package, supervise, and talk to, on the Mac and on a host
  (MLX also runs on Linux, on CPU or CUDA).

**Why not chosen:** node-llama-cpp gives one in-process integration on both targets, with no second
runtime to package and supervise; MLX's speed advantage matters mostly during backfill.

### Option 3: candle

Hugging Face's Rust machine-learning framework, through a native module or a Rust helper.

**Pros:**

- In-process from a native module; runs on Metal and CUDA.

**Cons:**

- A custom native module or helper to build and maintain.
- Its Mac GPU support is less mature than llama.cpp's.

**Why not chosen:** node-llama-cpp provides the same in-process, GPU-backed result as an existing,
maintained package.

### Option 4: ONNX Runtime through transformers.js

Run the model as ONNX inside Node.js.

**Pros:**

- Pure JavaScript packaging around a mature runtime.

**Cons:**

- Limited use of the Mac's GPU, so slower for backfill.

**Why not chosen:** Weaker GPU use on the Mac for the same model.
