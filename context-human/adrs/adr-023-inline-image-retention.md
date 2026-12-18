---
created: 2026-12-17
last_updated: 2026-12-17
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR-023 — Retain inline images with their messages

## Status

Accepted

## Context

A screenshot may be the only record of a failure. The download link can expire while the
message is still available. A thumbnail may be too small to read the error.

## Decision

Keep the full-resolution inline image locally for as long as Accomplice retains the message
and the reader has access. Derive smaller previews from that copy. The connector fetches the
image separately so the message can appear immediately. If the download fails, show the
description or a permitted link to the source. An expired URL alone does not prove deletion.

Check access to both the message and the file whenever the reader uses the image. If either
permission lapses, withdraw the image and its thumbnail immediately, including from an open
viewer. If the same image occurs in two messages, permission to see one occurrence grants
no access to the other.

When an edit, deletion or change in fidelity (`lifecycle`) removes an image,
discard the original and its previews unless another permitted message still needs them.

Keep other files as links. A link preview, a URL ending in an image extension or a workspace
emoji alone gives the connector no reason to save an inline image.

## Consequences

- A reader can enlarge a screenshot after its download link expires or its thumbnail is gone.
- Local storage grows with the images retained. Cleanup must account for every copy.
- The message's retention policy determines the lifetime of its images. Matching each source's
  expiry schedule is separate work. Accomplice can act only on changes it knows about.

## Alternatives considered

- **Fetch on every open.** Minimizes local data but depends on source availability and can
  make a conversation unreadable once a signed URL expires.
- **Keep only thumbnails.** Suits fast previews but permanently loses small text and detail
  after the full image disappears.
