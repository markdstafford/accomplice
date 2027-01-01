---
created: 2026-11-28
last_updated: 2026-12-31
status: accepted
decided_by: project owner
superseded_by: null
---

# ADR 010: Mac client on Tauri, React, and Radix

## Status

Accepted

## Context

The first client is a Mac app. It shows the user's views, takes their actions and stays current with the
service (`views`). It makes no judgments of its own. Mobile clients come later.

- **It has to feel like a good Mac app:** quick to open, light on memory, and usable from the keyboard.
- **AI agents build it,** in the same language as everything else (ADR-001).
- **A prototype already proved the design** with web technology.

## Decision

We build the Mac client with **Tauri 2**, and its interface with **React**, **Vite**, **Tailwind CSS**,
**Radix** and **TanStack Query**.

- **Tauri** gives the app its window, using the Mac's own web view. Its Rust code stays thin and holds no
  product logic.
- **Radix** supplies accessible menus, dialogs and similar controls. We build the live list and its keyboard
  behavior ourselves.
- **TanStack Query** holds data from the service, which the client reaches only through the contract's SDK
  (ADR-005).

The service owns which items a view holds, their order, and who can see them. The client owns what the user
is doing: selection, focus and place in the triage queue.

## Consequences

**Positive:**

- The app is smaller and lighter than one that brings its own browser.
- Agents write React well, and the prototype's design carries over.
- Much of the interface code can be used in later clients.

**Negative:**

- Feeling fully native takes care, especially scrolling, focus and text.
- Each platform has a different web view, so a Windows or Linux client would need its own testing.
- Mobile clients may need a different shell.

## Alternatives considered

- **Swift and SwiftUI.** It would feel the most native and fit the Mac best. But it is a second main
  language, the prototype would have to be rebuilt, and nothing would carry over to other platforms.
- **Electron.** It is mature and looks the same everywhere. But it brings a whole browser, which adds size
  and memory to an app people keep open all day. Tauri runs the same interface without it.
